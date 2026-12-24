import fs from 'node:fs';
import path from 'node:path';
import {
  Node,
  Project,
  SyntaxKind,
  type CallExpression,
  type ClassDeclaration,
  type ClassExpression,
} from 'ts-morph';
import type { ManifestEntry, ManifestField } from './manifest.ts';

/**
 * What the manifest of an installed package does not say of the fields of its classes, read from
 * the code it ships: the fields of a class that a method makes
 * (`awsCredentials.fieldsOf(Object)` of `@leyyo/cloud-aws`), which is no entry of any manifest,
 * and the `@Alias` keys, which manifests written before `ManifestField.aliases` lack.
 */
export interface FieldSource {
  /**
   * The fields of the class that `owner.method(...)` of the package in `dir` returns, `owner` a
   * constant it exports; `undefined` when the package makes no such class.
   */
  madeBy(dir: string, owner: string, method: string): readonly ManifestField[] | undefined;
  /** The `@Alias` keys of the fields of a class of the package in `dir`, by the field. */
  aliasesOf(dir: string, entry: ManifestEntry): ReadonlyMap<string, readonly string[]>;
  /**
   * The text or the number of a constant at the top of a file of the package in `dir`, as written
   * (`300_000`, `'main'`); `undefined` when there is none, when it is worked out, or when two
   * files have one of this name with other values.
   */
  constantOf(dir: string, name: string): string | undefined;
}

type AnyClassNode = ClassDeclaration | ClassExpression;

/** The function TypeScript sets a decorated field with: its last argument is the initial value. */
const INITIALIZER = '__runInitializers';

class FieldSourceImpl implements FieldSource {
  madeBy(dir: string, owner: string, method: string): readonly ManifestField[] | undefined {
    const pattern = new RegExp(String.raw`\bexport const ${owner}\b`);
    for (const file of this._filesOf(dir)) {
      const text = fs.readFileSync(file, 'utf8');
      if (!pattern.test(text)) {
        continue;
      }
      for (const cls of this._project(file, text).getSourceFiles()[0]?.getClasses() ?? []) {
        const made = cls.getInstanceMethod(method);
        const inner = [
          ...(made?.getDescendantsOfKind(SyntaxKind.ClassDeclaration) ?? []),
          ...(made?.getDescendantsOfKind(SyntaxKind.ClassExpression) ?? []),
        ][0];
        if (inner !== undefined) {
          return this._fieldsOf(inner);
        }
      }
    }
    return undefined;
  }

  aliasesOf(dir: string, entry: ManifestEntry): ReadonlyMap<string, readonly string[]> {
    const file = path.join(dir, entry.file.replace(/^src\//, 'dist/').replace(/\.ts$/, '.js'));
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (!/\bAlias\b/.test(text)) {
      return new Map();
    }
    const source = this._project(file, text).getSourceFiles()[0];
    const cls = [
      ...(source?.getDescendantsOfKind(SyntaxKind.ClassDeclaration) ?? []),
      ...(source?.getDescendantsOfKind(SyntaxKind.ClassExpression) ?? []),
    ].find((c) => this._isNamed(c, entry.name));
    return new Map(
      (cls === undefined ? [] : this._fieldsOf(cls)).flatMap((f) =>
        f.aliases === undefined ? [] : [[f.name, f.aliases]],
      ),
    );
  }

  constantOf(dir: string, name: string): string | undefined {
    const pattern = new RegExp(
      String.raw`^(?:export )?const ${name}(?:: \w+)? = ('[^'\\]*'|-?[\d_.]+|true|false)(?: as const)?;`,
      'm',
    );
    const values = new Set(
      this._filesOf(dir)
        .map((file) => pattern.exec(fs.readFileSync(file, 'utf8'))?.[1])
        .filter((value) => value !== undefined),
    );
    return values.size === 1 ? [...values][0] : undefined;
  }

  /** The fields of a class, of a `.ts` source or as TypeScript compiled its decorators. */
  private _fieldsOf(cls: AnyClassNode): ManifestField[] {
    return cls.getProperties().flatMap((p) => {
      const written = p
        .getDecorators()
        .map((d) => d.getCallExpression())
        .filter((c) => c !== undefined);
      const calls = written.length > 0 ? written : this._compiledDecorators(cls, p.getName());
      const type = this._stringsOf(calls, 'Field')?.[0];
      if (type === undefined) {
        return [];
      }
      const aliases = this._stringsOf(calls, 'Alias') ?? [];
      return [
        {
          name: p.getName(),
          type,
          initial: this._initialOf(p.getInitializer()),
          isOptional: /\|\s*undefined\b/.test(type),
          isSecret: this._stringsOf(calls, 'Secret') !== undefined,
          ...(aliases.length === 0 ? {} : { aliases }),
        },
      ];
    });
  }

  /** Whether a class has a name; a decorated one is compiled to `var X = class { ... }` without it. */
  private _isNamed(cls: AnyClassNode, name: string): boolean {
    return (
      cls.getName() === name ||
      (cls.getName() === undefined &&
        cls.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getName() === name)
    );
  }

  /** `_region_decorators = [Field('...'), Alias('AWS_REGION')]` in the static block of a class. */
  private _compiledDecorators(cls: AnyClassNode, member: string): CallExpression[] {
    const name = `_${member}_decorators`;
    const list = cls
      .getDescendantsOfKind(SyntaxKind.BinaryExpression)
      .find((b) => b.getLeft().getText() === name)
      ?.getRight();
    return list !== undefined && Node.isArrayLiteralExpression(list)
      ? list.getElements().filter((e) => Node.isCallExpression(e))
      : [];
  }

  /** The string arguments of the call of a decorator; `undefined` without the decorator. */
  private _stringsOf(calls: readonly CallExpression[], name: string): string[] | undefined {
    return calls
      .find((c) => c.getExpression().getText() === name)
      ?.getArguments()
      .flatMap((a) => (Node.isStringLiteral(a) ? [a.getLiteralValue()] : []));
  }

  /** The initial value as it is written; `undefined` without one. */
  private _initialOf(value: Node | undefined): string | undefined {
    const calls = [
      ...(Node.isCallExpression(value) ? [value] : []),
      ...(value?.getDescendantsOfKind(SyntaxKind.CallExpression) ?? []),
    ].filter((c) => c.getExpression().getText() === INITIALIZER);
    if (calls.length === 0) {
      return value?.getText();
    }
    const initial = calls.map((c) => c.getArguments()[2]).find((a) => a !== undefined);
    return initial === undefined || initial.getText() === 'void 0' ? undefined : initial.getText();
  }

  private _project(file: string, text: string): Project {
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { allowJs: true },
    });
    project.createSourceFile(path.basename(file), text);
    return project;
  }

  /** The sources of a linked package, the `.js` of the build of an installed one. */
  private _filesOf(dir: string): string[] {
    const src = path.join(dir, 'src');
    const isLinked = fs.existsSync(src);
    const root = isLinked ? src : path.join(dir, 'dist');
    if (!fs.existsSync(root)) {
      return [];
    }
    return fs
      .readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith(isLinked ? '.ts' : '.js') && !f.endsWith('.d.ts'))
      .map((f) => path.join(root, f))
      .sort();
  }
}

/** Reads the fields of the classes of installed packages that their manifests do not hold. */
export const fieldSource: FieldSource = new FieldSourceImpl();
