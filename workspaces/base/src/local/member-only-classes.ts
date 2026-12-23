import fs from 'node:fs';
import path from 'node:path';
import { packageReading } from '@leyyo/cli-manifest';
import { ts } from 'ts-morph';

/** A class whose leyyo decorators are all on its instance members. */
interface MemberOnlyClass {
  /** The file of the class and its line, relative to the package: `src/order.input.ts:8`. */
  readonly file: string;
  /** The class: `OrderInput`. */
  readonly name: string;
  readonly message: string;
}

/**
 * The classes of a package that carry leyyo decorators on their instance members only (a DTO of
 * `@Field`s, a plain class with a `@Deprecated()` method), read statically for `leyyo doctor`.
 * The core links such a class when its first instance is made (common-1728), so the start checks
 * (variants, deprecations) never see it before; a class decorator (`@Fqn(FQN)`, `@Dto()`) links it
 * at its definition, and so does a leyyo decorator on a static member.
 *
 * Only leyyo decorators count: the names a file imports, as values, from a `@leyyo/*` package
 * (`Field`, `Field as F`, `core.Field` of `import * as core`), never a name alone. A class with
 * any class decorator is left out, since the core may link it through a decorator of the project.
 */
export interface MemberOnlyClasses {
  /** The classes of `sources` (absolute `.ts` files); their files are relative to `dir`. */
  find(dir: string, sources: readonly string[]): MemberOnlyClass[];
}

/** The leyyo names one file imports. */
interface LeyyoNames {
  /** Local names of named imports: `Field`, `F` of `Field as F`. */
  readonly names: ReadonlySet<string>;
  /** Local names of namespace imports: `core` of `import * as core`. */
  readonly namespaces: ReadonlySet<string>;
}

class MemberOnlyClassesImpl implements MemberOnlyClasses {
  find(dir: string, sources: readonly string[]): MemberOnlyClass[] {
    return sources.flatMap((file) => this._findIn(dir, file));
  }

  /** The member-only classes of one file. */
  private _findIn(dir: string, file: string): MemberOnlyClass[] {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('@leyyo/')) {
      return [];
    }
    const source = packageReading.tree(file);
    const leyyo = this._leyyoNames(source);
    if (leyyo.names.size === 0 && leyyo.namespaces.size === 0) {
      return [];
    }
    const relative = path.relative(dir, file);
    const found: MemberOnlyClass[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isClassDeclaration(node) &&
        node.name !== undefined &&
        this._isMemberOnly(node, leyyo)
      ) {
        const name = node.name.text;
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        found.push({
          file: `${relative}:${String(line + 1)}`,
          name,
          message: `${name} carries leyyo decorators on its members only, so it is linked when its first instance is made and not checked at start (variants, deprecations); add @Fqn(FQN) (or @Dto() for a DTO) to check it early`,
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  }

  /**
   * Whether a class has no class decorator, no leyyo decorator on a static member, and a leyyo
   * decorator on an instance member.
   */
  private _isMemberOnly(node: ts.ClassDeclaration, leyyo: LeyyoNames): boolean {
    if ((ts.getDecorators(node) ?? []).length > 0) {
      return false;
    }
    let hasMember = false;
    for (const member of node.members) {
      if (!ts.canHaveDecorators(member)) {
        continue;
      }
      const isLeyyo = (ts.getDecorators(member) ?? []).some((d) => this._isLeyyo(d, leyyo));
      if (!isLeyyo) {
        continue;
      }
      const isStatic = (ts.getModifiers(member) ?? []).some(
        (m) => m.kind === ts.SyntaxKind.StaticKeyword,
      );
      if (isStatic) {
        // A decorator on a static member runs at the definition and links the class.
        return false;
      }
      hasMember = true;
    }
    return hasMember;
  }

  /** Whether a decorator is one of the file's leyyo imports: `@Field(...)`, `@core.Field(...)`. */
  private _isLeyyo(decorator: ts.Decorator, leyyo: LeyyoNames): boolean {
    let target = decorator.expression;
    while (ts.isCallExpression(target)) {
      target = target.expression;
    }
    // `@MaxLength.items(8)`: the factory's own member.
    while (
      ts.isPropertyAccessExpression(target) &&
      !(ts.isIdentifier(target.expression) && leyyo.namespaces.has(target.expression.text))
    ) {
      target = target.expression;
    }
    if (ts.isIdentifier(target)) {
      return leyyo.names.has(target.text);
    }
    return ts.isPropertyAccessExpression(target);
  }

  /** The value names a file imports from `@leyyo/*` packages. */
  private _leyyoNames(source: ts.SourceFile): LeyyoNames {
    const names = new Set<string>();
    const namespaces = new Set<string>();
    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !statement.moduleSpecifier.text.startsWith('@leyyo/')
      ) {
        continue;
      }
      const clause = statement.importClause;
      if (clause === undefined || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) {
        continue;
      }
      const bindings = clause.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
        namespaces.add(bindings.name.text);
      } else if (bindings !== undefined) {
        for (const element of bindings.elements) {
          if (!element.isTypeOnly) {
            names.add(element.name.text);
          }
        }
      }
    }
    return { names, namespaces };
  }
}

/** The classes that the core links only at their first instance; `leyyo doctor` hints at each. */
export const memberOnlyClasses: MemberOnlyClasses = new MemberOnlyClassesImpl();
