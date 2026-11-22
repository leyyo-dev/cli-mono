import fs from 'node:fs';
import path from 'node:path';
import { formatType, parseType, unionType, type TypeNode } from '@leyyo/core';
import {
  Node,
  Project,
  Scope as TsScope,
  type ClassDeclaration,
  type InterfaceDeclaration,
  type MethodDeclaration,
  type PropertySignature,
  type SourceFile,
  type TypeAliasDeclaration,
  type TypeElementTypes,
} from 'ts-morph';
import { HANDLER_KINDS, readManifest, VERBS } from './extract.ts';
import { packageNamespace } from './package-namespace.ts';
import {
  decoratorOf,
  projectOf,
  relativeOf,
  TypeWriter,
  withUndefined,
  type FillProblem,
  fillSettingsOf,
  isDiscriminatedRef,
  isShapeAlias,
  packageFolderOf,
  unmatchedWarnings,
  type FieldReading,
  type Scope,
} from './fill.ts';
import { installedDir } from './deps.ts';
import { unionProblems, variantRulesOf } from './unions.ts';
import type { Manifest } from './manifest.ts';

/** The version of the layout of `types.json`; a reader refuses another one. */
export const TYPES_VERSION = 1;

/** Where `leyyo gen` writes the records of a package, relative to the package. */
export const TYPES_FILE = 'src/assets/leyyo/types.json';

/** What the JSDoc of a type or a field says for the catalog and the documents. */
export interface DocTags {
  /** `@deprecated`, with its text when it has one. */
  readonly deprecated?: string | true;
  /** `@example`. */
  readonly example?: string;
  /** `@since`: the version that added it. */
  readonly since?: string;
}

/** A field of a record: its type expression, as `@Field` takes it. */
export interface TypeField extends DocTags {
  readonly type: string;
  /** The options of its format type (`Iban<{ countries: ['TR'] }>`). */
  readonly options?: unknown;
  /** The rules of its tags, in their written order. */
  readonly rules?: readonly { readonly fqn: string; readonly options?: unknown }[];
  /** `ServerSet<T>`: set by the server, its input value ignored. */
  readonly serverSet?: boolean;
  /** `Secret<T>`: masked in logs and answers. */
  readonly secret?: boolean;
  /** `Discriminated<field, map>`: the field and the FQN of each value's member. */
  readonly discriminator?: {
    readonly field: string;
    readonly map: Readonly<Record<string, string>>;
  };
  /** `DiscriminatedKeys<map>`: the FQN of each key's member. */
  readonly discriminatorKeys?: Readonly<Record<string, string>>;
}

/** The record of one type: its fields, type parameters and parents. */
export interface TypeRecord extends DocTags {
  readonly params?: readonly string[];
  readonly extends?: readonly string[];
  /** A type alias of a union: its type expression; a record of an alias has no fields. */
  readonly alias?: string;
  /** `type X = Discriminated<field, map>`: the field and the FQN of each value's member. */
  readonly discriminator?: {
    readonly field: string;
    readonly map: Readonly<Record<string, string>>;
  };
  /** `type X = DiscriminatedKeys<map>`: the FQN of each key's member. */
  readonly discriminatorKeys?: Readonly<Record<string, string>>;
  readonly fields?: Readonly<Record<string, TypeField>>;
  /** What it does with undeclared input fields (`leyyo.Strict`, `leyyo.AllowExtraProperties`). */
  readonly extra?: 'allow' | 'reject';
  /** Class-level rules of a marker interface (`leyyo.RequiresAny<['email', 'phone']>`). */
  readonly rules?: readonly { readonly fqn: string; readonly options?: unknown }[];
}

/** The signature of a handler: the type expressions of its input and its output. */
export interface HandlerRecord {
  readonly input?: string;
  readonly output?: string;
}

/** The content of `types.json`. */
export interface TypesFile {
  readonly version: number;
  readonly package: { readonly name: string; readonly version?: string | undefined };
  /** The package of each FQN scope the records refer to (`leyyo/cli-mono` [17]). */
  readonly packages: Readonly<Record<string, string>>;
  /**
   * The installed version of each of those packages, so the core warns when it finds another
   * major version at runtime (leyyo/common-mono [106]).
   */
  readonly versions: Readonly<Record<string, string>>;
  readonly types: Readonly<Record<string, TypeRecord>>;
  /** The signatures of the handlers, by `{class FQN}.{method}`. */
  readonly handlers: Readonly<Record<string, HandlerRecord>>;
  /**
   * The file of an application: its own records and those of its packages it reaches, so it
   * reads this one file only, also in a bundle.
   */
  readonly merged?: true;
}

/** What `generateTypes` found, and whether the file is out of date. */
export interface GenResult {
  readonly file: TypesFile;
  /** The path of `types.json`, absolute. */
  readonly path: string;
  /** Whether the file on disk differs from the generated one (or is missing). */
  readonly isStale: boolean;
  /** Whether the file was written. */
  readonly isWritten: boolean;
  readonly problems: readonly FillProblem[];
  readonly warnings: readonly FillProblem[];
}

/** Options of `generateTypes`. */
export interface GenOptions {
  /** Writes the file when it is stale; without it nothing is written (`--check`, a dry run). */
  readonly isWrite?: boolean;
}

/** The text of `types.json`: the types sorted by FQN, two spaces, a final line break. */
export function typesText(file: TypesFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Generates the records of the `@Infer` classes of the package in `dir` (`leyyo gen`): each
 * public instance field with the type expression of its TypeScript type, the names of the package
 * and of its dependencies (`deps`) as their FQNs, a format type as its validator's FQN. A class
 * without an FQN, or a field whose type has no type expression, is a problem and is left out.
 */
export function generateTypes(
  dir: string,
  deps: readonly Manifest[],
  options: GenOptions = {},
): GenResult {
  const own = readManifest(dir);
  const project = projectOf(dir);
  const writer = new TypeWriter(own, deps, project, dir);
  const problems: FillProblem[] = [];
  const warnings: FillProblem[] = [];
  const types: Record<string, TypeRecord> = {};
  const handlers: Record<string, HandlerRecord> = {};
  const shapes = shapesOf(dir, project, own, problems);
  writer.useShapes(new Map([...shapes].map(([name, s]) => [name, s.fqn])));
  writer.useSettings(fillSettingsOf(dir));
  warnings.push(...formatNameWarnings(dir, project));
  for (const [, shape] of shapes) {
    const record = shapeRecordOf(dir, shape, writer, problems, warnings);
    if (record !== undefined) {
      types[shape.fqn] = record;
    }
  }
  for (const file of project.getSourceFiles()) {
    for (const cls of file.getClasses()) {
      Object.assign(handlers, handlersOf(dir, file, cls, own, writer, problems));
      if (decoratorOf(file, cls.getDecorators(), 'Infer') === undefined) {
        continue;
      }
      const record = recordOf(dir, file, cls, own, writer, problems, warnings);
      if (record !== undefined) {
        types[record.fqn] = record.record;
      }
    }
  }
  warnings.push(...unmatchedWarnings(writer));
  // The unions are resolved as the core resolves them at the start, with the rules of the source.
  const names = new Map<string, string>([
    ...own.entries.flatMap((e) => (e.fqn === undefined ? [] : [[e.name, e.fqn] as const])),
    ...[...shapes].map(([name, shape]) => [name, shape.fqn] as const),
  ]);
  const rules = variantRulesOf(dir, project, names, problems);
  problems.push(
    ...unionProblems(types, new Map([...packageRecords(dir), ...Object.entries(types)]), rules),
  );
  const isApp = isApplication(dir);
  if (isApp) {
    Object.assign(types, reachedRecords(dir, types, handlers));
  }
  const packages = Object.fromEntries(
    [...writer.packagesUsed()].sort(([a], [b]) => a.localeCompare(b)),
  );
  const generated: TypesFile = {
    version: TYPES_VERSION,
    package: { name: own.package.name, version: own.package.version },
    packages,
    versions: versionsOf(dir, Object.values(packages)),
    ...(isApp ? { merged: true as const } : {}),
    types: Object.fromEntries(Object.entries(types).sort(([a], [b]) => a.localeCompare(b))),
    handlers: Object.fromEntries(Object.entries(handlers).sort(([a], [b]) => a.localeCompare(b))),
  };
  const target = path.join(dir, TYPES_FILE);
  const text = typesText(generated);
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
  const isStale = current !== text;
  if (isStale && options.isWrite === true) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  // A derived namespace is locked in package.json the first time (common-220); a lock that the
  // derivation left is the build's to refuse (`leyyo-build manifest --rename-namespace`).
  if (
    options.isWrite === true &&
    own.namespace?.derivedFrom !== undefined &&
    packageNamespace.lockOf(dir) === undefined
  ) {
    packageNamespace.writeLock(dir, own.namespace);
  }
  return {
    file: generated,
    path: target,
    isStale,
    isWritten: isStale && options.isWrite === true,
    problems,
    warnings,
  };
}

/** The record of one `@Infer` class, under its FQN from the manifest. */
function recordOf(
  dir: string,
  file: SourceFile,
  cls: ClassDeclaration,
  own: Manifest,
  writer: TypeWriter,
  problems: FillProblem[],
  warnings: FillProblem[],
): { fqn: string; record: TypeRecord } | undefined {
  const name = cls.getName() ?? '(anonymous)';
  const relative = relativeOf(dir, file);
  const place = { file: relative, line: cls.getStartLineNumber(), class: name, member: undefined };
  const fqn = own.entries.find((e) => e.name === name && e.file === relative)?.fqn;
  if (fqn === undefined) {
    problems.push({
      ...place,
      message: `${name} has @Infer but no FQN; give it one (@Fqn(FQN))`,
    });
    return undefined;
  }
  warnings.push(
    ...writer.classRedundancies(cls, file, true).map((message) => ({ ...place, message })),
  );
  const params = cls.getTypeParameters().map((t) => t.getName());
  const fields: Record<string, TypeField> = {};
  for (const p of cls.getProperties()) {
    if (
      p.isStatic() ||
      p.getScope() === TsScope.Private ||
      p.getScope() === TsScope.Protected ||
      p.getName().startsWith('#')
    ) {
      continue;
    }
    const scope: Scope = { file, params: new Set(params), problems: [], warnings: [] };
    const memberPlace = { ...place, line: p.getStartLineNumber(), member: p.getName() };
    const typeNode = p.getTypeNode();
    const reading =
      typeNode === undefined
        ? { type: writer.infer(p, scope), rules: [], serverSet: false, secret: false }
        : writer.convertField(typeNode, scope);
    if (typeNode !== undefined) {
      writer.redundancies(p, reading, scope, true);
    }
    warnings.push(...(scope.warnings ?? []).map((message) => ({ ...memberPlace, message })));
    if (scope.isIgnored === true) {
      continue;
    }
    const field = fieldOf(reading, p.hasQuestionToken());
    if (field === undefined) {
      problems.push(...scope.problems.map((message) => ({ ...memberPlace, message })));
      continue;
    }
    fields[p.getName()] = { ...field, ...docTagsOf(p) };
  }
  const parent = cls.getExtends();
  const parentFqn =
    parent === undefined
      ? undefined
      : own.entries.find((e) => e.name === parent.getExpression().getText())?.fqn;
  return {
    fqn,
    record: {
      ...docTagsOf(cls),
      ...(params.length === 0 ? {} : { params }),
      ...(parentFqn === undefined ? {} : { extends: [parentFqn] }),
      fields,
    },
  };
}

/** The field of a record from what the type writer read; `undefined` without a type. */
function fieldOf(reading: FieldReading, isOptional: boolean): TypeField | undefined {
  if (reading.type === undefined) {
    return undefined;
  }
  const type = isOptional ? withUndefined(reading.type) : reading.type;
  return {
    type: formatType(type),
    ...('options' in reading ? { options: reading.options } : {}),
    ...(reading.rules.length === 0 ? {} : { rules: reading.rules }),
    ...(reading.serverSet ? { serverSet: true } : {}),
    ...(reading.secret ? { secret: true } : {}),
    ...(reading.discriminator === undefined ? {} : { discriminator: reading.discriminator }),
    ...(reading.discriminatorKeys === undefined
      ? {}
      : { discriminatorKeys: reading.discriminatorKeys }),
  };
}

/** A shape of the package: an exported interface (all its declarations) or type alias. */
interface Shape {
  readonly name: string;
  readonly fqn: string;
  readonly interfaces: readonly InterfaceDeclaration[];
  readonly alias: TypeAliasDeclaration | undefined;
}

/**
 * The shapes of the package, by name: its exported interfaces and its exported type aliases of an
 * object type, an intersection or a union of them, each under the package's prefix and its name.
 * Format aliases and aliases of primitives or functions are no shapes.
 */
function shapesOf(
  dir: string,
  project: ReturnType<typeof projectOf>,
  own: Manifest,
  problems: FillProblem[],
): Map<string, Shape> {
  const shapes = new Map<string, Shape>();
  const prefix = own.fqnPrefix;
  for (const file of project.getSourceFiles()) {
    const interfaces = file.getInterfaces().filter((i) => i.isExported());
    const aliases = file.getTypeAliases().filter((a) => a.isExported() && isShapeAlias(a));
    if ((interfaces.length > 0 || aliases.length > 0) && prefix === undefined) {
      problems.push({
        file: relativeOf(dir, file),
        line: 1,
        class: '(shapes)',
        member: undefined,
        message:
          'the package has no FQN prefix for its interfaces; write src/namespace.ts, or "leyyo": { "fqn": "..." } in a types-only package.json',
      });
      return shapes;
    }
    for (const declaration of interfaces) {
      const name = declaration.getName();
      const known = shapes.get(name);
      shapes.set(name, {
        name,
        fqn: `${String(prefix)}.${name}`,
        interfaces: [...(known?.interfaces ?? []), declaration],
        alias: known?.alias,
      });
    }
    for (const alias of aliases) {
      const name = alias.getName();
      shapes.set(name, {
        name,
        fqn: `${String(prefix)}.${name}`,
        interfaces: shapes.get(name)?.interfaces ?? [],
        alias,
      });
    }
  }
  return shapes;
}

/** The record of a shape: the fields of its members, its parents and its markers. */
function shapeRecordOf(
  dir: string,
  shape: Shape,
  writer: TypeWriter,
  problems: FillProblem[],
  warnings: FillProblem[],
): TypeRecord | undefined {
  const fields: Record<string, TypeField> = {};
  const parents: string[] = [];
  const rules: { fqn: string; options?: unknown }[] = [];
  let extra: 'allow' | 'reject' | undefined;
  const members: TypeElementTypes[] = [];
  const declaration = shape.interfaces[0] ?? shape.alias;
  if (declaration === undefined) {
    return undefined;
  }
  const file = declaration.getSourceFile();
  const params = [...new Set(declaration.getTypeParameters().map((t) => t.getName()))];
  const place = {
    file: relativeOf(dir, file),
    line: declaration.getStartLineNumber(),
    class: shape.name,
    member: undefined,
  };
  const scopeOf = (): Scope => ({ file, params: new Set(params), problems: [], warnings: [] });
  // An interface: its parents (tags as rules and markers, other types as parents) and members.
  for (const iface of shape.interfaces) {
    for (const heritage of iface.getExtends()) {
      const scope = scopeOf();
      const tag = writer.heritageTag(heritage, scope);
      if (tag?.fqn === 'leyyo.core.Strict') {
        extra = 'reject';
      } else if (tag?.fqn === 'leyyo.core.AllowExtraProperties') {
        extra = 'allow';
      } else if (tag !== undefined) {
        rules.push(tag);
      } else {
        const parent = parentOf(
          heritage.getText(),
          heritage.getTypeArguments().length,
          writer,
          scope,
        );
        if (parent === undefined) {
          problems.push(...scope.problems.map((message) => ({ ...place, message })));
        } else {
          parents.push(parent);
        }
      }
      warnings.push(...(scope.warnings ?? []).map((message) => ({ ...place, message })));
    }
    members.push(...iface.getMembers());
  }
  // A type alias: an object type, an intersection of parents and object types, or a union.
  const aliasNode = shape.alias?.getTypeNode();
  // `type Vehicle = Discriminated<'type', { cr: Car; tr: Truck }>`: a union with its map.
  if (aliasNode !== undefined && isDiscriminatedRef(aliasNode)) {
    const scope = scopeOf();
    const reading = writer.convertField(aliasNode, scope);
    if (reading.type === undefined) {
      problems.push(...scope.problems.map((message) => ({ ...place, message })));
      return undefined;
    }
    return {
      alias: formatType(reading.type),
      ...(reading.discriminator === undefined ? {} : { discriminator: reading.discriminator }),
      ...(reading.discriminatorKeys === undefined
        ? {}
        : { discriminatorKeys: reading.discriminatorKeys }),
    };
  }
  if (aliasNode !== undefined && Node.isUnionTypeNode(aliasNode)) {
    return unionRecordOf(aliasNode.getTypeNodes(), writer, scopeOf(), place, problems);
  }
  const parts =
    aliasNode === undefined
      ? []
      : Node.isIntersectionTypeNode(aliasNode)
        ? aliasNode.getTypeNodes()
        : [aliasNode];
  for (const part of parts) {
    if (Node.isTypeLiteral(part)) {
      members.push(...part.getMembers());
    } else if (Node.isTypeReference(part)) {
      const scope = scopeOf();
      const parent = parentOf(
        part.getTypeName().getText(),
        part.getTypeArguments().length,
        writer,
        scope,
      );
      if (parent === undefined) {
        problems.push(...scope.problems.map((message) => ({ ...place, message })));
      } else {
        parents.push(parent);
      }
    }
  }
  for (const member of members) {
    if (Node.isMethodSignature(member)) {
      warnings.push({
        ...place,
        member: member.getName(),
        message: 'a method is no data; left out',
      });
      continue;
    }
    if (!Node.isPropertySignature(member)) {
      continue;
    }
    const field = shapeFieldOf(member, writer, scopeOf(), place, problems, warnings);
    if (field !== undefined) {
      // A field declared again wins over an earlier one (a merged declaration, a narrower type).
      fields[member.getName()] = field;
    }
  }
  return {
    ...docTagsOf(declaration),
    ...(params.length === 0 ? {} : { params }),
    ...(parents.length === 0 ? {} : { extends: parents }),
    ...(extra === undefined ? {} : { extra }),
    ...(rules.length === 0 ? {} : { rules }),
    fields,
  };
}

/** The field of a property of a shape; a function type is no data and is left out. */
function shapeFieldOf(
  member: PropertySignature,
  writer: TypeWriter,
  scope: Scope,
  place: Omit<FillProblem, 'message'>,
  problems: FillProblem[],
  warnings: FillProblem[],
): TypeField | undefined {
  const memberPlace = { ...place, line: member.getStartLineNumber(), member: member.getName() };
  const typeNode = member.getTypeNode();
  if (typeNode === undefined) {
    problems.push({ ...memberPlace, message: `${member.getName()} has no type` });
    return undefined;
  }
  if (Node.isFunctionTypeNode(typeNode)) {
    warnings.push({ ...memberPlace, message: 'a field of a function type is no data; left out' });
    return undefined;
  }
  const reading = writer.convertField(typeNode, scope);
  if (scope.isIgnored === true) {
    return undefined;
  }
  warnings.push(...(scope.warnings ?? []).map((message) => ({ ...memberPlace, message })));
  const field = fieldOf(reading, member.hasQuestionToken());
  if (field === undefined) {
    problems.push(...scope.problems.map((message) => ({ ...memberPlace, message })));
    return undefined;
  }
  return { ...field, ...docTagsOf(member) };
}

/** The FQN of a parent named by `text`; a generic parent is not recorded yet. */
function parentOf(
  text: string,
  argCount: number,
  writer: TypeWriter,
  scope: Scope,
): string | undefined {
  if (argCount > 0) {
    scope.problems.push(
      `${text}: a parent with type arguments is not recorded yet; repeat its fields or drop the arguments`,
    );
    return undefined;
  }
  return writer.fqnOfName(text, scope);
}

/**
 * The record of a type alias of a union: its type expression. How the members are told apart is
 * the core's (`variantResolver`, from the members' records); `unionProblems` checks it at build.
 */
function unionRecordOf(
  parts: readonly ReturnType<TypeAliasDeclaration['getTypeNodeOrThrow']>[],
  writer: TypeWriter,
  scope: Scope,
  place: Omit<FillProblem, 'message'>,
  problems: FillProblem[],
): TypeRecord | undefined {
  const items = parts.map((part) => writer.convert(part, scope));
  if (!items.every((i): i is TypeNode => i !== undefined)) {
    problems.push(...scope.problems.map((message) => ({ ...place, message })));
    return undefined;
  }
  return { alias: formatType(unionType(...items)) };
}

/**
 * The signatures of the handlers of a class (routes and transport handlers), by
 * `{class FQN}.{method}`: the type of the first parameter as the input, the return type
 * (`Promise<T>` as `T`) as the output.
 */
function handlersOf(
  dir: string,
  file: SourceFile,
  cls: ClassDeclaration,
  own: Manifest,
  writer: TypeWriter,
  problems: FillProblem[],
): Record<string, HandlerRecord> {
  const name = cls.getName();
  const relative = relativeOf(dir, file);
  const fqn = own.entries.find((e) => e.name === name && e.file === relative)?.fqn;
  const out: Record<string, HandlerRecord> = {};
  if (fqn === undefined) {
    // Records are keyed by the class FQN (cli-29): without one, the signatures of its own handlers
    // cannot be recorded, and the core refuses an untyped input or output at the start. An
    // override takes the record of its contract, and @Input / @Output need none.
    const unrecorded = cls.getMethods().filter((m) => isHandler(m) && needsRecord(m));
    if (unrecorded.length > 0) {
      problems.push({
        file: relative,
        line: cls.getStartLineNumber(),
        class: name ?? '(anonymous)',
        member: undefined,
        message: `has handlers (${unrecorded.map((m) => m.getName()).join(', ')}) but no FQN, so their signatures cannot be recorded and the core refuses them at the start; give the class @Fqn(FQN.of('${name ?? 'Name'}'))`,
      });
    }
    return out;
  }
  const params = new Set(cls.getTypeParameters().map((t) => t.getName()));
  for (const method of cls.getMethods()) {
    if (!isHandler(method)) {
      continue;
    }
    const scope: Scope = { file, params, problems: [], warnings: [] };
    const [first] = method.getParameters();
    const inputNode = first?.getTypeNode();
    const outputNode = method.getReturnTypeNode();
    const input = inputNode === undefined ? undefined : writer.convert(inputNode, scope);
    const output = outputNode === undefined ? undefined : writer.convert(outputNode, scope);
    problems.push(
      ...scope.problems.map((message) => ({
        file: relative,
        line: method.getStartLineNumber(),
        class: name ?? '(anonymous)',
        member: method.getName(),
        message,
      })),
    );
    if (input !== undefined || output !== undefined) {
      out[`${fqn}.${method.getName()}`] = {
        ...(input === undefined ? {} : { input: formatType(input) }),
        ...(output === undefined ? {} : { output: formatType(output) }),
      };
    }
  }
  return out;
}

/**
 * Whether a handler needs its signature recorded: it is not an override (whose contract's record
 * serves it) and it has a typed parameter without `@Input` or a typed return without `@Output`.
 */
function needsRecord(method: MethodDeclaration): boolean {
  if (method.hasOverrideKeyword()) {
    return false;
  }
  const has = (decorator: string): boolean =>
    method.getDecorators().some((d) => d.getName() === decorator);
  const [first] = method.getParameters();
  const isInputOpen = first?.getTypeNode() !== undefined && !has('Input') && !has('NoInput');
  const isOutputOpen = method.getReturnTypeNode() !== undefined && !has('Output');
  return isInputOpen || isOutputOpen;
}

/** Whether a method is a route (`@Get`, `@Post`, ...) or a handler of a transport. */
function isHandler(method: MethodDeclaration): boolean {
  return method
    .getDecorators()
    .some((d) => VERBS[d.getName()] !== undefined || HANDLER_KINDS[d.getName()] !== undefined);
}

/** The `@deprecated`, `@example` and `@since` of the JSDoc of a declaration. */
function docTagsOf(node: Node): DocTags {
  if (!Node.isJSDocable(node)) {
    return {};
  }
  const out: { deprecated?: string | true; example?: string; since?: string } = {};
  for (const tag of node.getJsDocs().flatMap((d) => d.getTags())) {
    const text = tag.getCommentText()?.trim();
    switch (tag.getTagName()) {
      case 'deprecated':
        out.deprecated = text === undefined || text === '' ? true : text;
        break;
      case 'example':
        if (text !== undefined && text !== '') {
          out.example = text;
        }
        break;
      case 'since':
        if (text !== undefined && text !== '') {
          out.since = text;
        }
        break;
    }
  }
  return out;
}

let globalNames: ReadonlySet<string> | undefined;

/** The global names of JavaScript, TypeScript and the DOM, in lower case, read once. */
function globalsOf(): ReadonlySet<string> {
  if (globalNames === undefined) {
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'] },
    });
    project.createSourceFile('probe.ts', '');
    const names = new Set<string>();
    const declaration =
      /^(?:declare\s+)?(?:interface|type|var|let|const|function|class|namespace|enum)\s+([A-Za-z_$][\w$]*)/gm;
    for (const file of project.getProgram().compilerObject.getSourceFiles()) {
      if (/\/lib\.[^/]*\.d\.ts$/.test(file.fileName)) {
        for (const m of file.text.matchAll(declaration)) {
          names.add((m[1] ?? '').toLowerCase());
        }
      }
    }
    globalNames = names;
  }
  return globalNames;
}

/** A note for each format type of the project named like a global (`Url`, `Text`), ignoring case. */
function formatNameWarnings(dir: string, project: ReturnType<typeof projectOf>): FillProblem[] {
  const out: FillProblem[] = [];
  for (const file of project.getSourceFiles()) {
    for (const alias of file.getTypeAliases()) {
      const node = alias.getTypeNode();
      const isFormat =
        node !== undefined &&
        Node.isTypeReference(node) &&
        ['Format', 'Constrained'].includes(node.getTypeName().getText());
      if (isFormat && globalsOf().has(alias.getName().toLowerCase())) {
        out.push({
          file: relativeOf(dir, file),
          line: alias.getStartLineNumber(),
          class: alias.getName(),
          member: undefined,
          message: `${alias.getName()} equals a global of JavaScript, TypeScript or the DOM; give it a word that says what it is (WebUrl, PlainText)`,
        });
      }
    }
  }
  return out;
}

/** Whether the package is an application (`x-bare-app`, `x-nest-app`): its file is merged. */
function isApplication(dir: string): boolean {
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
    keywords?: unknown;
  };
  const keywords = Array.isArray(json.keywords) ? (json.keywords as unknown[]) : [];
  return keywords.includes('x-bare-app') || keywords.includes('x-nest-app');
}

/** The FQNs a type expression names (`velo.Order[] | undefined` → `velo.Order`). */
function namesOf(expression: string): string[] {
  const out: string[] = [];
  const walk = (node: TypeNode): void => {
    switch (node.kind) {
      case 'ref':
        if (node.name.includes('.')) {
          out.push(node.name);
        }
        node.args.forEach(walk);
        break;
      case 'array':
        walk(node.item);
        break;
      case 'tuple':
      case 'union':
      case 'intersection':
        node.items.forEach(walk);
        break;
      case 'literal':
        break;
    }
  };
  try {
    walk(parseType(expression));
  } catch {
    // not a type expression the core reads; leyyo gen reports such fields itself
  }
  return out;
}

/** The records of every package the application depends on, by FQN, read from their types.json. */
function packageRecords(dir: string): Map<string, TypeRecord> {
  const records = new Map<string, TypeRecord>();
  const seen = new Set<string>();
  const visit = (from: string): void => {
    const json = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    const deps = new Set([
      ...Object.keys(json['dependencies'] ?? {}),
      ...Object.keys(json['peerDependencies'] ?? {}),
    ]);
    for (const name of deps) {
      const folder = packageFolderOf(from, name);
      if (folder === undefined || seen.has(folder)) {
        continue;
      }
      seen.add(folder);
      for (const sub of ['dist', 'src']) {
        const file = path.join(folder, sub, 'assets', 'leyyo', 'types.json');
        if (fs.existsSync(file)) {
          const content = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<TypesFile>;
          for (const [fqn, record] of Object.entries(content.types ?? {})) {
            records.set(fqn, record);
          }
          break;
        }
      }
      visit(folder);
    }
  };
  visit(dir);
  return records;
}

/**
 * The records of the packages an application reaches from its own records and handlers: every
 * type named in a field, a parent, a union or a signature, and what those name in turn.
 */
function reachedRecords(
  dir: string,
  own: Readonly<Record<string, TypeRecord>>,
  handlers: Readonly<Record<string, HandlerRecord>>,
): Record<string, TypeRecord> {
  const available = packageRecords(dir);
  const out: Record<string, TypeRecord> = {};
  const queue: string[] = [];
  const namesOfRecord = (record: TypeRecord): string[] => [
    ...Object.values(record.fields ?? {}).flatMap((f) => namesOf(f.type)),
    ...(record.extends ?? []),
    ...(record.alias === undefined ? [] : namesOf(record.alias)),
  ];
  for (const record of Object.values(own)) {
    queue.push(...namesOfRecord(record));
  }
  for (const handler of Object.values(handlers)) {
    queue.push(...namesOf(handler.input ?? ''), ...namesOf(handler.output ?? ''));
  }
  while (queue.length > 0) {
    const fqn = queue.pop();
    if (fqn === undefined || fqn in own || fqn in out) {
      continue;
    }
    const record = available.get(fqn);
    if (record !== undefined) {
      out[fqn] = record;
      queue.push(...namesOfRecord(record));
    }
  }
  return out;
}

/** The installed version of each package, by its name; a package without one is left out. */
function versionsOf(dir: string, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of [...new Set(names)].sort()) {
    const installed = installedDir(dir, name);
    if (installed === undefined) {
      continue;
    }
    const json = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')) as {
      version?: unknown;
    };
    if (typeof json.version === 'string') {
      out[name] = json.version;
    }
  }
  return out;
}
