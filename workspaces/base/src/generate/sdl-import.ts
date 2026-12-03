import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { addTest, fqnImport, needs, type KindInput } from './kind.ts';
import { camelOf, kebabOf, pascalOf, wordsOf } from './names.ts';
import { valueKinds } from './value.kinds.ts';

/** A type of the SDL: a name, a list of a type, or a type that is never null. */
type TypeRef =
  | { readonly kind: 'named'; readonly name: string }
  | { readonly kind: 'list'; readonly of: TypeRef }
  | { readonly kind: 'non-null'; readonly of: TypeRef };

/** A directive as written: its name and the values of its arguments. */
interface DirectiveJson {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/** An argument, or a field of an input type. */
interface ArgJson {
  readonly name: string;
  readonly type: TypeRef;
  readonly description?: string;
  readonly hasDefault: boolean;
  readonly default?: unknown;
  readonly directives: readonly DirectiveJson[];
}

/** A field of an object type or an interface. */
interface FieldJson {
  readonly name: string;
  readonly type: TypeRef;
  readonly description?: string;
  readonly args: readonly ArgJson[];
  readonly directives: readonly DirectiveJson[];
}

/** A type of the SDL, its extensions merged into it. */
interface TypeJson {
  readonly kind: 'object' | 'interface' | 'input' | 'enum' | 'union' | 'scalar';
  readonly name: string;
  readonly description?: string;
  readonly fields: readonly (FieldJson | ArgJson)[];
  readonly interfaces: readonly string[];
  readonly values: readonly { readonly name: string; readonly description?: string }[];
  readonly members: readonly string[];
  readonly directives: readonly DirectiveJson[];
}

/** A scalar the SDL uses, read back by the project's `@leyyo/graphql`. */
interface ScalarJson {
  readonly name: string;
  /** The type expression of `graphqlScalars.typeOf`; none for a scalar no format names. */
  readonly type?: string;
  /** The primitive of the format, for a format's scalar. */
  readonly primitive?: string;
}

/** What the child process reads from the SDL. */
interface SdlJson {
  readonly types: readonly TypeJson[];
  readonly roots: Readonly<Partial<Record<'query' | 'mutation' | 'subscription', string>>>;
  readonly scalars: readonly ScalarJson[];
}

/** The leyyo type of a value, its TypeScript type and what it needs. */
interface ValueType {
  readonly leyyo: string;
  readonly ts: string;
  /** Classes and literal types it names, by the file they are in. */
  readonly imports: readonly { readonly name: string; readonly file: string }[];
  /** Decorators the field needs besides `@Field` (the 32-bit limits of an `Int`). */
  readonly decorators: readonly string[];
  /** A note for the field (a scalar no format names). */
  readonly todo?: string;
}

/** What the child process prints before the reason it failed. */
const FAILED = 'LEYYO_SDL_FAILED:';
/** The limits of GraphQL's `Int`, a 32-bit integer. */
const INT_LIMITS = '@Integer({ min: -2147483648, max: 2147483647 })';
/** The TypeScript type of a format's primitive. */
const TS_OF_PRIMITIVE: Readonly<Record<string, string>> = {
  string: 'string',
  number: 'number',
  boolean: 'boolean',
  date: 'Date',
  bigint: 'bigint',
};
/** The TypeScript type of the expressions `graphqlScalars.typeOf` gives for the built-ins. */
const TS_OF_TYPE: Readonly<Record<string, string>> = {
  string: 'string',
  boolean: 'boolean',
  number: 'number',
  'leyyo.core.Integer': 'number',
  'leyyo.core.PlainText | leyyo.core.Integer': 'string | number',
  date: 'Date',
  bigint: 'bigint',
  unknown: 'unknown',
};
/** The directives of Apollo Federation the decorators of `@leyyo/graphql-federation` write. */
const FEDERATION = new Set([
  'key',
  'shareable',
  'external',
  'inaccessible',
  'requires',
  'provides',
  'tag',
]);
/** Directives every SDL may carry that need nothing here. */
const IGNORED = new Set(['deprecated', 'specifiedBy', 'link']);
/** A GraphQL enum value that maps one to one to a kebab-case value. */
const UPPER_SNAKE = /^_?[A-Z0-9]+(_[A-Z0-9]+)*$/;

/**
 * Reads the SDL in a Node.js process of its own with the project's `graphql` (`parse`) and
 * `@leyyo/graphql` (`graphqlScalars.typeOf`) and `@leyyo/core` (the primitives of the formats), so
 * the CLI depends on neither; prints the types as JSON, or a failure after `FAILED`.
 */
const SCRIPT = `const failed = (reason) => { process.stdout.write('${FAILED}' + reason, () => process.exit(0)); return new Promise(() => {}); };
const { createRequire } = await import('node:module');
const { pathToFileURL } = await import('node:url');
const { readFileSync } = await import('node:fs');
const req = createRequire(process.cwd() + '/package.json');
const load = async (name) => { try { return await import(pathToFileURL(req.resolve(name)).href); } catch { return failed('missing ' + name); } };
const g = await load('graphql');
const core = await load('@leyyo/core');
const lg = await load('@leyyo/graphql');
let doc;
try { doc = g.parse(readFileSync(process.argv[1], 'utf8')); } catch (e) { await failed(e instanceof Error ? e.message : String(e)); }
const ref = (t) => t.kind === 'NamedType' ? { kind: 'named', name: t.name.value } : { kind: t.kind === 'ListType' ? 'list' : 'non-null', of: ref(t.type) };
const dirs = (n) => (n.directives ?? []).map((d) => ({ name: d.name.value, args: Object.fromEntries((d.arguments ?? []).map((a) => [a.name.value, g.valueFromASTUntyped(a.value)])) }));
const desc = (n) => n.description?.value;
const arg = (a) => ({ name: a.name.value, type: ref(a.type), description: desc(a), hasDefault: a.defaultValue !== undefined, default: a.defaultValue === undefined ? undefined : g.valueFromASTUntyped(a.defaultValue), directives: dirs(a) });
const field = (f) => ({ name: f.name.value, type: ref(f.type), description: desc(f), args: (f.arguments ?? []).map(arg), directives: dirs(f) });
const KINDS = { ObjectTypeDefinition: 'object', ObjectTypeExtension: 'object', InterfaceTypeDefinition: 'interface', InterfaceTypeExtension: 'interface', InputObjectTypeDefinition: 'input', InputObjectTypeExtension: 'input', EnumTypeDefinition: 'enum', EnumTypeExtension: 'enum', UnionTypeDefinition: 'union', UnionTypeExtension: 'union', ScalarTypeDefinition: 'scalar', ScalarTypeExtension: 'scalar' };
const types = new Map();
const roots = {};
const used = new Set();
const walk = (t) => { if (t.kind === 'named') { used.add(t.name); } else { walk(t.of); } };
for (const d of doc.definitions) {
  if (d.kind === 'SchemaDefinition' || d.kind === 'SchemaExtension') {
    for (const o of d.operationTypes ?? []) { roots[o.operation] = o.type.name.value; }
    continue;
  }
  const kind = KINDS[d.kind];
  if (kind === undefined) { continue; }
  const t = types.get(d.name.value) ?? { kind, name: d.name.value, fields: [], interfaces: [], values: [], members: [], directives: [] };
  if (t.description === undefined && desc(d) !== undefined) { t.description = desc(d); }
  t.directives.push(...dirs(d));
  t.interfaces.push(...(d.interfaces ?? []).map((i) => i.name.value));
  t.members.push(...(d.types ?? []).map((m) => m.name.value));
  t.values.push(...(d.values ?? []).map((v) => ({ name: v.name.value, description: desc(v) })));
  t.fields.push(...(d.fields ?? []).map((f) => (kind === 'input' ? arg(f) : field(f))));
  types.set(d.name.value, t);
}
for (const t of types.values()) {
  if (t.kind === 'scalar') { used.add(t.name); }
  for (const f of t.fields) { walk(f.type); for (const a of f.args ?? []) { walk(a.type); } }
}
const scalars = [...used].filter((n) => !types.has(n) || types.get(n).kind === 'scalar').map((name) => {
  const type = lg.graphqlScalars.typeOf(name);
  const format = core.listFormats().find((f) => f.fqn === type);
  return { name, type, primitive: format?.primitive };
});
process.stdout.write(JSON.stringify({ types: [...types.values()], roots, scalars }));`;

/**
 * Writes Leyyo code from a GraphQL SDL (schema first), so an existing schema stays as it is:
 * `leyyo generate graphql Catalog --from schema.graphql`. A DTO per object, interface and input
 * type (`@GraphqlName` keeps its name), a literal per enum, the unions told apart by `__typename`,
 * one resolver of the root fields and one per type with fields that take arguments, the
 * federation directives as the decorators of `@leyyo/graphql-federation`, and a test that the
 * schema of the code breaks nothing of the SDL (`graphqlSdl.breakingChanges`).
 */
export interface SdlImport {
  /** Writes the files; the SDL is read with the project's `graphql` and `@leyyo/graphql`. */
  run(input: KindInput): void;
}

class SdlImportImpl implements SdlImport {
  run(input: KindInput): void {
    const from = input.options['from'];
    if (from === undefined || from === 'true') {
      throw new DeveloperError(
        'leyyo.cli.generate.no-sdl',
        'graphql needs the SDL: --from schema.graphql',
        {
          hint: 'The code is made from a GraphQL SDL file of the package.',
          fix: `Give it: leyyo generate graphql ${input.name} --from schema.graphql`,
        },
      );
    }
    if (input.shell === undefined) {
      throw new DeveloperError('leyyo.cli.generate.no-shell', 'The SDL cannot be read here', {
        hint: 'The SDL is read in a Node.js process with the graphql package of the project.',
        fix: 'Run it from the leyyo command line: leyyo generate graphql ...',
      });
    }
    const output = input.shell.capture(
      'node',
      ['--input-type=module', '-e', SCRIPT, from],
      input.workspace.dir,
    );
    if (output.startsWith(FAILED)) {
      const reason = output.slice(FAILED.length);
      throw new DeveloperError(
        'leyyo.cli.generate.sdl-unreadable',
        `${from} cannot be read: ${reason}`,
        {
          file: from,
          reason,
          hint: 'The SDL is parsed with the graphql package of the project, and its scalars are read back with @leyyo/graphql.',
          fix: reason.startsWith('missing ')
            ? `Install them first: ${input.workspace.installOf('@leyyo/graphql graphql')}`
            : `Fix the SDL (${from}); graphql's parse says where.`,
        },
      );
    }
    new SdlWriter(input, JSON.parse(output) as SdlJson, from).write();
  }
}

/** Writes the files of one SDL; one writer per run. */
class SdlWriter {
  private readonly _input: KindInput;
  private readonly _sdl: SdlJson;
  private readonly _from: string;
  private readonly _dir: string;
  private readonly _prefix: string;
  private readonly _types: ReadonlyMap<string, TypeJson>;
  private readonly _scalars: ReadonlyMap<string, ScalarJson>;
  private readonly _roots: ReadonlyMap<string, 'query' | 'mutation' | 'subscription'>;
  private readonly _dtos = new Map<string, { readonly cls: string; readonly file: string }>();
  private readonly _literals = new Map<string, { readonly type: string; readonly file: string }>();
  /** The members of every union, by the union's name. */
  private readonly _unions = new Map<string, readonly string[]>();
  /** The resolvers of the types, which the test imports with the root resolver. */
  private readonly _resolverFiles: string[] = [];
  /** What the developer must do, written at the end. */
  private readonly _report: string[] = [];

  constructor(input: KindInput, sdl: SdlJson, from: string) {
    this._input = input;
    this._sdl = sdl;
    this._from = from;
    this._dir = input.options['dir'] ?? kebabOf(wordsOf(input.name));
    this._prefix = input.workspace.fqnPrefix(input.draft);
    this._types = new Map(sdl.types.map((t) => [t.name, t]));
    this._scalars = new Map(sdl.scalars.map((s) => [s.name, s]));
    this._roots = new Map(
      (['query', 'mutation', 'subscription'] as const).map((op) => [
        sdl.roots[op] ?? pascalOf([op]),
        op,
      ]),
    );
  }

  write(): void {
    const input = this._input;
    for (const t of this._sdl.types) {
      if (this._roots.has(t.name)) {
        continue;
      }
      if (t.kind === 'enum') {
        this._literal(t.name);
      } else if (t.kind === 'object' || t.kind === 'interface' || t.kind === 'input') {
        this._dto(t.name);
      } else if (t.kind === 'union') {
        this._unions.set(t.name, t.members);
      }
    }
    const unionsFile = this._writeUnions();
    const resolverFile = this._writeRootResolver(unionsFile);
    for (const t of this._sdl.types) {
      if ((t.kind === 'object' || t.kind === 'interface') && !this._roots.has(t.name)) {
        this._writeTypeResolver(t);
      }
    }
    needs(input, '@leyyo/graphql');
    if (this._usesFederation()) {
      needs(input, '@leyyo/graphql-federation');
    }
    if (resolverFile !== undefined) {
      this._writeTest(resolverFile, unionsFile);
    }
    input.notes.push(...this._report.map((r) => `${this._from}: ${r}`));
  }

  /** The DTO of an object, interface or input type, written once. */
  private _dto(name: string): { readonly cls: string; readonly file: string } {
    const known = this._dtos.get(name);
    if (known !== undefined) {
      return known;
    }
    const t = this._types.get(name);
    if (t === undefined) {
      throw new DeveloperError('leyyo.cli.generate.unknown-type', `${name} is not in the SDL`, {
        type: name,
        hint: 'Every type a field names must be defined in the SDL.',
        fix: `Define ${name} in the SDL, or give the file that defines it with --from.`,
      });
    }
    const input = this._input;
    const cls = `${name}Dto`;
    const file = input.workspace.src(this._dir, `${kebabOf(wordsOf(name))}.dto.ts`);
    const entry = { cls, file };
    this._dtos.set(name, entry);
    const [parentName, ...others] = t.kind === 'input' ? [] : t.interfaces;
    if (others.length > 0) {
      this._report.push(
        `${name} implements ${t.interfaces.join(', ')}; a class extends one: it extends ${parentName ?? ''}Dto, write the fields of ${others.join(', ')} into it`,
      );
    }
    const parent = parentName === undefined ? undefined : this._dto(parentName);
    const inherited = new Set(
      parentName === undefined ? [] : this._allFields(parentName).map((f) => f.name),
    );
    const imports = new Imports(input, file);
    imports.add('@leyyo/core', 'Dto', 'Fqn');
    imports.add('@leyyo/graphql', 'GraphqlName');
    if (t.kind === 'interface') {
      imports.add('@leyyo/graphql', 'GraphqlInterface');
    }
    if (parent !== undefined) {
      imports.file(parent.file, parent.cls);
    }
    const lines: string[] = [];
    for (const f of t.fields) {
      // A field with arguments is resolved by `@GraphqlField` (see `_writeTypeResolver`).
      if (inherited.has(f.name) || ('args' in f && f.args.length > 0)) {
        continue;
      }
      lines.push(...this._fieldLines(f, t, imports));
    }
    const decorators = [
      ...(t.kind === 'interface' ? ['@GraphqlInterface()'] : []),
      `@GraphqlName('${name}')`,
      ...this._federationOf(t.directives, imports, `type ${name}`, 'class'),
      '@Fqn(FQN)',
      '@Dto()',
    ];
    const head =
      parent === undefined ? `export class ${cls}` : `export class ${cls} extends ${parent.cls}`;
    const content = [
      ...imports.lines(),
      fqnImport(input, file),
      '',
      this._jsdoc(t.description ?? `${name} of the SDL.`, ''),
      ...decorators,
      lines.length === 0 ? `${head} {}` : [`${head} {`, ...lines, '}'].join('\n'),
      '',
    ];
    input.draft.create(file, content.join('\n'));
    input.workspace.addExport(input.draft, file, [cls]);
    return entry;
  }

  /** The fields of a type and of the interfaces it extends. */
  private _allFields(name: string): readonly (FieldJson | ArgJson)[] {
    const t = this._types.get(name);
    if (t === undefined) {
      return [];
    }
    return [...t.fields, ...t.interfaces.flatMap((i) => this._allFields(i))];
  }

  /** The lines of one DTO field: its JSDoc, its decorators and the property. */
  private _fieldLines(
    f: FieldJson | ArgJson,
    owner: TypeJson,
    imports: Imports,
  ): readonly string[] {
    const value = this._valueOf(f.type, imports);
    const isOptional = f.type.kind !== 'non-null';
    const leyyo = isOptional ? `${value.leyyo} | undefined` : value.leyyo;
    const hasDefault = 'hasDefault' in f && f.hasDefault;
    const initial = hasDefault ? this._literalOf(f.default) : undefined;
    if (hasDefault && initial === undefined) {
      this._report.push(
        `${owner.name}.${f.name}: its default cannot be written as a field initializer; set it in the code`,
      );
    }
    imports.add('@leyyo/core', 'Field');
    if (value.decorators.length > 0) {
      imports.add('@leyyo/core', 'Integer');
    }
    const property =
      initial !== undefined
        ? `${f.name}${isOptional ? '?' : ''}: ${value.ts} = ${initial};`
        : isOptional
          ? `${f.name}?: ${value.ts};`
          : `${f.name}!: ${value.ts};`;
    const decorators = [
      `@Field('${leyyo}')`,
      ...value.decorators,
      ...this._federationOf(f.directives, imports, `${owner.name}.${f.name}`, 'field'),
    ];
    return [
      ...(f.description === undefined ? [] : [this._jsdoc(f.description, '  ')]),
      ...(value.todo === undefined ? [] : [`  // TODO(leyyo-sdl): ${value.todo}`]),
      // Each decorator on its own line above the property (cli-672).
      ...decorators.map((d) => `  ${d}`),
      `  ${property}`,
    ];
  }

  /** The leyyo type of a type of the SDL, without its own nullability. */
  private _valueOf(ref: TypeRef, imports: Imports): ValueType {
    if (ref.kind === 'non-null') {
      return this._valueOf(ref.of, imports);
    }
    if (ref.kind === 'list') {
      const item = this._valueOf(ref.of, imports);
      const isItemOptional = ref.of.kind !== 'non-null';
      return {
        ...item,
        leyyo: `List<${isItemOptional ? `${item.leyyo} | undefined` : item.leyyo}>`,
        ts: isItemOptional ? `(${item.ts} | undefined)[]` : `${this._wrap(item.ts)}[]`,
      };
    }
    const t = this._types.get(ref.name);
    if (t === undefined || t.kind === 'scalar') {
      return this._scalarOf(ref.name);
    }
    if (t.kind === 'enum') {
      const literal = this._literal(ref.name);
      imports.typeFile(literal.file, literal.type);
      return {
        leyyo: `${this._prefix}.${literal.type}`,
        ts: literal.type,
        imports: [],
        decorators: [],
      };
    }
    if (t.kind === 'union') {
      const members = t.members.map((m) => this._dto(m));
      for (const m of members) {
        imports.file(m.file, m.cls);
      }
      return {
        leyyo: members.map((m) => `${this._prefix}.${m.cls}`).join(' | '),
        ts: members.map((m) => m.cls).join(' | '),
        imports: [],
        decorators: [],
      };
    }
    const dto = this._dto(ref.name);
    imports.file(dto.file, dto.cls);
    return { leyyo: `${this._prefix}.${dto.cls}`, ts: dto.cls, imports: [], decorators: [] };
  }

  /** The leyyo type of a scalar: a built-in, a format that names it, or `unknown` with a TODO. */
  private _scalarOf(name: string): ValueType {
    const scalar = this._scalars.get(name);
    const type = scalar?.type;
    if (type === undefined) {
      this._report.push(
        `scalar ${name}: no format names it; its fields are unknown (TODO(leyyo-sdl))`,
      );
      return {
        leyyo: 'unknown',
        ts: 'unknown',
        imports: [],
        decorators: [],
        todo: `scalar ${name} has no format; define one with scalar: { name: '${name}' }`,
      };
    }
    const ts = TS_OF_TYPE[type] ?? TS_OF_PRIMITIVE[scalar?.primitive ?? ''] ?? 'unknown';
    return { leyyo: type, ts, imports: [], decorators: name === 'Int' ? [INT_LIMITS] : [] };
  }

  /** The literal of an enum, written once: its values in kebab-case. */
  private _literal(name: string): { readonly type: string; readonly file: string } {
    const known = this._literals.get(name);
    if (known !== undefined) {
      return known;
    }
    const t = this._types.get(name);
    const words = wordsOf(name);
    const type = pascalOf(words);
    if (type !== name) {
      this._report.push(`enum ${name} is the literal ${type}, so the schema calls it ${type}`);
    }
    const values = (t?.values ?? []).map((v) => {
      if (!UPPER_SNAKE.test(v.name)) {
        this._report.push(
          `enum ${name}: ${v.name} is no UPPER_SNAKE name; its value is ${kebabOf(wordsOf(v.name))}, named ${kebabOf(wordsOf(v.name)).toUpperCase().replace(/-/g, '_')} in the schema`,
        );
        return kebabOf(wordsOf(v.name));
      }
      return v.name
        .replace(/^_(?=[0-9])/, '')
        .toLowerCase()
        .replace(/_/g, '-');
    });
    valueKinds['literal']?.run({
      ...this._input,
      name: type,
      options: { values: values.join(','), dir: this._dir },
    });
    const entry = { type, file: this._input.workspace.src(this._dir, `${kebabOf(words)}.ts`) };
    this._literals.set(name, entry);
    return entry;
  }

  /** The file that names the unions and tells their members apart by `__typename`. */
  private _writeUnions(): string | undefined {
    if (this._unions.size === 0) {
      return undefined;
    }
    const input = this._input;
    const file = input.workspace.src(this._dir, 'unions.ts');
    const imports = new Imports(input, file);
    imports.add('@leyyo/core', 'variants');
    imports.add('@leyyo/graphql', 'graphqlUnions');
    const members = new Set([...this._unions.values()].flat());
    for (const m of members) {
      const dto = this._dto(m);
      imports.file(dto.file, dto.cls);
    }
    const map = [...members].map((m) => `  ${m}: ${this._dto(m).cls},`);
    const content = [
      '// The unions of the SDL: an SDL union carries no discriminator, so its members are told',
      '// apart by `__typename` (or by their class, when a resolver answers instances).',
      ...imports.lines(),
      '',
      "variants.define('__typename', undefined, {",
      ...map,
      '});',
      ...[...this._unions].map(
        ([name, list]) =>
          `graphqlUnions.name('${name}', [${list.map((m) => this._dto(m).cls).join(', ')}]);`,
      ),
      '',
    ];
    input.draft.create(file, content.join('\n'));
    input.workspace.addSideImport(input.draft, file);
    return file;
  }

  /** The resolver of the root fields (`Query`, `Mutation`, `Subscription`). */
  private _writeRootResolver(unionsFile: string | undefined): string | undefined {
    const input = this._input;
    const roots = [...this._roots].flatMap(([name, op]) => {
      const t = this._types.get(name);
      return t === undefined ? [] : [{ t, op }];
    });
    if (roots.length === 0) {
      this._report.push('the SDL has no Query: a GraphQL schema needs one');
      return undefined;
    }
    const words = wordsOf(input.name);
    const cls = `${pascalOf(words)}Resolver`;
    const file = input.workspace.src(this._dir, `${kebabOf(words)}.resolver.ts`);
    const imports = new Imports(input, file);
    imports.add('@leyyo/core', 'DeveloperError', 'Output');
    imports.add('@leyyo/graphql', 'GraphqlResolver');
    const taken = new Set<string>();
    const members = roots.flatMap(({ t, op }) =>
      t.fields.map((f) => this._method(f as FieldJson, t, op, imports, taken, cls)),
    );
    const content = [
      ...(unionsFile === undefined
        ? []
        : [`import '${input.workspace.specifier(file, unionsFile)}';`]),
      ...imports.lines(),
      '',
      `/** The root fields of ${this._from}. Generated by leyyo generate graphql --from. */`,
      '@GraphqlResolver()',
      `export class ${cls} {`,
      members.join('\n\n'),
      '}',
      '',
    ];
    input.draft.create(file, content.join('\n'));
    input.workspace.addExport(input.draft, file, [cls]);
    return file;
  }

  /** The resolver of the fields of a type that take arguments, and its reference resolver. */
  private _writeTypeResolver(t: TypeJson): void {
    const withArgs = t.fields.filter((f): f is FieldJson => 'args' in f && f.args.length > 0);
    const keys = t.directives.filter((d) => d.name === 'key' && d.args['resolvable'] !== false);
    if (withArgs.length === 0 && keys.length === 0) {
      return;
    }
    if (t.kind === 'interface' && withArgs.length > 0) {
      this._report.push(
        `interface ${t.name}: its fields with arguments are resolved on the types that implement it; write them there`,
      );
    }
    const input = this._input;
    const dto = this._dto(t.name);
    const cls = `${t.name}Resolver`;
    const file = input.workspace.src(this._dir, `${kebabOf(wordsOf(t.name))}.resolver.ts`);
    const imports = new Imports(input, file);
    imports.add('@leyyo/core', 'DeveloperError', 'Output');
    imports.add('@leyyo/graphql', 'GraphqlResolver');
    imports.file(dto.file, dto.cls);
    const taken = new Set<string>();
    const members =
      t.kind === 'interface'
        ? []
        : withArgs.map((f) => this._method(f, t, 'field', imports, taken, cls));
    const [key] = keys;
    if (key !== undefined) {
      const fields = key.args['fields'];
      members.push(this._reference(t, typeof fields === 'string' ? fields : 'id', imports, cls));
      if (keys.length > 1) {
        this._report.push(
          `${t.name} has several resolvable @key: the reference resolver takes the first; add the others to @GraphqlReference([...])`,
        );
      }
    }
    const content = [
      ...imports.lines(),
      '',
      `/** The fields of ${t.name} that take arguments${key === undefined ? '' : ', and its reference resolver'}. Generated by leyyo generate graphql --from. */`,
      `@GraphqlResolver(${dto.cls})`,
      `export class ${cls} {`,
      members.join('\n\n'),
      '}',
      '',
    ];
    input.draft.create(file, content.join('\n'));
    input.workspace.addExport(input.draft, file, [cls]);
    this._resolverFiles.push(file);
  }

  /** One resolver method: a root field (query, mutation, subscription) or a field of a type. */
  private _method(
    f: FieldJson,
    owner: TypeJson,
    op: 'query' | 'mutation' | 'subscription' | 'field',
    imports: Imports,
    taken: Set<string>,
    cls: string,
  ): string {
    const decorator = {
      query: 'GraphqlQuery',
      mutation: 'GraphqlMutation',
      subscription: 'GraphqlSubscription',
      field: 'GraphqlField',
    }[op];
    imports.add('@leyyo/graphql', decorator);
    // A method of the same name in another root (`order` of Query and Mutation) gets the root's
    // word, and the decorator keeps the field's name.
    const member = taken.has(f.name) ? `${f.name}${pascalOf([op])}` : f.name;
    taken.add(member);
    const value = this._valueOf(f.type, imports);
    if (value.todo !== undefined) {
      imports.add('@leyyo/core', 'DeveloperError');
    }
    const isOptional = f.type.kind !== 'non-null';
    const output = isOptional ? `${value.leyyo} | undefined` : value.leyyo;
    const ts = isOptional ? `${value.ts} | undefined` : value.ts;
    const lines = [
      ...(f.description === undefined ? [] : [this._jsdoc(f.description, '  ')]),
      `  @${decorator}(${member === f.name ? '' : `'${f.name}'`})`,
      ...this._federationOf(f.directives, imports, `${owner.name}.${f.name}`, 'method').map(
        (d) => `  ${d}`,
      ),
    ];
    let params = '';
    if (f.args.length > 0) {
      const args = this._argsDto(owner, f);
      imports.add('@leyyo/core', 'Input');
      imports.file(args.file, args.cls);
      lines.push(`  @Input(${args.cls})`);
      params = `input: ${args.cls}`;
    }
    lines.push(`  @Output('${output}')`);
    const error = `new DeveloperError('${this._prefix}.${kebabOf(wordsOf(cls))}.not-implemented', '${cls}.${member} is not written yet')`;
    if (op === 'subscription') {
      lines.push(
        `  ${member}(${params}): AsyncIterable<${value.ts}> {`,
        ...(params === '' ? [] : ['    void input;']),
        `    throw ${error};`,
        '  }',
      );
    } else {
      lines.push(
        `  ${member}(${params}): Promise<${ts}> {`,
        ...(params === '' ? [] : ['    void input;']),
        `    return Promise.reject(${error});`,
        '  }',
      );
    }
    return lines.join('\n');
  }

  /** The reference resolver of an entity, its key fields as its input. */
  private _reference(t: TypeJson, fields: string, imports: Imports, cls: string): string {
    imports.add('@leyyo/graphql-federation', 'GraphqlReference');
    imports.add('@leyyo/core', 'Input');
    const names = fields.trim().split(/\s+/);
    const own = new Map(this._allFields(t.name).map((f) => [f.name, f]));
    if (names.some((n) => !own.has(n) || n.includes('{'))) {
      this._report.push(
        `${t.name} @key(fields: "${fields}"): a nested key; write the fields of its input DTO`,
      );
    }
    const key = this._keyDto(
      t,
      names.filter((n) => own.has(n)).map((n) => own.get(n) as FieldJson),
    );
    imports.file(key.file, key.cls);
    const dto = this._dto(t.name);
    const member = camelOf(wordsOf(`${t.name}-reference`));
    return [
      `  @GraphqlReference('${fields}')`,
      `  @Input(${key.cls})`,
      `  @Output('${this._prefix}.${dto.cls} | undefined')`,
      `  ${member}(input: ${key.cls}): Promise<${dto.cls} | undefined> {`,
      '    void input;',
      `    return Promise.reject(new DeveloperError('${this._prefix}.${kebabOf(wordsOf(cls))}.not-implemented', '${cls}.${member} is not written yet'));`,
      '  }',
    ].join('\n');
  }

  /** The input DTO of the key fields of an entity. */
  private _keyDto(
    t: TypeJson,
    fields: readonly (FieldJson | ArgJson)[],
  ): { readonly cls: string; readonly file: string } {
    return this._inputDto(
      `${t.name}Key`,
      t,
      fields.map((f) => ({ ...f, args: [] })),
    );
  }

  /** The input DTO of the arguments of a field. */
  private _argsDto(owner: TypeJson, f: FieldJson): { readonly cls: string; readonly file: string } {
    return this._inputDto(`${owner.name}${pascalOf(wordsOf(f.name))}Args`, owner, f.args);
  }

  /** An input DTO made here (arguments, keys); its fields become the arguments of the field. */
  private _inputDto(
    base: string,
    owner: TypeJson,
    fields: readonly (FieldJson | ArgJson)[],
  ): { readonly cls: string; readonly file: string } {
    const input = this._input;
    const cls = `${base}Dto`;
    const file = input.workspace.src(this._dir, `${kebabOf(wordsOf(base))}.dto.ts`);
    const imports = new Imports(input, file);
    imports.add('@leyyo/core', 'Dto', 'Fqn');
    const lines = fields.flatMap((f) => this._fieldLines({ ...f, directives: [] }, owner, imports));
    input.draft.create(
      file,
      [
        ...imports.lines(),
        fqnImport(input, file),
        '',
        `/** The input of ${base}. */`,
        '@Fqn(FQN)',
        '@Dto()',
        lines.length === 0
          ? `export class ${cls} {}`
          : [`export class ${cls} {`, ...lines, '}'].join('\n'),
        '',
      ].join('\n'),
    );
    input.workspace.addExport(input.draft, file, [cls]);
    return { cls, file };
  }

  /** The decorators of the federation directives of a type or a field. */
  private _federationOf(
    directives: readonly DirectiveJson[],
    imports: Imports,
    at: string,
    target: 'class' | 'field' | 'method',
  ): string[] {
    const decorators: string[] = [];
    for (const d of directives) {
      if (IGNORED.has(d.name)) {
        continue;
      }
      if (!FEDERATION.has(d.name)) {
        this._report.push(`${at}: @${d.name} has no decorator; add it by hand`);
        continue;
      }
      const text = (v: unknown): string => `'${String(v).replace(/'/g, "\\'")}'`;
      switch (d.name) {
        case 'key':
          // A resolvable key comes with the reference resolver (`_writeTypeResolver`).
          if (d.args['resolvable'] === false) {
            imports.add('@leyyo/graphql-federation', 'GraphqlKey');
            decorators.push(`@GraphqlKey(${text(d.args['fields'])}, { resolvable: false })`);
          }
          break;
        case 'requires':
        case 'provides': {
          const name = d.name === 'requires' ? 'GraphqlRequires' : 'GraphqlProvides';
          imports.add('@leyyo/graphql-federation', name);
          decorators.push(`@${name}(${text(d.args['fields'])})`);
          break;
        }
        case 'tag':
          imports.add('@leyyo/graphql-federation', 'GraphqlTag');
          decorators.push(`@GraphqlTag(${text(d.args['name'])})`);
          break;
        default: {
          if (d.name === 'external' && target !== 'field') {
            this._report.push(`${at}: @external is for fields of a type`);
            break;
          }
          const name = `Graphql${pascalOf([d.name])}`;
          imports.add('@leyyo/graphql-federation', name);
          decorators.push(`@${name}()`);
        }
      }
    }
    return decorators;
  }

  /** Whether the SDL uses a directive of Apollo Federation. */
  private _usesFederation(): boolean {
    return this._sdl.types.some(
      (t) =>
        t.directives.some((d) => FEDERATION.has(d.name)) ||
        t.fields.some((f) => f.directives.some((d) => FEDERATION.has(d.name))),
    );
  }

  /** The test that the schema of the code breaks nothing of the SDL. */
  private _writeTest(resolverFile: string, unionsFile: string | undefined): void {
    const input = this._input;
    const words = wordsOf(input.name);
    const cls = `${pascalOf(words)}Resolver`;
    const testDir = path.join(input.workspace.dir, 'test');
    const sdl = path.relative(testDir, path.join(input.workspace.dir, this._from));
    const literals = input.workspace.src('literals.ts');
    addTest(
      input,
      resolverFile,
      cls,
      [
        `import { readFileSync } from 'node:fs';`,
        `import { graphqlSdl, resolverClasses, schemaBuilder } from '@leyyo/graphql';`,
        ...(this._literals.size > 0 ? [`import '<rel:${literals}>';`] : []),
        ...(unionsFile === undefined ? [] : [`import '<rel:${unionsFile}>';`]),
        ...this._resolverFiles.map((f) => `import '<rel:${f}>';`),
        `import { ${cls} } from '<self>';`,
      ],
      [
        [
          `keeps the schema of ${this._from}`,
          [
            `const sdl = readFileSync(new URL('${sdl.split(path.sep).join('/')}', import.meta.url), 'utf8');`,
            `assert.ok(resolverClasses().includes(${cls}));`,
            'testMatch.same(',
            '  graphqlSdl.breakingChanges(sdl, schemaBuilder.build(resolverClasses())).map((c) => c.description),',
            '  [],',
            ');',
          ],
        ],
      ],
    );
  }

  /** A JSDoc of one or more lines. */
  private _jsdoc(text: string, indent: string): string {
    const lines = text.replace(/\*\//g, '* /').split('\n');
    return lines.length === 1
      ? `${indent}/** ${lines[0] ?? ''} */`
      : [`${indent}/**`, ...lines.map((l) => `${indent} * ${l}`.trimEnd()), `${indent} */`].join(
          '\n',
        );
  }

  /** A default value as TypeScript, when it can be written: text, number, boolean, a list of them. */
  private _literalOf(value: unknown): string | undefined {
    if (typeof value === 'string') {
      return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    if (Array.isArray(value)) {
      const items = value.map((v) => this._literalOf(v));
      return items.every((i) => i !== undefined) ? `[${items.join(', ')}]` : undefined;
    }
    return undefined;
  }

  /** A TypeScript type ready for `[]`: a union in parentheses. */
  private _wrap(ts: string): string {
    return ts.includes(' ') ? `(${ts})` : ts;
  }
}

/** The import lines of one generated file, by module and by file. */
class Imports {
  private readonly _input: KindInput;
  private readonly _file: string;
  private readonly _modules = new Map<string, Set<string>>();
  private readonly _files = new Map<string, Set<string>>();
  private readonly _typeFiles = new Map<string, Set<string>>();

  constructor(input: KindInput, file: string) {
    this._input = input;
    this._file = file;
  }

  /** Names of a package. */
  add(module: string, ...names: string[]): void {
    const set = this._modules.get(module) ?? new Set<string>();
    for (const n of names) {
      set.add(n);
    }
    this._modules.set(module, set);
  }

  /** A class of another file of the package. */
  file(file: string, name: string): void {
    if (file === this._file) {
      return;
    }
    const set = this._files.get(file) ?? new Set<string>();
    set.add(name);
    this._files.set(file, set);
  }

  /** A type of another file of the package. */
  typeFile(file: string, name: string): void {
    const set = this._typeFiles.get(file) ?? new Set<string>();
    set.add(name);
    this._typeFiles.set(file, set);
  }

  /** The import lines: packages first, then the files of the package. */
  lines(): string[] {
    const sorted = (set: Set<string>): string =>
      [...set].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })).join(', ');
    const { workspace } = this._input;
    return [
      ...[...this._modules].map(([m, names]) => `import { ${sorted(names)} } from '${m}';`),
      ...[...this._files].map(
        ([f, names]) => `import { ${sorted(names)} } from '${workspace.specifier(this._file, f)}';`,
      ),
      ...[...this._typeFiles].map(
        ([f, names]) =>
          `import type { ${sorted(names)} } from '${workspace.specifier(this._file, f)}';`,
      ),
    ];
  }
}

/** Writes Leyyo code from a GraphQL SDL. */
export const sdlImport: SdlImport = new SdlImportImpl();
