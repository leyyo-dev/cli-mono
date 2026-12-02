import fs from 'node:fs';
import path from 'node:path';
import {
  Node,
  Project,
  SyntaxKind,
  TypeFormatFlags,
  VariableDeclarationKind,
  Scope,
  type ClassDeclaration,
  type ObjectLiteralExpression,
  type ParameterDeclaration,
  type SourceFile,
} from 'ts-morph';

/** A `new DeveloperError(...)` of a package, with the texts it gives its reader. */
export interface DeveloperErrorNote {
  /** The key of the mistake (`leyyo.document.no-transactions`). */
  readonly key: string;
  /** The message, when it is a string literal or a simple template. */
  readonly message?: string;
  /** Why it happens: the `hint` param, when it is a string literal or a simple template. */
  readonly hint?: string;
  /** What to do: the `fix` param, when it is a string literal or a simple template. */
  readonly fix?: string;
  /** The first file that throws it, relative to the package, and its line. */
  readonly file: string;
  readonly line: number;
}

/** The capability flags a driver class declares (`get capabilities() { return { ... } }`). */
export interface CapabilityNote {
  /** The class that declares them. */
  readonly owner: string;
  /** The flags, in the order they are written. */
  readonly flags: Readonly<Record<string, boolean>>;
}

/** The caps of `PackageReference.signatures`, so the text stays readable. */
export interface SignatureOptions {
  /** The longest line; longer ones end with `…`. 160 by default. */
  readonly maxLineChars?: number;
  /** The members shown of a class, an interface or an enum; the rest are counted. 30 by default. */
  readonly maxMembers?: number;
  /** The whole text; the exports after it are only named. 16000 by default. */
  readonly maxTotalChars?: number;
}

/**
 * What a package tells a coding agent beyond its manifest (common-1367), read from its code: the
 * developer errors it throws with their `hint` and `fix`, the capability flags of its drivers and
 * the compact signatures of its exports.
 */
export interface PackageReference {
  /** The developer errors thrown in `src` of the package in `dir`, one per key, by key. */
  developerErrors(dir: string): readonly DeveloperErrorNote[];
  /** The capability flags of the classes in `src` of the package in `dir`. */
  capabilities(dir: string): readonly CapabilityNote[];
  /**
   * The exported functions, classes (public members), interfaces, types, enums and constants of
   * the package in `dir`, as TypeScript signatures without bodies; per entry of its `exports`,
   * from the `.d.ts` in `dist` when it is built, else from `src`. Empty when it has no entry.
   */
  signatures(dir: string, options?: SignatureOptions): string;
}

/** An entry point of a package: its specifier and the file its exports are read from. */
interface EntryPoint {
  readonly spec: string;
  readonly file: string;
}

const LINE_CHARS = 160;
const MEMBERS = 30;
const TOTAL_CHARS = 16000;
/** The names listed of the exports left out by the total cap. */
const LEFT_OUT_NAMES = 20;

class PackageReferenceImpl implements PackageReference {
  developerErrors(dir: string): readonly DeveloperErrorNote[] {
    const notes = new Map<string, DeveloperErrorNote>();
    for (const file of this._sources(dir).getSourceFiles()) {
      for (const call of file.getDescendantsOfKind(SyntaxKind.NewExpression)) {
        if (call.getExpression().getText() !== 'DeveloperError') {
          continue;
        }
        const [first, second, ...rest] = call.getArguments();
        const key = first === undefined ? undefined : this._text(first);
        if (key === undefined || notes.has(key)) {
          continue;
        }
        const last = [second, ...rest].at(-1);
        const params =
          last !== undefined && Node.isObjectLiteralExpression(last) ? last : undefined;
        const message =
          second !== undefined && !Node.isObjectLiteralExpression(second)
            ? this._text(second)
            : undefined;
        const hint = params === undefined ? undefined : this._param(params, 'hint');
        const fix = params === undefined ? undefined : this._param(params, 'fix');
        notes.set(key, {
          key,
          ...(message === undefined ? {} : { message }),
          ...(hint === undefined ? {} : { hint }),
          ...(fix === undefined ? {} : { fix }),
          file: this._relative(dir, file),
          line: call.getStartLineNumber(),
        });
      }
    }
    return [...notes.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  capabilities(dir: string): readonly CapabilityNote[] {
    const out: CapabilityNote[] = [];
    for (const file of this._sources(dir).getSourceFiles()) {
      for (const cls of file.getClasses()) {
        const name = cls.getName();
        const value = this._capabilityValue(cls);
        if (name === undefined || value === undefined) {
          continue;
        }
        const flags: Record<string, boolean> = {};
        for (const p of value.getProperties()) {
          if (!Node.isPropertyAssignment(p)) {
            continue;
          }
          const init = p.getInitializer();
          if (init?.getKind() === SyntaxKind.TrueKeyword) {
            flags[p.getName()] = true;
          } else if (init?.getKind() === SyntaxKind.FalseKeyword) {
            flags[p.getName()] = false;
          }
        }
        if (Object.keys(flags).length > 0) {
          out.push({ owner: name, flags });
        }
      }
    }
    return out;
  }

  signatures(dir: string, options: SignatureOptions = {}): string {
    const caps = {
      line: options.maxLineChars ?? LINE_CHARS,
      members: options.maxMembers ?? MEMBERS,
      total: options.maxTotalChars ?? TOTAL_CHARS,
    };
    const entries = this._entries(dir);
    const blocks: string[] = [];
    const leftOut: string[] = [];
    let size = 0;
    for (const entry of entries) {
      const project = entry.file.endsWith('.d.ts') ? this._declarations(dir) : this._sources(dir);
      const file = project.getSourceFile(entry.file);
      if (file === undefined) {
        continue;
      }
      const lines: string[] = entries.length > 1 ? [`// ${entry.spec}`] : [];
      const seen = new Set<string>();
      for (const [name, nodes] of file.getExportedDeclarations()) {
        const text = [
          ...new Set(nodes.flatMap((n) => this._declaration(n, name, caps.line, caps.members))),
        ]
          .filter((t) => !seen.has(t))
          .join('\n');
        if (text === '') {
          continue;
        }
        if (size + text.length > caps.total) {
          leftOut.push(name);
          continue;
        }
        seen.add(text);
        size += text.length + 1;
        lines.push(text);
      }
      if (lines.length > (entries.length > 1 ? 1 : 0)) {
        blocks.push(lines.join('\n'));
      }
    }
    if (leftOut.length > 0) {
      const named = leftOut.slice(0, LEFT_OUT_NAMES).join(', ');
      const more = leftOut.length > LEFT_OUT_NAMES ? ', …' : '';
      blocks.push(
        `// … ${String(leftOut.length)} more exports, see the .d.ts files of the package: ${named}${more}`,
      );
    }
    return blocks.join('\n\n');
  }

  /** The source files of the package, as `readManifest` reads them. */
  private _sources(dir: string): Project {
    const project = new Project({
      skipAddingFilesFromTsConfig: true,
      skipFileDependencyResolution: true,
    });
    const src = path.join(dir, 'src');
    if (fs.existsSync(src)) {
      project.addSourceFilesAtPaths([
        `${src}/**/*.ts`,
        `!${src}/**/*.test.ts`,
        `!${src}/**/*.d.ts`,
        `!${src}/assets/**`,
      ]);
    }
    return project;
  }

  /** The declaration files of the built package (`dist/**\/*.d.ts`). */
  private _declarations(dir: string): Project {
    const project = new Project({
      skipAddingFilesFromTsConfig: true,
      skipFileDependencyResolution: true,
    });
    project.addSourceFilesAtPaths([`${path.join(dir, 'dist')}/**/*.d.ts`]);
    return project;
  }

  /**
   * The entry points of the package: each key of `exports` (no patterns), else `types` or `main`,
   * else `src/index.ts`; the `.d.ts` of the build when it exists, else its source in `src`.
   */
  private _entries(dir: string): readonly EntryPoint[] {
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      name?: string;
      exports?: unknown;
      types?: unknown;
      typings?: unknown;
      main?: unknown;
    };
    const name = json.name ?? path.basename(dir);
    const targets: [string, string][] = [];
    const exportsMap =
      typeof json.exports === 'string' || Array.isArray(json.exports)
        ? { '.': json.exports }
        : json.exports;
    if (typeof exportsMap === 'object' && exportsMap !== null) {
      const keys = Object.keys(exportsMap);
      const map = keys.some((k) => k.startsWith('.')) ? exportsMap : { '.': exportsMap };
      for (const [key, value] of Object.entries(map)) {
        const target = this._target(value);
        if (key.includes('*') || key === './package.json' || target === undefined) {
          continue;
        }
        targets.push([key === '.' ? name : `${name}/${key.slice(2)}`, target]);
      }
    } else {
      const main = [json.types, json.typings, json.main].find((v) => typeof v === 'string');
      targets.push([name, typeof main === 'string' ? main : 'src/index.ts']);
    }
    const out: EntryPoint[] = [];
    for (const [spec, target] of targets) {
      const base = path
        .normalize(target)
        .replace(/\.(d\.ts|d\.mts|js|mjs|cjs|ts)$/, '')
        .replace(/^dist[\\/]/, '');
      const dts = path.join(dir, 'dist', `${base}.d.ts`);
      const source = path.join(dir, 'src', `${base.replace(/^src[\\/]/, '')}.ts`);
      const file = fs.existsSync(dts) ? dts : fs.existsSync(source) ? source : undefined;
      if (file !== undefined) {
        out.push({ spec, file: path.resolve(file) });
      }
    }
    return out;
  }

  /** The file of an `exports` value: its `types`, else its `default` or first condition. */
  private _target(value: unknown): string | undefined {
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return undefined;
    }
    const map = value as Record<string, unknown>;
    for (const key of ['types', 'default', 'import', 'require', 'node']) {
      const found = this._target(map[key]);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  /** The signature lines of an exported declaration; none for what is not one. */
  private _declaration(node: Node, name: string, lineCap: number, memberCap: number): string[] {
    const line = (text: string): string => this._line(text, lineCap);
    const typeParams = (n: Node): string => {
      const list = Node.isTypeParametered(n) ? n.getTypeParameters() : [];
      return list.length === 0 ? '' : `<${list.map((t) => this._compact(t.getText())).join(', ')}>`;
    };
    if (Node.isFunctionDeclaration(node)) {
      const overloads = node.getOverloads();
      const signatures = overloads.length > 0 ? overloads : [node];
      return signatures.map((s) =>
        line(
          `function ${name}${typeParams(s)}(${this._params(s.getParameters())})${this._returns(s)};`,
        ),
      );
    }
    if (Node.isClassDeclaration(node)) {
      return [this._class(node, name, typeParams(node), line, memberCap)];
    }
    if (Node.isInterfaceDeclaration(node)) {
      const heritage = node.getExtends().map((e) => this._compact(e.getText()));
      const members = node.getMembers().map((m) => line(`  ${m.getText()}`));
      return [
        this._block(
          `interface ${name}${typeParams(node)}${heritage.length === 0 ? '' : ` extends ${heritage.join(', ')}`}`,
          members,
          memberCap,
        ),
      ];
    }
    if (Node.isTypeAliasDeclaration(node)) {
      return [
        line(`type ${name}${typeParams(node)} = ${node.getTypeNode()?.getText() ?? 'unknown'};`),
      ];
    }
    if (Node.isEnumDeclaration(node)) {
      const members = node.getMembers().map((m) => line(`  ${m.getText()},`));
      return [this._block(`enum ${name}`, members, memberCap)];
    }
    if (Node.isVariableDeclaration(node)) {
      const type = node.getTypeNode()?.getText() ?? this._typeOf(node);
      const isConst =
        node.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const;
      return [
        line(`${isConst ? 'const' : 'let'} ${name}${type === undefined ? '' : `: ${type}`};`),
      ];
    }
    return [];
  }

  /** A class with its public members. */
  private _class(
    node: ClassDeclaration,
    name: string,
    typeParams: string,
    line: (text: string) => string,
    memberCap: number,
  ): string {
    const base = node.getExtends();
    const implemented = node.getImplements().map((i) => this._compact(i.getText()));
    const head = `${node.isAbstract() ? 'abstract ' : ''}class ${name}${typeParams}${base === undefined ? '' : ` extends ${this._compact(base.getText())}`}${implemented.length === 0 ? '' : ` implements ${implemented.join(', ')}`}`;
    const members: string[] = [];
    const getters = new Set<string>();
    for (const m of node.getMembers()) {
      if (Node.isClassStaticBlockDeclaration(m) || m.getScope() !== Scope.Public) {
        continue;
      }
      if (Node.isConstructorDeclaration(m)) {
        const overloads = m.getOverloads();
        for (const s of overloads.length > 0 ? overloads : [m]) {
          members.push(line(`  constructor(${this._params(s.getParameters())});`));
        }
        continue;
      }
      const memberName = m.getName();
      if (memberName.startsWith('_') || memberName.startsWith('#')) {
        continue;
      }
      const isStatic = m.isStatic() ? 'static ' : '';
      if (Node.isMethodDeclaration(m)) {
        const overloads = m.getOverloads();
        for (const s of overloads.length > 0 ? overloads : [m]) {
          const tp = s.getTypeParameters();
          members.push(
            line(
              `  ${isStatic}${memberName}${s.hasQuestionToken() ? '?' : ''}${tp.length === 0 ? '' : `<${tp.map((t) => t.getText()).join(', ')}>`}(${this._params(s.getParameters())})${this._returns(s)};`,
            ),
          );
        }
      } else if (Node.isPropertyDeclaration(m)) {
        const type = m.getTypeNode()?.getText() ?? this._typeOf(m);
        members.push(
          line(
            `  ${isStatic}${m.isReadonly() ? 'readonly ' : ''}${memberName}${m.hasQuestionToken() ? '?' : ''}${type === undefined ? '' : `: ${type}`};`,
          ),
        );
      } else if (Node.isGetAccessorDeclaration(m)) {
        getters.add(memberName);
        members.push(line(`  ${isStatic}get ${memberName}()${this._returns(m)};`));
      } else if (!getters.has(memberName)) {
        members.push(line(`  ${isStatic}set ${memberName}(${this._params(m.getParameters())});`));
      }
    }
    return this._block(head, [...new Set(members)], memberCap);
  }

  /** A block `head { members }`, its members capped. */
  private _block(head: string, members: readonly string[], memberCap: number): string {
    if (members.length === 0) {
      return `${head} {}`;
    }
    const shown = members.slice(0, memberCap);
    const more = members.length - shown.length;
    return [
      `${head} {`,
      ...shown,
      ...(more > 0 ? [`  // … ${String(more)} more members`] : []),
      '}',
    ].join('\n');
  }

  private _params(params: readonly ParameterDeclaration[]): string {
    return params
      .map((p) => {
        const type = p.getTypeNode()?.getText() ?? this._typeOf(p);
        const isOptional = p.hasQuestionToken() || p.hasInitializer();
        return `${p.isRestParameter() ? '...' : ''}${p.getNameNode().getText()}${isOptional ? '?' : ''}${type === undefined ? '' : `: ${type}`}`;
      })
      .join(', ');
  }

  /** `: T` of a function, a method or a getter: as written, else as the checker infers it. */
  private _returns(node: Node): string {
    if (!Node.isReturnTyped(node)) {
      return '';
    }
    const written = node.getReturnTypeNode()?.getText();
    if (written !== undefined) {
      return `: ${written}`;
    }
    const inferred = this._known(node.getReturnType().getText(node, TypeFormatFlags.NoTruncation));
    return inferred === undefined ? '' : `: ${inferred}`;
  }

  /** The type the checker infers for a node without one written; none when it knows nothing. */
  private _typeOf(node: Node): string | undefined {
    return this._known(node.getType().getText(node, TypeFormatFlags.NoTruncation));
  }

  /** A type text the checker really knows: not `any` and without `import("...")` paths. */
  private _known(text: string): string | undefined {
    return text === 'any' || text.includes('import(') ? undefined : text;
  }

  /** One line, without comments. */
  private _compact(text: string): string {
    return text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\s+/g, ' ')
      .replace(/([(<[]) /g, '$1')
      .replace(/ ([)>\]])/g, '$1')
      .trim();
  }

  /** One line of at most `max` characters, keeping its indent; a longer one ends with `…`. */
  private _line(text: string, max: number): string {
    const lead = /^ */.exec(text)?.[0] ?? '';
    const full = `${lead}${this._compact(text.slice(lead.length))}`;
    return full.length <= max ? full : `${full.slice(0, Math.max(0, max - 1))}…`;
  }

  /** The class's `capabilities` object: a getter returning a literal, or a property set to one. */
  private _capabilityValue(cls: ClassDeclaration): ObjectLiteralExpression | undefined {
    const getter = cls.getGetAccessor('capabilities');
    const returned = getter
      ?.getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .map((r) => r.getExpression())
      .find((e) => e !== undefined && Node.isObjectLiteralExpression(e));
    const property = cls.getProperty('capabilities')?.getInitializer();
    const value = returned ?? property;
    return value !== undefined && Node.isObjectLiteralExpression(value) ? value : undefined;
  }

  /** The `name` param of an object literal, when its text is known at build time. */
  private _param(params: Node, name: string): string | undefined {
    if (!Node.isObjectLiteralExpression(params)) {
      return undefined;
    }
    const property = params.getProperty(name);
    if (property === undefined || !Node.isPropertyAssignment(property)) {
      return undefined;
    }
    const init = property.getInitializer();
    return init === undefined ? undefined : this._text(init);
  }

  /**
   * The text of a string literal, or of a simple template: one whose placeholders are names or
   * property chains (`${member}`, `${this.fqn}`), written as `<member>`, `<fqn>`.
   */
  private _text(node: Node): string | undefined {
    if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) {
      return node.getLiteralValue();
    }
    if (!Node.isTemplateExpression(node)) {
      return undefined;
    }
    let out = node.getHead().getLiteralText();
    for (const span of node.getTemplateSpans()) {
      let expression = span.getExpression();
      // `${String(limit)}`, the form lint asks for numbers, reads as `<limit>`
      if (
        Node.isCallExpression(expression) &&
        expression.getExpression().getText() === 'String' &&
        expression.getArguments().length === 1
      ) {
        expression = expression.getArguments()[0] as typeof expression;
      }
      const isSimple =
        Node.isIdentifier(expression) ||
        (Node.isPropertyAccessExpression(expression) &&
          /^[\w$]+(\.[\w$]+)*$/.test(expression.getText()));
      if (!isSimple) {
        return undefined;
      }
      out += `<${expression.getText().replace(/^this\./, '')}>${span.getLiteral().getLiteralText()}`;
    }
    return out;
  }

  private _relative(dir: string, file: SourceFile): string {
    return path.relative(dir, file.getFilePath()).split(path.sep).join('/');
  }
}

/** The developer errors, capabilities and signatures of a package, read from its code. */
export const packageReference: PackageReference = new PackageReferenceImpl();
