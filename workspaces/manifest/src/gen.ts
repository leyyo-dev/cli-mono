import fs from 'node:fs';
import path from 'node:path';
import { formatType, parseType, unionType, type TypeNode } from '@leyyo/core';
import {
  Node,
  Scope as TsScope,
  type Project,
  type ClassDeclaration,
  type InterfaceDeclaration,
  type MethodDeclaration,
  type PropertySignature,
  SyntaxKind,
  type SourceFile,
  type TypeAliasDeclaration,
  type TypeElementTypes,
  type TypeLiteralNode,
  type TypeNode as TsTypeNode,
} from 'ts-morph';
import { declaredNames } from './declared-names.ts';
import { packageTypes } from './package-types.ts';
import { packageJson } from './package-json.ts';
import { HANDLER_KINDS, readManifest, VERBS } from './extract.ts';
import { packageNamespace } from './package-namespace.ts';
import { projectLayout } from './project-layout.ts';
import {
  decoratorOf,
  relativeOf,
  TypeWriter,
  withUndefined,
  type FillProblem,
  fillSettingsOf,
  isDiscriminatedRef,
  isShapeAlias,
  libGlobals,
  isNamespaceMarker,
  namespaceMarkerOf,
  tagFqnOf,
  unmatchedWarnings,
  type FieldReading,
  type FieldSourceMark,
  type Scope,
} from './fill.ts';
import { installedDir, linkedDir } from './installed.ts';
import { driverDirection } from './driver-direction.ts';
import { generateLazy, type LazyGenResult } from './lazy.ts';
import { generateModels, type ModelsGenResult } from './models.ts';
import { unionProblems, variantRulesOf } from './unions.ts';
import type { Manifest, ManifestUsage } from './manifest.ts';
import { dependencyFile } from './dependency-file.ts';
import { editDistance } from './edit-distance.ts';
import { exportedNode } from './exported-node.ts';
import { fileIndex } from './file-index.ts';
import { manifestRef, type ResolvedRef } from './manifest-ref.ts';
import { packageReading } from './package-reading.ts';

/** The version of the layout of `types.json`; a reader refuses another one. */
export const TYPES_VERSION = 1;

/** Where `leyyo extract` writes the records of a package, relative to the package. */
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
  /** `InHeader<T>` or `InCookie<T>`: where an HTTP input reads the field. */
  readonly source?: FieldSourceMark;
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
  /**
   * The package the records belong to. Its version is left out: it changes on every release and
   * would make `leyyo extract --check` fail after each version bump (nothing reads it).
   */
  readonly package: { readonly name: string };
  /** The package of each FQN scope the records refer to (`leyyo/cli-mono` [17]). */
  readonly packages: Readonly<Record<string, string>>;
  /**
   * The installed version of each of those packages, so the core warns when it finds another
   * major version at runtime (leyyo/common-mono [106]). Only their majors decide whether the file
   * is stale: a minor or patch release of a dependency does not fail `leyyo extract --check`.
   */
  readonly versions: Readonly<Record<string, string>>;
  readonly types: Readonly<Record<string, TypeRecord>>;
  /** The signatures of the handlers, by `{class FQN}.{method}`. */
  readonly handlers: Readonly<Record<string, HandlerRecord>>;
  /**
   * The classes each class takes with `inject()` while it is built (in a field initializer or its
   * constructor), by class FQN, sorted; only classes that take one. The container finds a cycle
   * of them at the start, before it builds anything (common-1714). A class without an FQN (an
   * `@Injectable()` alone, as `leyyo generate service` writes it) is named `#` and its class name
   * (`#OrdersService`), as owner and as target (common-1778); the core matches it to the one
   * `@Injectable` class without an FQN of that name.
   */
  readonly injects?: Readonly<Record<string, readonly string[]>>;
  /**
   * Where each of those `inject()` calls is, by the owner and the target of `injects`:
   * `src/orders.service.ts:7`, relative to the package (with the package name in front for a
   * package's class in an application's file). The core gives it as `where` of the cycle error of
   * the start (common-1778).
   */
  readonly injectSites?: Readonly<Record<string, Readonly<Record<string, string>>>>;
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
  /**
   * Whether the file on disk differs from the generated one (or is missing). The versions of
   * `versions` count by their major only; the file keeps the ones it was generated against.
   */
  readonly isStale: boolean;
  /** Whether the file was written. */
  readonly isWritten: boolean;
  readonly problems: readonly FillProblem[];
  readonly warnings: readonly FillProblem[];
  /**
   * What is open only because of types of other packages (no FQN or no record there); those
   * fields and signatures are left out until the other package records them. In a library it
   * never fails `leyyo extract`: every exported interface gets a record there, also those no input
   * reaches. In an application, which keeps only what its handlers and `@Infer` classes reach, an
   * input would lose the field, so there they are `problems` and this is empty.
   */
  readonly foreign: readonly FillProblem[];
  /**
   * The records of the `@Lazy()` classes (`src/leyyo/gen/lazy.ts`), written with `types.json`;
   * their problems are in `problems` too.
   */
  readonly lazy: LazyGenResult;
  /**
   * The lookup and ref types of the entities, literals and enums (`src/leyyo/gen/models.ts`,
   * leyyo `nam.6.3`), written with `types.json`; their warnings are in `warnings` too.
   */
  readonly models: ModelsGenResult;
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
 * Generates the records of the `@Infer` classes of the package in `dir` (`leyyo extract`): each
 * public instance field with the type expression of its TypeScript type, the names of the package
 * and of its dependencies (`deps`) as their FQNs, a format type as its validator's FQN; an explicit
 * `@Field(...)` wins over the TypeScript type. A class without an FQN, or a field whose type has no
 * type expression, is a problem and is left out; so is a second type under an FQN taken already.
 * With them it writes `src/leyyo/gen/lazy.ts`, the records of the `@Lazy()` classes (`lazy`), and
 * `src/leyyo/gen/models.ts`, the lookup and ref types of the models (`models`).
 */
export function generateTypes(
  dir: string,
  deps: readonly Manifest[],
  options: GenOptions = {},
): GenResult {
  const own = readManifest(dir);
  const project = packageReading.project(dir);
  const writer = new TypeWriter(own, deps, project, dir);
  const problems: FillProblem[] = [];
  const warnings: FillProblem[] = [];
  const foreign: FillProblem[] = [];
  const types: Record<string, TypeRecord> = {};
  const handlers: Record<string, HandlerRecord> = {};
  let injects: Record<string, readonly string[]> = {};
  let injectSites: Record<string, Readonly<Record<string, string>>> = {};
  problems.push(...namespaceFileProblems(dir));
  warnings.push(...namespaceFileWarnings(dir));
  const shapes = shapesOf(dir, project, own, problems);
  /** What took each FQN of `types`: a type's name and its file. */
  const owners = new Map<string, string>();
  const inline = new InlineTypes(dir, writer, { problems, warnings, foreign }, types, owners);
  writer.useShapes(new Map([...shapes].map(([name, s]) => [name, s.fqn])));
  writer.useSettings(fillSettingsOf(dir));
  warnings.push(...formatNameWarnings(dir, project));
  warnings.push(...directionWarnings(dir, project));
  warnings.push(...undecoratedFieldWarnings(dir, project));
  warnings.push(...sameNameWarnings(dir, project));
  problems.push(...decoratorTargetProblems(dir, project, deps));
  const listed = listedShapesOf(dir);
  /** What each shape wrote: its records (inline ones too) and its findings, to drop them. */
  const byShape = new Map<string, ShapeOutput>();
  for (const [, shape] of shapes) {
    const before = {
      keys: new Set(Object.keys(types)),
      problems: problems.length,
      warnings: warnings.length,
      foreign: foreign.length,
    };
    const record = shapeRecordOf(dir, shape, writer, inline, problems, warnings, foreign);
    if (record !== undefined) {
      types[shape.fqn] = record;
    }
    byShape.set(shape.fqn, {
      keys: Object.keys(types).filter((k) => !before.keys.has(k)),
      findings: [
        ...problems.slice(before.problems),
        ...warnings.slice(before.warnings),
        ...foreign.slice(before.foreign),
      ],
    });
    const declaration = shape.interfaces[0] ?? shape.alias;
    owners.set(
      shape.fqn,
      `${shape.name} (${declaration === undefined ? '?' : relativeOf(dir, declaration.getSourceFile())})`,
    );
  }
  /** The classes without an FQN by their name: a `#Name` two of them share names neither. */
  const unnamed = new Map<string, { file: string; line: number }[]>();
  for (const file of project.getSourceFiles()) {
    for (const cls of file.getClasses()) {
      Object.assign(handlers, handlersOf(dir, file, cls, own, deps, writer, problems, foreign));
      const name = cls.getName();
      const relative = relativeOf(dir, file);
      const hasFqn = own.entries.some(
        (e) => e.name === name && e.file === relative && e.fqn !== undefined,
      );
      if (name !== undefined && !hasFqn) {
        unnamed.set(name, [
          ...(unnamed.get(name) ?? []),
          { file: relative, line: cls.getStartLineNumber() },
        ]);
      }
      const injected = injectsOf(dir, file, cls, own, writer);
      if (injected !== undefined) {
        injects[injected.owner] = injected.targets;
        injectSites[injected.owner] = injected.sites;
      }
      if (decoratorOf(file, cls.getDecorators(), 'Infer') === undefined) {
        continue;
      }
      const record = recordOf(dir, file, cls, own, writer, inline, problems, warnings, foreign);
      if (record === undefined) {
        continue;
      }
      // Two types under one FQN would be merged into one record (cli-503): the first one stays.
      const taken = owners.get(record.fqn);
      if (taken !== undefined) {
        problems.push({
          file: relativeOf(dir, file),
          line: cls.getStartLineNumber(),
          class: cls.getName() ?? '(anonymous)',
          member: undefined,
          message: `${record.fqn} is the FQN of ${taken} too; one FQN is one type in a package, also across its entry points: give one of them another FQN, or keep the type in one file the entry points share`,
        });
        continue;
      }
      owners.set(record.fqn, `${cls.getName() ?? '(anonymous)'} (${relativeOf(dir, file)})`);
      types[record.fqn] = record.record;
    }
  }
  if (listed !== undefined) {
    keepListedShapes(listed, shapes, byShape, types, handlers, { problems, warnings, foreign });
  }
  const unambiguous = ambiguousInjects(unnamed, injects, injectSites);
  warnings.push(...unambiguous.warnings);
  injects = unambiguous.injects;
  injectSites = unambiguous.injectSites;
  warnings.push(...unmatchedWarnings(writer));
  // The unions are resolved as the core resolves them at the start, with the rules of the source.
  const names = new Map<string, string>([
    ...own.entries.flatMap((e) => (e.fqn === undefined ? [] : [[e.name, e.fqn] as const])),
    ...[...shapes].map(([name, shape]) => [name, shape.fqn] as const),
  ]);
  const fqnOf = (value: Node): string | undefined => {
    const name = value.getText();
    // The class the file means, not a namesake in another folder.
    const cls = writer.classes.find(value.getSourceFile(), name);
    const isShared = writer.classes.isShared(cls?.getName() ?? name);
    return isShared ? writer.fqnOfClass(cls) : names.get(name);
  };
  const rules = variantRulesOf(dir, project, fqnOf, problems);
  const available = packageFilesOf(dir);
  problems.push(
    ...unionProblems(types, new Map([...available.records, ...Object.entries(types)]), rules),
  );
  problems.push(...aliasParentProblems(dir, shapes, types, available.records));
  problems.push(
    ...misspeltTypeProblems(
      dir,
      project,
      [own, ...deps],
      [...available.records.keys(), ...Object.keys(types)],
    ),
  );
  const isApp = packageTypes.isApplication(packageJson.need(dir));
  if (isApp) {
    // Only what an input or an answer reaches is left here: a field left out would be lost.
    problems.push(...foreign.map((p) => ({ ...p, message: `${p.message}; ${FOREIGN_FIX}` })));
    foreign.length = 0;
    // The runtime reads only the merged file, so the handlers of the packages (a controller of a
    // dependency that the application mounts) are kept with the records they reach (cli-500).
    for (const [key, handler] of available.handlers) {
      if (!(key in handlers)) {
        handlers[key] = handler;
      }
    }
    // The classes of the packages are built by the application's container too.
    for (const [key, classes] of available.injects) {
      if (!(key in injects)) {
        injects[key] = classes;
        const sites = available.injectSites.get(key);
        if (sites !== undefined) {
          injectSites[key] = sites;
        }
      }
    }
    Object.assign(types, reachedRecords(available.records, types, handlers));
  }
  // With a list of shapes, only the scopes the kept records name; the dropped ones named others.
  const named =
    listed === undefined
      ? undefined
      : new Set([
          ...Object.values(types).flatMap((r) => namesOfRecord(r)),
          ...Object.values(handlers).flatMap((h) => [
            ...namesOf(h.input ?? ''),
            ...namesOf(h.output ?? ''),
          ]),
        ]);
  const packages = Object.fromEntries(
    [...writer.packagesUsed()]
      .filter(([scope]) => named === undefined || [...named].some((n) => n.startsWith(`${scope}.`)))
      .sort(([a], [b]) => a.localeCompare(b, 'en')),
  );
  const generated: TypesFile = {
    version: TYPES_VERSION,
    package: { name: own.package.name },
    packages,
    versions: versionsOf(dir, Object.values(packages)),
    ...(isApp ? { merged: true as const } : {}),
    types: Object.fromEntries(Object.entries(types).sort(([a], [b]) => a.localeCompare(b, 'en'))),
    handlers: Object.fromEntries(
      Object.entries(handlers).sort(([a], [b]) => a.localeCompare(b, 'en')),
    ),
    ...(Object.keys(injects).length === 0
      ? {}
      : {
          injects: Object.fromEntries(
            Object.entries(injects).sort(([a], [b]) => a.localeCompare(b, 'en')),
          ),
        }),
    ...(Object.keys(injectSites).length === 0
      ? {}
      : {
          injectSites: Object.fromEntries(
            Object.entries(injectSites)
              .sort(([a], [b]) => a.localeCompare(b, 'en'))
              .map(([owner, sites]) => [
                owner,
                Object.fromEntries(
                  Object.entries(sites).sort(([a], [b]) => a.localeCompare(b, 'en')),
                ),
              ]),
          ),
        }),
  };
  const lazy = generateLazy(dir, own, project, options.isWrite === true);
  problems.push(...lazy.problems);
  const models = generateModels(dir, own, project, { isWrite: options.isWrite === true, isApp });
  warnings.push(...models.warnings);
  const target = path.join(dir, TYPES_FILE);
  const text = typesText(generated);
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
  const isStale = current === undefined || comparableOf(current) !== comparableOf(text);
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
    foreign,
    lazy,
    models,
  };
}

/**
 * The text of a `types.json` as `--check` compares it: without the version of the package (an
 * older file may still have one) and with each version of `versions` cut to its major, so a
 * version bump alone never makes the file stale. A text that is not JSON is compared as it is.
 */
function comparableOf(text: string): string {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    return text;
  }
  if (typeof content !== 'object' || content === null || Array.isArray(content)) {
    return text;
  }
  const record = content as Record<string, unknown>;
  const pkg = record['package'];
  const versions = record['versions'];
  return JSON.stringify({
    ...record,
    ...(typeof pkg === 'object' && pkg !== null ? { package: { ...pkg, version: undefined } } : {}),
    ...(typeof versions === 'object' && versions !== null
      ? {
          versions: Object.fromEntries(
            Object.entries(versions).map(([name, v]) => [
              name,
              typeof v === 'string' ? v.split('.')[0] : v,
            ]),
          ),
        }
      : {}),
  });
}

/** The record of one `@Infer` class, under its FQN from the manifest. */
function recordOf(
  dir: string,
  file: SourceFile,
  cls: ClassDeclaration,
  own: Manifest,
  writer: TypeWriter,
  inline: InlineTypes,
  problems: FillProblem[],
  warnings: FillProblem[],
  foreign: FillProblem[],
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
    // A `declare` field (`declare readonly _revision: number`) only types what something else
    // writes (the repository's system fields); it is no data of the class, never input.
    if (
      p.isStatic() ||
      p.hasDeclareKeyword() ||
      p.getScope() === TsScope.Private ||
      p.getScope() === TsScope.Protected ||
      p.getName().startsWith('#')
    ) {
      continue;
    }
    const scope: Scope = {
      file,
      params: new Set(params),
      problems: [],
      warnings: [],
      foreign: [],
      inline: inline.hook,
    };
    const memberPlace = { ...place, line: p.getStartLineNumber(), member: p.getName() };
    const typeNode = p.getTypeNode();
    const reading =
      typeNode === undefined
        ? { type: writer.infer(p, scope), rules: [], serverSet: false, secret: false }
        : writer.convertField(typeNode, scope, `${fqn}.${p.getName()}`);
    if (typeNode !== undefined) {
      writer.redundancies(p, reading, scope, true);
    }
    warnings.push(...(scope.warnings ?? []).map((message) => ({ ...memberPlace, message })));
    if (scope.isIgnored === true) {
      continue;
    }
    // An explicit `@Field(...)` wins over the TypeScript type, as it does at runtime: the record
    // says what the field takes, also where the type has no type expression (a relation's
    // `BaseRef`, cli-502).
    const explicit = decoratorOf(file, p.getDecorators(), 'Field');
    const given = explicit === undefined ? undefined : writer.fieldArgument(explicit, scope);
    if (given !== undefined) {
      // Only the type: the marks and rules of the TypeScript type (`ServerSet`, `Secret`, a tag)
      // stay, or a client could write a field the server sets.
      fields[p.getName()] = { type: given, ...marksOf(reading), ...docTagsOf(p) };
      continue;
    }
    const field = fieldOf(reading, p.hasQuestionToken());
    if (field === undefined) {
      settle(scope, memberPlace, problems, foreign);
      continue;
    }
    fields[p.getName()] = { ...field, ...docTagsOf(p) };
  }
  const parent = cls.getExtends();
  const parentFqn =
    parent === undefined
      ? undefined
      : writer.fqnOfClass(writer.classes.find(file, parent.getExpression().getText()));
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

/** Moves what a scope found into the problems of the run, the other packages' apart. */
function settle(
  scope: Scope,
  place: Omit<FillProblem, 'message'>,
  problems: FillProblem[],
  foreign: FillProblem[],
): void {
  problems.push(...scope.problems.map((message) => ({ ...place, message })));
  foreign.push(...(scope.foreign ?? []).map((message) => ({ ...place, message })));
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
    ...marksOf(reading),
    ...(reading.discriminator === undefined ? {} : { discriminator: reading.discriminator }),
    ...(reading.discriminatorKeys === undefined
      ? {}
      : { discriminatorKeys: reading.discriminatorKeys }),
  };
}

/** What a TypeScript type says of its field besides the type: its rules and its marks. */
function marksOf(reading: FieldReading): Omit<TypeField, 'type'> {
  return {
    ...(reading.rules.length === 0 ? {} : { rules: reading.rules }),
    ...(reading.serverSet ? { serverSet: true } : {}),
    ...(reading.secret ? { secret: true } : {}),
    ...(reading.source === undefined ? {} : { source: reading.source }),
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
  project: Project,
  own: Manifest,
  problems: FillProblem[],
): Map<string, Shape> {
  const shapes = new Map<string, Shape>();
  const prefix = own.fqnPrefix;
  for (const file of project.getSourceFiles()) {
    // A tag (`interface TaxRule<O> extends RuleTag<'foobar.TaxRule', O> {}`) is a rule, no shape.
    const interfaces = file
      .getInterfaces()
      .filter((i) => exportedNode.is(i) && tagFqnOf(i) === undefined);
    const aliases = file
      .getTypeAliases()
      .filter((a) => exportedNode.is(a) && (isShapeAlias(a) || isUtilityAlias(a)));
    // An interface with `leyyo.Namespace<...>` names its own namespace and needs no prefix.
    const unmarked = [...interfaces.filter((i) => namespaceMarkerOf(i) === undefined), ...aliases];
    if (unmarked.length > 0 && prefix === undefined) {
      problems.push({
        file: relativeOf(dir, file),
        line: 1,
        class: '(shapes)',
        member: undefined,
        message:
          'the package has no FQN prefix for its interfaces; write src/leyyo/namespace.ts, or "leyyo": { "fqn": "..." } in a types-only package.json',
      });
      return shapes;
    }
    for (const declaration of [...interfaces, ...aliases]) {
      const name = declaration.getName();
      const known = shapes.get(name);
      const marker = Node.isInterfaceDeclaration(declaration)
        ? namespaceMarkerOf(declaration)
        : undefined;
      if (marker !== undefined && 'problem' in marker) {
        problems.push({
          file: relativeOf(dir, file),
          line: declaration.getStartLineNumber(),
          class: name,
          member: undefined,
          message: marker.problem,
        });
        continue;
      }
      // Of an interface merged from several declarations, the one with the marker names it.
      const fqn =
        marker !== undefined
          ? `${marker.namespace}.${name}`
          : (known?.fqn ?? `${String(prefix)}.${name}`);
      const knownFile = (known?.interfaces[0] ?? known?.alias)?.getSourceFile();
      // The declarations of one interface in one file merge; a module never merges with another
      // one, so the same name in two files is two types under one FQN (cli-503).
      if (knownFile !== undefined && knownFile !== file) {
        problems.push({
          file: relativeOf(dir, file),
          line: declaration.getStartLineNumber(),
          class: name,
          member: undefined,
          message: `${fqn} is declared in ${relativeOf(dir, knownFile)} too; rename one of them, or export one from the other file`,
        });
        continue;
      }
      shapes.set(
        name,
        Node.isInterfaceDeclaration(declaration)
          ? {
              name,
              fqn,
              interfaces: [...(known?.interfaces ?? []), declaration],
              alias: known?.alias,
            }
          : { name, fqn, interfaces: known?.interfaces ?? [], alias: declaration },
      );
    }
  }
  return shapes;
}

/** The utility types a shape may be an alias of: their expression is its record. */
const UTILITY_ALIASES: ReadonlySet<string> = new Set([
  'Pick',
  'Omit',
  'Partial',
  'Required',
  'Record',
  'Readonly',
]);

/**
 * Whether a type alias is one of a utility type (`Pick<Order, 'id'>`, `Record<string, Price>`),
 * written with the global, not with a namesake the file imports.
 */
function isUtilityAlias(alias: TypeAliasDeclaration): boolean {
  return isUtilityRef(alias.getTypeNode());
}

/** Whether a type is a global utility type with its arguments (`Omit<Order, 'id'>`). */
function isUtilityRef(node: TsTypeNode | undefined): boolean {
  if (node === undefined || !Node.isTypeReference(node) || node.getTypeArguments().length === 0) {
    return false;
  }
  const name = node.getTypeName().getText();
  const file = node.getSourceFile();
  const isImported = file
    .getImportDeclarations()
    .some((d) =>
      d.getNamedImports().some((n) => (n.getAliasNode() ?? n.getNameNode()).getText() === name),
    );
  return UTILITY_ALIASES.has(name) && !isImported;
}

/** Whether a type is an intersection with a utility type (`Omit<Order, 'id'> & { note: string }`). */
function isUtilityIntersection(node: TsTypeNode): boolean {
  return Node.isIntersectionTypeNode(node) && node.getTypeNodes().some((n) => isUtilityRef(n));
}

/**
 * Whether an alias is an intersection with one of its own type parameters
 * (`type Stored<T> = T & StoredFields`).
 */
function isParamIntersection(node: TsTypeNode, params: readonly string[]): boolean {
  return (
    Node.isIntersectionTypeNode(node) &&
    node
      .getTypeNodes()
      .some(
        (part) =>
          Node.isTypeReference(part) &&
          part.getTypeArguments().length === 0 &&
          params.includes(part.getTypeName().getText()),
      )
  );
}

/** The record of a shape: the fields of its members, its parents and its markers. */
function shapeRecordOf(
  dir: string,
  shape: Shape,
  writer: TypeWriter,
  inline: InlineTypes,
  problems: FillProblem[],
  warnings: FillProblem[],
  foreign: FillProblem[],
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
  const scopeOf = (): Scope => ({
    file,
    params: new Set(params),
    problems: [],
    warnings: [],
    foreign: [],
    inline: inline.hook,
  });
  // An interface: its parents (tags as rules and markers, other types as parents) and members.
  for (const iface of shape.interfaces) {
    for (const heritage of iface.getExtends()) {
      // `leyyo.Namespace<...>` names the namespace of the shape (`shapesOf`): no parent, no rule.
      if (isNamespaceMarker(heritage)) {
        continue;
      }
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
          heritage.getExpression().getText(),
          heritage.getTypeArguments(),
          writer,
          scope,
        );
        if (parent === undefined) {
          settle(scope, place, problems, foreign);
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
      settle(scope, place, problems, foreign);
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
  // `type PreviousRun = Pick<RunRecord, 'runId' | 'status'>`, `type Prices = Record<string, Price>`:
  // the expression, which the core maps over the record it names.
  // `type Stored<T> = T & StoredFields`: an intersection with a type parameter of its own has no
  // fixed fields (they come with the argument), so it too is a record of its expression.
  // `type CreateOrder = Omit<Order, 'id'> & { note: string }`: a utility type is no parent; the
  // object type is recorded as `{alias FQN}.own` and the core merges the members.
  if (
    shape.alias !== undefined &&
    aliasNode !== undefined &&
    (isUtilityAlias(shape.alias) ||
      isUtilityIntersection(aliasNode) ||
      isParamIntersection(aliasNode, params))
  ) {
    const scope = scopeOf();
    const at = isUtilityIntersection(aliasNode) ? `${shape.fqn}.own` : undefined;
    const type = writer.convert(aliasNode, scope, at);
    if (type === undefined) {
      settle(scope, place, problems, foreign);
      // What left a field out leaves the whole type out here: never silently.
      problems.push(...(scope.warnings ?? []).map((message) => ({ ...place, message })));
      return undefined;
    }
    return {
      ...docTagsOf(shape.alias),
      ...(params.length === 0 ? {} : { params }),
      alias: formatType(type),
    };
  }
  if (aliasNode !== undefined && Node.isUnionTypeNode(aliasNode)) {
    return unionRecordOf(
      aliasNode.getTypeNodes(),
      shape.fqn,
      writer,
      scopeOf(),
      place,
      problems,
      foreign,
    );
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
      const parent = parentOf(part.getTypeName().getText(), part.getTypeArguments(), writer, scope);
      if (parent === undefined) {
        settle(scope, place, problems, foreign);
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
    const field = shapeFieldOf(
      member,
      `${shape.fqn}.${keyOf(member)}`,
      writer,
      scopeOf(),
      place,
      problems,
      warnings,
      foreign,
    );
    if (field !== undefined) {
      // A field declared again wins over an earlier one (a merged declaration, a narrower type).
      fields[keyOf(member)] = field;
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

/** The name of a member as the data has it: `multi-file` of `'multi-file': string`. */
function keyOf(member: PropertySignature): string {
  const node = member.getNameNode();
  return Node.isStringLiteral(node) ? node.getLiteralText() : member.getName();
}

/**
 * The field of a property of a shape; a field that may hold a function is no data and is left out.
 * `at` is the FQN of the field's path, for its inline object types.
 */
function shapeFieldOf(
  member: PropertySignature,
  at: string,
  writer: TypeWriter,
  scope: Scope,
  place: Omit<FillProblem, 'message'>,
  problems: FillProblem[],
  warnings: FillProblem[],
  foreign: FillProblem[],
): TypeField | undefined {
  const memberPlace = { ...place, line: member.getStartLineNumber(), member: keyOf(member) };
  const typeNode = member.getTypeNode();
  if (typeNode === undefined) {
    problems.push({ ...memberPlace, message: `${member.getName()} has no type` });
    return undefined;
  }
  if (isFunctionLike(typeNode)) {
    warnings.push({ ...memberPlace, message: 'a field of a function type is no data; left out' });
    return undefined;
  }
  const reading = writer.convertField(typeNode, scope, at);
  if (scope.isIgnored === true) {
    return undefined;
  }
  warnings.push(...(scope.warnings ?? []).map((message) => ({ ...memberPlace, message })));
  const field = fieldOf(reading, member.hasQuestionToken());
  if (field === undefined) {
    settle(scope, memberPlace, problems, foreign);
    return undefined;
  }
  return { ...field, ...docTagsOf(member) };
}

/**
 * Whether a field may hold a function: a function or constructor type, also in parentheses or as
 * a member of a union (`string | (() => string)`, an option given as a value or as a callback).
 */
function isFunctionLike(node: TsTypeNode): boolean {
  if (Node.isFunctionTypeNode(node) || Node.isConstructorTypeNode(node)) {
    return true;
  }
  if (Node.isParenthesizedTypeNode(node)) {
    return isFunctionLike(node.getTypeNode());
  }
  if (Node.isTypeReference(node)) {
    // An alias of a function type (`authorize: SchedulerHttpAuthorize`, cli-421).
    const known = isFunctionName(node.getTypeName());
    if (known !== undefined) {
      return known;
    }
    const type = node.getType();
    return type.getCallSignatures().length > 0 && type.getProperties().length === 0;
  }
  return Node.isUnionTypeNode(node) && node.getTypeNodes().some((n) => isFunctionLike(n));
}

/**
 * Whether a name of a type stands for a function, read from its declaration: a class, an enum, a
 * type parameter and an alias of anything but a function or a reference are none. `undefined` for
 * what the type checker has to tell (an interface with a call signature, a global, a union).
 */
function isFunctionName(name: Node, depth = 0): boolean | undefined {
  const declarations = declaredNames.read(name);
  if (declarations?.length === 0) {
    return false;
  }
  const [declaration, ...more] = declarations ?? [];
  if (declaration === undefined || more.length > 0 || depth > 8) {
    return undefined;
  }
  if (Node.isClassDeclaration(declaration) || Node.isEnumDeclaration(declaration)) {
    return false;
  }
  if (Node.isInterfaceDeclaration(declaration)) {
    return declaration.getCallSignatures().length === 0 && declaration.getExtends().length === 0
      ? false
      : undefined;
  }
  let type = Node.isTypeAliasDeclaration(declaration) ? declaration.getTypeNode() : undefined;
  while (Node.isParenthesizedTypeNode(type)) {
    type = type.getTypeNode();
  }
  if (Node.isFunctionTypeNode(type)) {
    return true;
  }
  if (Node.isTypeReference(type)) {
    return isFunctionName(type.getTypeName(), depth + 1);
  }
  const parts = Node.isUnionTypeNode(type) ? type.getTypeNodes() : [type];
  return parts.every(
    (p) => Node.isArrayTypeNode(p) || Node.isLiteralTypeNode(p) || Node.isTupleTypeNode(p),
  )
    ? false
    : undefined;
}

/**
 * The shapes with a parent whose record is a type expression (`type Slim = Omit<Order, 'id'>`): it
 * has no fields to inherit, so the core would take the shape without them.
 */
function aliasParentProblems(
  dir: string,
  shapes: ReadonlyMap<string, Shape>,
  types: Readonly<Record<string, TypeRecord>>,
  foreign: ReadonlyMap<string, TypeRecord>,
): FillProblem[] {
  return [...shapes.values()].flatMap((shape) => {
    const declaration = shape.interfaces[0] ?? shape.alias;
    if (declaration === undefined) {
      return [];
    }
    return (types[shape.fqn]?.extends ?? []).flatMap((entry) => {
      const [parent = entry] = entry.split('<');
      if ((types[parent] ?? foreign.get(parent))?.alias === undefined) {
        return [];
      }
      return [
        {
          file: relativeOf(dir, declaration.getSourceFile()),
          line: declaration.getStartLineNumber(),
          class: shape.name,
          member: undefined,
          message: `${parent} is a type expression, no type with fields of its own, so its fields would be missing from ${shape.name}; write its expression here in a type alias (type ${shape.name} = Omit<Order, 'id'> & { ... })`,
        },
      ];
    });
  });
}

/**
 * The FQN of a parent named by `text`, with its type arguments when it is generic
 * (`com.x.Page<com.x.Order>`, cli-671): the core binds the parent's type parameters to them.
 */
function parentOf(
  text: string,
  args: readonly TsTypeNode[],
  writer: TypeWriter,
  scope: Scope,
): string | undefined {
  const fqn = writer.fqnOfName(text, scope);
  if (fqn === undefined || args.length === 0) {
    return fqn;
  }
  const converted = args.flatMap((a) => {
    const node = writer.convert(a, scope);
    return node === undefined ? [] : [formatType(node)];
  });
  return converted.length === args.length ? `${fqn}<${converted.join(', ')}>` : undefined;
}

/**
 * The record of a type alias of a union: its type expression. How the members are told apart is
 * the core's (`variantResolver`, from the members' records); `unionProblems` checks it at build.
 * Its inline object types are recorded under `{alias FQN}.{value}` (`TypeWriter.convertMembers`).
 */
function unionRecordOf(
  parts: readonly ReturnType<TypeAliasDeclaration['getTypeNodeOrThrow']>[],
  fqn: string,
  writer: TypeWriter,
  scope: Scope,
  place: Omit<FillProblem, 'message'>,
  problems: FillProblem[],
  foreign: FillProblem[],
): TypeRecord | undefined {
  const items = writer.convertMembers(parts, scope, fqn, false);
  if (items === undefined) {
    settle(scope, place, problems, foreign);
    return undefined;
  }
  return { alias: formatType(unionType(...items)) };
}

/** An FQN whose segments a type expression reads as one name. */
const PARSED_FQN = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

/**
 * The records of the inline object types of one run (`pagination: { limit: number; ... }`), each
 * under the FQN of its path (cli-421): the FQN of its owner and the field
 * (`velo.scheduler.RunList.pagination`), deeper ones further (`...pagination.cursor`), the object
 * types of a union with the value that tells them apart (`TypeWriter.convertMembers`). The name
 * comes from the source, the same on every run and never numbered, as the core names the types it
 * makes (`contractNames.derive`); a name another type has is a problem.
 */
class InlineTypes {
  /** The hook of a scope (`Scope.inline`) that records an inline object type here. */
  readonly hook: NonNullable<Scope['inline']> = (node, fqn, params) =>
    this._record(node, fqn, params);
  /** The object type recorded under each FQN. */
  private readonly _nodes = new Map<string, TypeLiteralNode | InterfaceDeclaration>();

  constructor(
    private readonly _dir: string,
    private readonly _writer: TypeWriter,
    private readonly _out: {
      readonly problems: FillProblem[];
      readonly warnings: FillProblem[];
      readonly foreign: FillProblem[];
    },
    private readonly _types: Record<string, TypeRecord>,
    private readonly _owners: Map<string, string>,
  ) {}

  private _record(
    node: TypeLiteralNode | InterfaceDeclaration,
    fqn: string,
    params: ReadonlySet<string>,
  ): boolean {
    const known = this._nodes.get(fqn);
    if (known === node) {
      return true;
    }
    const { problems, warnings, foreign } = this._out;
    const file = node.getSourceFile();
    const place = {
      file: relativeOf(this._dir, file),
      line: node.getStartLineNumber(),
      class: fqn,
      member: undefined,
    };
    if (!PARSED_FQN.test(fqn)) {
      problems.push({
        ...place,
        message: `${fqn}: the path of the inline object type is no FQN (a field name that is no identifier); export an interface for it`,
      });
      return false;
    }
    const taken = this._owners.get(fqn);
    if (taken !== undefined) {
      problems.push({
        ...place,
        message: `${fqn} is the FQN of ${taken} too; export an interface for the inline object type`,
      });
      return false;
    }
    const used = node
      .getDescendantsOfKind(SyntaxKind.TypeReference)
      .map((r) => r.getTypeName().getText())
      .filter((name) => params.has(name));
    if (used.length > 0) {
      problems.push({
        ...place,
        message: `${fqn}: the inline object type uses the type parameters of its owner (${[...new Set(used)].join(', ')}), so it has no record of its own; export an interface with the parameters`,
      });
      return false;
    }
    this._nodes.set(fqn, node);
    this._owners.set(fqn, `the inline object type at ${place.file}:${String(place.line)}`);
    const fields: Record<string, TypeField> = {};
    for (const member of node.getMembers()) {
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
      const scope: Scope = {
        file,
        params: new Set(),
        problems: [],
        warnings: [],
        foreign: [],
        inline: this.hook,
      };
      const field = shapeFieldOf(
        member,
        `${fqn}.${keyOf(member)}`,
        this._writer,
        scope,
        place,
        problems,
        warnings,
        foreign,
      );
      if (field !== undefined) {
        fields[keyOf(member)] = field;
      }
    }
    this._types[fqn] = { fields };
    return true;
  }
}

/**
 * The decorators that make a method a handler, besides the routes and the transport handlers of
 * `VERBS` and `HANDLER_KINDS`: the decorators of the package and of its dependencies defined by
 * `defineEndpoint`, by their exported name and by the variable of their definition.
 */
function endpointNamesOf(
  own: Manifest,
  deps: readonly Manifest[],
): ReadonlyMap<string, readonly string[]> {
  const names = new Map<string, readonly string[]>();
  for (const e of [own, ...deps].flatMap((m) => m.entries)) {
    if (e.endpoint === true) {
      // A composite decorator (`ChunkedUpload`) is read with the decorators it applies.
      const applies = e.applies ?? [];
      names.set(e.name, applies);
      if (e.defVar !== undefined) {
        names.set(e.defVar, applies);
      }
    }
  }
  return names;
}

/**
 * The decorators whose handler answers its result as it is (`answersResult`: `@Download` of
 * `@leyyo/server`), by their exported name and by the variable of their definition: such a handler
 * has a raw output, as one with `@RawOutput`, and the core asks no type of it.
 */
function resultNamesOf(own: Manifest, deps: readonly Manifest[]): ReadonlySet<string> {
  return new Set(
    [own, ...deps]
      .flatMap((m) => m.entries)
      .filter((e) => e.answersResult === true)
      .flatMap((e) => [e.name, ...(e.defVar === undefined ? [] : [e.defVar])]),
  );
}

/** `endpointNamesOf` and `resultNamesOf`, which are the same for every class of a run. */
interface DecoratorNames {
  readonly deps: readonly Manifest[];
  readonly endpoints: ReadonlyMap<string, readonly string[]>;
  readonly results: ReadonlySet<string>;
}

const DECORATOR_NAMES = new WeakMap<Manifest, DecoratorNames>();

function decoratorNamesOf(own: Manifest, deps: readonly Manifest[]): DecoratorNames {
  const known = DECORATOR_NAMES.get(own);
  if (known?.deps === deps) {
    return known;
  }
  const names = {
    deps,
    endpoints: endpointNamesOf(own, deps),
    results: resultNamesOf(own, deps),
  };
  DECORATOR_NAMES.set(own, names);
  return names;
}

/** What the decorators of a handler say of its input and its output. */
interface HandlerDecorators {
  /** Whether it is a handler: a route, a transport handler or an endpoint of `defineEndpoint`. */
  readonly isHandler: boolean;
  /** The decorators written on the method itself. */
  readonly own: ReadonlySet<string>;
  /** The decorators of the method it overrides, up its parents, when it overrides one. */
  readonly inherited: ReadonlySet<string>;
}

/** A class of a dependency: the manifest of its package and its reference there. */
interface DependencyClass {
  readonly manifest: Manifest;
  readonly ref: string;
}

/** Whether a decorator was used on the class `ref` of a manifest. */
function isUsageOf(manifest: Manifest, usage: ManifestUsage, ref: string): boolean {
  return manifestRef.ofObject(manifest, { name: usage.class, file: usage.file }) === ref;
}

/**
 * The class of a dependency that `cls` extends, by the import of the name after `extends`: the
 * manifest of the package it comes from and the class the package exports by that name (never the
 * alias). A name that reaches the file another way (a re-export of the package itself) is looked
 * up in the dependencies by the name alone, unless two classes of one have it.
 */
function dependencyClassOf(
  cls: ClassDeclaration,
  deps: readonly Manifest[],
): DependencyClass | undefined {
  const expression = cls.getExtends()?.getExpression();
  if (expression === undefined || !Node.isIdentifier(expression)) {
    return undefined;
  }
  const local = expression.getText();
  for (const declaration of cls.getSourceFile().getImportDeclarations()) {
    const from = declaration.getModuleSpecifierValue();
    const named = declaration
      .getNamedImports()
      .find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === local);
    if (named !== undefined && !manifestRef.isOwnModule(from)) {
      const manifest = deps.find((m) => m.package.name === manifestRef.packageOf(from));
      return manifest === undefined
        ? undefined
        : foundIn(
            manifestRef.resolve(manifestRef.ofPackage(from, named.getName()), manifest, deps),
          );
    }
  }
  const manifest = deps.find((m) => (m.usages ?? []).some((u) => isUsageOf(m, u, local)));
  return manifest === undefined ? undefined : { manifest, ref: local };
}

/** A resolved reference as a class whose usages can be read; none when it is unclear. */
function foundIn(resolved: ResolvedRef | undefined): DependencyClass | undefined {
  return resolved?.manifest === undefined || resolved.isUnclear === true
    ? undefined
    : { manifest: resolved.manifest, ref: resolved.ref ?? resolved.name };
}

/**
 * The decorators of a method and, when it overrides one, of the method of its parents: an
 * undecorated override (`override run(ctx)` of a job) is a handler when what it overrides is one
 * and takes its `@Input` / `@Output`. A parent of the package is read from its source, one of a
 * dependency from the decorators its manifest records.
 */
function handlerDecoratorsOf(
  cls: ClassDeclaration,
  method: MethodDeclaration,
  deps: readonly Manifest[],
  endpoints: ReadonlyMap<string, readonly string[]>,
  results: ReadonlySet<string>,
): HandlerDecorators {
  const nameOf = (d: { getExpression(): Node; getCallExpression(): Node | undefined }): string => {
    const call = d.getCallExpression();
    const expression =
      call !== undefined && Node.isCallExpression(call) ? call.getExpression() : d.getExpression();
    return expression.getText().split('.')[0] ?? '';
  };
  const own = new Set(method.getDecorators().map((d) => nameOf(d)));
  for (const name of [...own]) {
    for (const applied of endpoints.get(name) ?? []) {
      own.add(applied);
    }
  }
  const inherited = new Set<string>();
  if (method.hasOverrideKeyword()) {
    const name = method.getName();
    // The class whose `extends` is read next: in the sources, then in a dependency's manifest.
    let at: ClassDeclaration | undefined = cls;
    let outside: DependencyClass | undefined;
    for (let depth = 0; depth < 8; depth++) {
      if (at !== undefined) {
        // One of a package has no decorators in its declaration file: its manifest records them.
        const base: ClassDeclaration | undefined = declaredNames.baseOf(at);
        if (base !== undefined && !base.getSourceFile().isDeclarationFile()) {
          for (const d of base.getMethod(name)?.getDecorators() ?? []) {
            inherited.add(nameOf(d));
          }
          at = base;
          continue;
        }
        outside = dependencyClassOf(at, deps);
        at = undefined;
      }
      if (outside === undefined) {
        break;
      }
      const { manifest, ref }: DependencyClass = outside;
      const usages = (manifest.usages ?? []).filter((u) => isUsageOf(manifest, u, ref));
      for (const u of usages) {
        if (u.member === name && u.target === 'method') {
          inherited.add(u.decorator);
        }
      }
      // Its parent is a reference of that manifest (`manifestRef`): a class of the same package,
      // or of another dependency.
      outside = foundIn(manifestRef.resolve(usages[0]?.parent, manifest, deps));
    }
  }
  const isHandler = [...own, ...inherited].some(
    (d) => VERBS[d] !== undefined || HANDLER_KINDS[d] !== undefined || endpoints.has(d),
  );
  for (const names of [own, inherited]) {
    if ([...names].some((d) => results.has(d))) {
      names.add('RawOutput');
    }
  }
  return { isHandler, own, inherited };
}

/** How the input or the output of a handler is recorded. */
type Recording = 'strict' | 'quiet' | 'none';

/**
 * How the input (`Input`, `NoInput`, `RawInput`) or the output (`Output`, `RawOutput`) of a
 * handler is recorded: never when it is raw (a record would make it raw and typed) or its parent
 * declares it; quietly (recorded when it converts, no problem when it does not) when the method
 * declares it itself or is an override, whose contract's record serves it; else strictly.
 */
function recordingOf(
  decorators: HandlerDecorators,
  isOverride: boolean,
  raw: string,
  declared: readonly string[],
): Recording {
  const all = [...decorators.own, ...decorators.inherited];
  if (all.includes(raw) || declared.some((d) => decorators.inherited.has(d))) {
    return 'none';
  }
  return isOverride || declared.some((d) => decorators.own.has(d)) ? 'quiet' : 'strict';
}

/**
 * The type a handler returns, as the core reads it: `Promise<T>` as `T`, and the item `T` of a
 * stream (`AsyncIterable<T>`, `AsyncIterableIterator<T>`, `AsyncGenerator<T>`), whose items go
 * through the pipeline one by one.
 */
function outputNodeOf(method: MethodDeclaration): TsTypeNode | undefined {
  let node = method.getReturnTypeNode();
  for (let depth = 0; depth < 4 && node !== undefined && Node.isTypeReference(node); depth++) {
    const name = node.getTypeName().getText();
    const [first] = node.getTypeArguments();
    if (first === undefined || !STREAMS.has(name)) {
      break;
    }
    node = first;
  }
  return node;
}

/**
 * The type a handler takes, as the core reads it: the first parameter, and the item `T` of a
 * stream (`AsyncIterable<T>`, `AsyncIterableIterator<T>`, `AsyncGenerator<T>`), the requests of a
 * client or bidi stream, which go through the pipeline one by one (`streamInput` of the core).
 */
function inputNodeOf(method: MethodDeclaration): TsTypeNode | undefined {
  const node = method.getParameters()[0]?.getTypeNode();
  if (node === undefined || !Node.isTypeReference(node)) {
    return node;
  }
  const [first] = node.getTypeArguments();
  return first !== undefined && INPUT_STREAMS.has(node.getTypeName().getText()) ? first : node;
}

/** The wrappers of a parameter whose first type argument is one item a handler takes. */
const INPUT_STREAMS: ReadonlySet<string> = new Set([
  'AsyncIterable',
  'AsyncIterableIterator',
  'AsyncGenerator',
]);

/** The wrappers of a return whose first type argument is what a handler gives. */
const STREAMS: ReadonlySet<string> = new Set([
  'Promise',
  'AsyncIterable',
  'AsyncIterableIterator',
  'AsyncGenerator',
]);

/**
 * The signatures of the handlers of a class (routes, transport handlers, endpoints of
 * `defineEndpoint` and the overrides of any of them), by `{class FQN}.{method}`: the type of the
 * first parameter (a stream of `T` as `T`) as the input, the return type (`Promise<T>` and a
 * stream of `T` as `T`) as the output.
 */
function handlersOf(
  dir: string,
  file: SourceFile,
  cls: ClassDeclaration,
  own: Manifest,
  deps: readonly Manifest[],
  writer: TypeWriter,
  problems: FillProblem[],
  foreign: FillProblem[],
): Record<string, HandlerRecord> {
  const name = cls.getName();
  const relative = relativeOf(dir, file);
  const fqn = own.entries.find((e) => e.name === name && e.file === relative)?.fqn;
  const out: Record<string, HandlerRecord> = {};
  const { endpoints, results } = decoratorNamesOf(own, deps);
  const handlers = cls
    .getMethods()
    .map((method) => ({
      method,
      decorators: handlerDecoratorsOf(cls, method, deps, endpoints, results),
    }))
    .filter((h) => h.decorators.isHandler);
  if (fqn === undefined) {
    // Records are keyed by the class FQN (cli-29): without one, the signatures of its own handlers
    // cannot be recorded, and the core refuses an untyped input or output at the start. An
    // override takes the record of its contract, and @Input / @Output need none.
    const unrecorded = handlers.filter((h) => needsRecord(h.method, h.decorators));
    if (unrecorded.length > 0) {
      problems.push({
        file: relative,
        line: cls.getStartLineNumber(),
        class: name ?? '(anonymous)',
        member: undefined,
        message: `has handlers (${unrecorded.map((h) => h.method.getName()).join(', ')}) but no FQN, so their signatures cannot be recorded and the core refuses them at the start; give the class @Fqn(FQN.of('${name ?? 'Name'}'))`,
      });
    }
    return out;
  }
  const params = new Set(cls.getTypeParameters().map((t) => t.getName()));
  for (const { method, decorators } of handlers) {
    const isOverride = method.hasOverrideKeyword();
    const place = {
      file: relative,
      line: method.getStartLineNumber(),
      class: name ?? '(anonymous)',
      member: method.getName(),
    };
    const convert = (node: TsTypeNode | undefined, recording: Recording): TypeNode | undefined => {
      if (node === undefined || recording === 'none') {
        return undefined;
      }
      const scope: Scope = { file, params, problems: [], warnings: [], foreign: [] };
      const type = writer.convert(node, scope);
      if (recording === 'strict') {
        settle(scope, place, problems, foreign);
      }
      return type;
    };
    const input = convert(
      inputNodeOf(method),
      recordingOf(decorators, isOverride, 'RawInput', ['Input', 'NoInput']),
    );
    const output = convert(
      outputNodeOf(method),
      recordingOf(decorators, isOverride, 'RawOutput', ['Output']),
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
 * Drops the `inject()` records of a name that several classes without an FQN share in the package
 * (`OrdersService` in two folders): `#OrdersService` would name the one the last file wrote, and
 * the start would apply it to whichever class of that name is loaded, finding a cycle the loaded
 * classes do not have (vs-nestjs, 2026-12-11). A warning per name asks for an `@Fqn`; without the
 * records a real cycle among them is found by the first call that creates them.
 */
function ambiguousInjects(
  unnamed: ReadonlyMap<string, readonly { file: string; line: number }[]>,
  injects: Readonly<Record<string, readonly string[]>>,
  injectSites: Readonly<Record<string, Readonly<Record<string, string>>>>,
): {
  warnings: FillProblem[];
  injects: Record<string, readonly string[]>;
  injectSites: Record<string, Readonly<Record<string, string>>>;
} {
  const shared = new Map([...unnamed].filter(([, places]) => places.length > 1));
  const ids = new Set([...shared.keys()].map((name) => `#${name}`));
  const recorded = new Set<string>();
  const keptInjects: Record<string, readonly string[]> = {};
  const keptSites: Record<string, Readonly<Record<string, string>>> = {};
  for (const [owner, targets] of Object.entries(injects)) {
    if (ids.has(owner)) {
      recorded.add(owner);
      continue;
    }
    const left = targets.filter((t) => {
      if (ids.has(t)) {
        recorded.add(t);
        return false;
      }
      return true;
    });
    if (left.length === 0) {
      continue;
    }
    keptInjects[owner] = left;
    const sites = injectSites[owner];
    if (sites !== undefined) {
      keptSites[owner] = Object.fromEntries(Object.entries(sites).filter(([t]) => !ids.has(t)));
    }
  }
  const warnings: FillProblem[] = [];
  for (const [name, places] of shared) {
    if (!recorded.has(`#${name}`)) {
      continue;
    }
    const [first] = places;
    warnings.push({
      file: first?.file ?? '',
      line: first?.line ?? 0,
      class: name,
      member: undefined,
      message: `${String(places.length)} classes without an FQN are named ${name} (${places.map((p) => `${p.file}:${String(p.line)}`).join(', ')}); their inject() reads are not recorded, so the start cannot check them for a cycle: give each an @Fqn`,
    });
  }
  return { warnings, injects: keptInjects, injectSites: keptSites };
}

/** What one class takes with `inject()` while it is built (`injectsOf`). */
interface InjectedBy {
  /** The FQN of the class, or `#` and its name without one. */
  readonly owner: string;
  /** The targets, sorted: FQNs, or `#` and the class name for a class without one. */
  readonly targets: readonly string[];
  /** The place of the first `inject()` of each target: `src/orders.service.ts:7`. */
  readonly sites: Readonly<Record<string, string>>;
}

/**
 * The classes a class takes with `inject()` while it is built: the calls in its field initializers
 * and its constructor, not those inside a function there (they run later, if ever). The argument
 * is a class or `lazyRef(() => Class)`, resolved to its FQN by the file's imports; a class without
 * an FQN (an `@Injectable()` alone) is named `#` and its class name, as the owner is (common-1778).
 * A token (`inject(MAILER)` of `const MAILER = token<Mailer>('velo.sales.Mailer')`) is named by its
 * FQN, so the start follows the factory that provides it (common-1776). `undefined` for a class that
 * takes none.
 */
function injectsOf(
  dir: string,
  file: SourceFile,
  cls: ClassDeclaration,
  own: Manifest,
  writer: TypeWriter,
): InjectedBy | undefined {
  const name = cls.getName();
  const relative = relativeOf(dir, file);
  const fqn = own.entries.find((e) => e.name === name && e.file === relative)?.fqn;
  const owner = fqn ?? (name === undefined ? undefined : `#${name}`);
  if (owner === undefined) {
    return undefined;
  }
  const roots: Node[] = [
    ...cls.getProperties().flatMap((p) => {
      const initializer = p.getInitializer();
      return p.isStatic() || initializer === undefined ? [] : [initializer];
    }),
    ...cls.getConstructors().flatMap((c) => {
      const body = c.getBody();
      return body === undefined ? [] : [body];
    }),
  ];
  const sites = new Map<string, string>();
  const scope: Scope = { file, params: new Set(), problems: [] };
  for (const root of roots) {
    const visit = (node: Node): void => {
      if (Node.isCallExpression(node) && node.getExpression().getText() === 'inject') {
        const target = injectedIdentifier(node.getArguments()[0]);
        const targetFqn =
          target === undefined ? undefined : writer.fqnOfName(target.getText(), scope);
        const className = target === undefined ? undefined : classNameOf(target);
        const id =
          targetFqn ??
          (className === undefined ? undefined : `#${className}`) ??
          (target === undefined ? undefined : tokenFqnOf(target));
        if (id !== undefined && !sites.has(id)) {
          sites.set(id, `${relative}:${String(node.getStartLineNumber())}`);
        }
      }
      if (Node.isFunctionLikeDeclaration(node) || Node.isClassLikeDeclarationBase(node)) {
        return;
      }
      node.forEachChild(visit);
    };
    visit(root);
  }
  if (sites.size === 0) {
    return undefined;
  }
  const targets = [...sites.keys()].sort((a, b) => a.localeCompare(b, 'en'));
  return { owner, targets, sites: Object.fromEntries(sites) };
}

/** The identifier of the class an `inject()` argument names: `Class` or `lazyRef(() => Class)`. */
function injectedIdentifier(argument: Node | undefined): Node | undefined {
  if (argument === undefined) {
    return undefined;
  }
  if (Node.isIdentifier(argument)) {
    return argument;
  }
  if (Node.isCallExpression(argument) && argument.getExpression().getText() === 'lazyRef') {
    const arrow = argument.getArguments()[0];
    if (Node.isArrowFunction(arrow)) {
      const body = arrow.getBody();
      return Node.isIdentifier(body) ? body : undefined;
    }
  }
  return undefined;
}

/**
 * The FQN of the token an identifier stands for, through an import: the text given to `token(...)`
 * or `new Token(...)` where it is declared; `undefined` for anything else.
 */
function tokenFqnOf(identifier: Node): string | undefined {
  for (const declaration of declaredNames.of(identifier)) {
    const initializer = Node.isVariableDeclaration(declaration)
      ? declaration.getInitializer()
      : undefined;
    const isToken =
      (Node.isCallExpression(initializer) && initializer.getExpression().getText() === 'token') ||
      (Node.isNewExpression(initializer) && initializer.getExpression().getText() === 'Token');
    const [fqn] = isToken ? initializer.getArguments() : [];
    if (Node.isStringLiteral(fqn) || Node.isNoSubstitutionTemplateLiteral(fqn)) {
      return fqn.getLiteralValue();
    }
  }
  return undefined;
}

/**
 * The name of the class an identifier stands for, through an import (`import { Orders as O }`
 * names `Orders`); `undefined` for anything else (a token, a variable).
 */
function classNameOf(identifier: Node): string | undefined {
  for (const declaration of declaredNames.of(identifier)) {
    if (Node.isClassDeclaration(declaration)) {
      return declaration.getName();
    }
  }
  return undefined;
}

/**
 * Several `namespace.ts` files below `src` and none at the place of the layout (`projectLayout`):
 * the package has one namespace, so none of them is taken and no `@Fqn(FQN)` gets an FQN
 * (common-1778).
 */
function namespaceFileProblems(dir: string): FillProblem[] {
  const files = packageNamespace.filesOf(dir);
  if (packageNamespace.fileOf(dir) !== undefined || files.length < 2) {
    return [];
  }
  return [
    {
      file: files[0] ?? 'src',
      line: 1,
      class: '(namespace)',
      member: undefined,
      message: `the package defines its namespace in several files (${files.join(', ')}), so none is taken; keep one, in ${projectLayout.paths.namespace}`,
    },
  ];
}

/**
 * The namespace read from a `namespace.ts` below `src` (`src/shop/namespace.ts`): taken, with a
 * warning, as `leyyo generate` imports `FQN` from the place of the layout (common-1778).
 */
function namespaceFileWarnings(dir: string): FillProblem[] {
  const file = packageNamespace.fileOf(dir);
  const own = projectLayout.paths.namespace;
  if (file === undefined || file === own) {
    return [];
  }
  return [
    {
      file,
      line: 1,
      class: '(namespace)',
      member: undefined,
      message: `the namespace is read from ${file}; move it to ${own}, where leyyo generate imports FQN from`,
    },
  ];
}

/**
 * Whether a handler needs its signature recorded: it is not an override (whose contract's record
 * serves it) and it has a typed parameter without `@Input` (`@NoInput`, `@RawInput`) or a typed
 * return without `@Output` (`@RawOutput`).
 */
function needsRecord(method: MethodDeclaration, decorators: HandlerDecorators): boolean {
  if (method.hasOverrideKeyword()) {
    return false;
  }
  const has = (decorator: string): boolean => decorators.own.has(decorator);
  const [first] = method.getParameters();
  const isInputOpen =
    first?.getTypeNode() !== undefined && !has('Input') && !has('NoInput') && !has('RawInput');
  const isOutputOpen =
    method.getReturnTypeNode() !== undefined && !has('Output') && !has('RawOutput');
  return isInputOpen || isOutputOpen;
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

/** A note for each format type of the project named like a global (`Url`, `Text`), ignoring case. */
function formatNameWarnings(dir: string, project: Project): FillProblem[] {
  const out: FillProblem[] = [];
  for (const file of project.getSourceFiles()) {
    for (const alias of file.getTypeAliases()) {
      const node = alias.getTypeNode();
      const isFormat =
        node !== undefined &&
        Node.isTypeReference(node) &&
        ['Format', 'Constrained'].includes(node.getTypeName().getText());
      if (isFormat && libGlobals.lowerCased().has(alias.getName().toLowerCase())) {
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

/**
 * A note for each `static direction` of the project that is not written as `'inbound'`,
 * `'outbound'` or `'mixed'`: the manifest reads only those, so the class gets no direction
 * (broker-308).
 */
function directionWarnings(dir: string, project: Project): FillProblem[] {
  return project.getSourceFiles().flatMap((file) =>
    driverDirection.notes(file).map((n) => ({
      file: relativeOf(dir, file),
      line: n.line,
      class: n.class,
      member: 'direction',
      message: `static direction of ${n.class} is not written as 'inbound', 'outbound' or 'mixed' (${n.text}); the manifest leaves its direction out`,
    })),
  );
}

/**
 * A note for each class with `@Field` fields and no class decorator (so no FQN) whose name another
 * such class of the package has: a contract names a class without an FQN by its class name, so a
 * document that reaches both is refused at run time (`leyyo.core.contract.name-clash`), and that
 * error names the routes but no file (nvl-1025). Each note names the other files.
 */
function sameNameWarnings(dir: string, project: Project): FillProblem[] {
  const byName = new Map<string, { file: string; line: number }[]>();
  for (const file of project.getSourceFiles()) {
    for (const cls of fileIndex.nodes(file, SyntaxKind.ClassDeclaration)) {
      const name = cls.getName();
      const hasField = cls
        .getProperties()
        .some((p) => p.getDecorators().some((d) => d.getName() === 'Field'));
      if (name === undefined || !hasField || cls.getDecorators().length > 0) {
        continue;
      }
      const list = byName.get(name) ?? [];
      list.push({ file: relativeOf(dir, file), line: cls.getStartLineNumber() });
      byName.set(name, list);
    }
  }
  return [...byName].flatMap(([name, places]) =>
    places.length < 2
      ? []
      : places.map((place) => ({
          file: place.file,
          line: place.line,
          class: name,
          member: undefined,
          message: `${name} has no FQN, and neither has the ${name} of ${places
            .filter((o) => o !== place)
            .map((o) => o.file)
            .join(
              ', ',
            )}: a document that reaches both is refused (leyyo.core.contract.name-clash); give each @Fqn(FQN), or rename one`,
        })),
  );
}

/**
 * A note for each public property without a decorator in a class whose other fields carry
 * `@Field`: the core sees only decorated fields, so an input drops it and an answer that requires
 * it fails, after a write may have stored the rest (nvl-1029). A private one (`private`,
 * `protected`, `#x`, `_x`), a static one and a `declare` are left alone.
 */
function undecoratedFieldWarnings(dir: string, project: Project): FillProblem[] {
  return project.getSourceFiles().flatMap((file) =>
    fileIndex.nodes(file, SyntaxKind.ClassDeclaration).flatMap((cls) => {
      const properties = cls.getProperties();
      if (!properties.some((p) => p.getDecorators().some((d) => d.getName() === 'Field'))) {
        return [];
      }
      const name = cls.getName() ?? 'the class';
      return properties
        .filter(
          (p) =>
            p.getDecorators().length === 0 &&
            !p.isStatic() &&
            !p.hasDeclareKeyword() &&
            p.getScope() === TsScope.Public &&
            !Node.isPrivateIdentifier(p.getNameNode()) &&
            !p.getName().startsWith('_'),
        )
        .map((p) => ({
          file: relativeOf(dir, file),
          line: p.getNameNode().getStartLineNumber(),
          class: name,
          member: p.getName(),
          message: `${name}.${p.getName()} has no field decorator, where the other fields of ${name} have @Field: an input drops it and an answer that needs it fails; add @Field(...), or make it private`,
        }));
    }),
  );
}

/** The target group of each decorator target of a manifest: what TypeScript can tell apart. */
const TARGET_GROUPS: Readonly<Record<string, string>> = {
  class: 'class',
  method: 'method',
  field: 'field',
  accessor: 'field',
  getter: 'getter',
  setter: 'getter',
};

/**
 * A problem for each decorator of a package with a manifest put on a target it does not take
 * (`@Get` above a class): a standard decorator has one signature for every target, so `tsc`
 * passes it and only the import refused it (nvl-1062). Read by groups (class, method, field or
 * accessor, getter or setter), only for a name imported from such a package, and skipped for a
 * name two packages define with other targets.
 */
function decoratorTargetProblems(
  dir: string,
  project: Project,
  deps: readonly Manifest[],
): FillProblem[] {
  const byPackage = new Map<string, Map<string, readonly string[]>>();
  const byName = new Map<string, Set<string>>();
  for (const manifest of deps) {
    const decorators = new Map<string, readonly string[]>();
    for (const e of manifest.entries) {
      if (e.kind === 'decorator' && e.targets !== undefined && e.targets.length > 0) {
        decorators.set(e.name, e.targets);
        const groups = [...new Set(e.targets.map((t) => TARGET_GROUPS[t] ?? t))].sort().join(',');
        byName.set(e.name, (byName.get(e.name) ?? new Set()).add(groups));
      }
    }
    byPackage.set(manifest.package.name, decorators);
  }
  const out: FillProblem[] = [];
  for (const file of project.getSourceFiles()) {
    const imported = new Map<string, string>();
    for (const declaration of file.getImportDeclarations()) {
      const from = declaration.getModuleSpecifierValue();
      if (!byPackage.has(from)) {
        continue;
      }
      for (const named of declaration.getNamedImports()) {
        imported.set(
          named.getAliasNode()?.getText() ?? named.getName(),
          `${from}#${named.getName()}`,
        );
      }
    }
    if (imported.size === 0) {
      continue;
    }
    for (const decorator of fileIndex.nodes(file, SyntaxKind.Decorator)) {
      const ref = imported.get(decorator.getName());
      if (ref === undefined) {
        continue;
      }
      const [from = '', name = ''] = ref.split('#');
      const targets = byPackage.get(from)?.get(name);
      const target = targetOf(decorator.getParent());
      if (targets === undefined || target === undefined || (byName.get(name)?.size ?? 0) > 1) {
        continue;
      }
      if (targets.some((t) => (TARGET_GROUPS[t] ?? t) === TARGET_GROUPS[target])) {
        continue;
      }
      const owner = decorator.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
      const cls = owner?.getName() ?? 'the class';
      out.push({
        file: relativeOf(dir, file),
        line: decorator.getStartLineNumber(),
        class: cls,
        member: target === 'class' ? undefined : memberName(decorator.getParent()),
        message: `@${name} cannot be used on a ${target} (${cls}); allowed: ${targets.join(', ')}`,
      });
    }
  }
  return out;
}

/**
 * A problem for each name in a `@Field('...')` that lies in the namespace of a package with a
 * manifest, is defined by none (no entry, no record) and is within two edits of a name that is
 * (`leyyo.core.Intger` → `leyyo.core.Integer`): nothing of the build read the string, so only the
 * start refused it (nvl-1062). A name with no near one is left to the start, which knows the
 * types registered in code too.
 */
function misspeltTypeProblems(
  dir: string,
  project: Project,
  manifests: readonly Manifest[],
  recordNames: readonly string[],
): FillProblem[] {
  const known = new Set<string>(recordNames);
  const prefixes = new Set<string>();
  for (const manifest of manifests) {
    if (manifest.namespace !== undefined) {
      prefixes.add(manifest.namespace.prefix);
    }
    for (const e of manifest.entries) {
      if (e.fqn !== undefined) {
        known.add(e.fqn);
      }
    }
  }
  const near = (name: string): string | undefined => {
    const prefix = name.slice(0, name.lastIndexOf('.'));
    let best: { name: string; distance: number } | undefined;
    for (const k of known) {
      if (k.slice(0, k.lastIndexOf('.')) !== prefix) {
        continue;
      }
      const distance = editDistance(name, k);
      if (distance <= 2 && (best === undefined || distance < best.distance)) {
        best = { name: k, distance };
      }
    }
    return best?.name;
  };
  const out: FillProblem[] = [];
  for (const file of project.getSourceFiles()) {
    for (const decorator of fileIndex.nodes(file, SyntaxKind.Decorator)) {
      const [first] = decorator.getArguments();
      if (decorator.getName() !== 'Field' || first === undefined || !Node.isStringLiteral(first)) {
        continue;
      }
      for (const name of namesOf(first.getLiteralValue())) {
        const prefix = name.slice(0, name.lastIndexOf('.'));
        const meant = known.has(name) || !prefixes.has(prefix) ? undefined : near(name);
        if (meant === undefined) {
          continue;
        }
        const member = decorator.getParent();
        const cls =
          decorator.getFirstAncestorByKind(SyntaxKind.ClassDeclaration)?.getName() ?? 'the class';
        const field = Node.hasName(member) ? member.getName() : 'a field';
        out.push({
          file: relativeOf(dir, file),
          line: first.getStartLineNumber(),
          class: cls,
          member: field,
          message: `@Field of ${cls}.${field} names a type no package defines: "${name}"; did you mean ${meant}?`,
        });
      }
    }
  }
  return out;
}

/** The target a decorator stands on, in the words of the manifests; `undefined` for another. */
function targetOf(node: Node): string | undefined {
  if (Node.isClassDeclaration(node) || Node.isClassExpression(node)) {
    return 'class';
  }
  if (Node.isMethodDeclaration(node)) {
    return 'method';
  }
  if (Node.isPropertyDeclaration(node)) {
    return node.hasAccessorKeyword() ? 'accessor' : 'field';
  }
  if (Node.isGetAccessorDeclaration(node)) {
    return 'getter';
  }
  if (Node.isSetAccessorDeclaration(node)) {
    return 'setter';
  }
  return undefined;
}

/** The name of a decorated member, for a problem. */
function memberName(node: Node): string {
  return Node.hasName(node) ? node.getName() : node.getText().slice(0, 20);
}

/** What an application does about a type another package keeps without a record. */
const FOREIGN_FIX =
  'the field would be missing in the record and an input would lose it: declare its type in this application (an exported interface), or build the package when it is one of yours';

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
    // not a type expression the core reads; leyyo extract reports such fields itself
  }
  return out;
}

/** The records and the handler signatures of the packages a package depends on. */
interface PackageFiles {
  /** The records, by FQN. */
  readonly records: Map<string, TypeRecord>;
  /** The handler signatures, by `{class FQN}.{method}`. */
  readonly handlers: Map<string, HandlerRecord>;
  /** The classes each class takes with `inject()`, by class FQN (`#Name` without one). */
  readonly injects: Map<string, readonly string[]>;
  /** Where those calls are, by owner and target, with the package name in front. */
  readonly injectSites: Map<string, Readonly<Record<string, string>>>;
}

/**
 * The records and handler signatures of every package the package in `dir` depends on, directly
 * or through another package (`dependencies`, `peerDependencies`), read from their types.json.
 */
function packageFilesOf(dir: string): PackageFiles {
  const records = new Map<string, TypeRecord>();
  const handlers = new Map<string, HandlerRecord>();
  const injects = new Map<string, readonly string[]>();
  const injectSites = new Map<string, Readonly<Record<string, string>>>();
  const seen = new Set<string>();
  const visit = (from: string): void => {
    // A broken package.json of the package itself is an error, one of a dependency is skipped.
    const json = (
      from === dir ? packageJson.need(from) : (dependencyFile.read(from, 'package.json') ?? {})
    ) as Record<string, Record<string, string> | undefined>;
    const deps = new Set([
      ...Object.keys(json['dependencies'] ?? {}),
      ...Object.keys(json['peerDependencies'] ?? {}),
    ]);
    for (const name of deps) {
      const folder = linkedDir(from, name);
      if (folder === undefined || seen.has(folder)) {
        continue;
      }
      seen.add(folder);
      for (const sub of ['dist', 'src']) {
        const file = path.join(folder, sub, 'assets', 'leyyo', 'types.json');
        if (fs.existsSync(file)) {
          const content = (dependencyFile.read(folder, path.relative(folder, file)) ??
            {}) as Partial<TypesFile>;
          for (const [fqn, record] of Object.entries(content.types ?? {})) {
            records.set(fqn, record);
          }
          for (const [key, handler] of Object.entries(content.handlers ?? {})) {
            handlers.set(key, handler);
          }
          for (const [key, classes] of Object.entries(content.injects ?? {})) {
            injects.set(key, classes);
          }
          for (const [key, sites] of Object.entries(content.injectSites ?? {})) {
            injectSites.set(
              key,
              Object.fromEntries(
                Object.entries(sites).map(([target, site]) => [target, `${name}/${site}`]),
              ),
            );
          }
          break;
        }
      }
      visit(folder);
    }
  };
  visit(dir);
  return { records, handlers, injects, injectSites };
}

/** The types a record names: in its fields, its parents and its alias. */
function namesOfRecord(record: TypeRecord): string[] {
  return [
    ...Object.values(record.fields ?? {}).flatMap((f) => namesOf(f.type)),
    ...(record.extends ?? []).flatMap((parent) => namesOf(parent)),
    ...(record.alias === undefined ? [] : namesOf(record.alias)),
  ];
}

/** What one shape wrote into the run: its records, inline ones too, and its findings. */
interface ShapeOutput {
  readonly keys: readonly string[];
  readonly findings: readonly FillProblem[];
}

/**
 * The shapes `"leyyo": { "gen": { "shapes": [...] } }` of package.json names: a package whose
 * exported interfaces are mostly no data (a framework's options, providers and hosts) records only
 * these and what they reach (cli-421: `PublicError` of `@leyyo/core`). Without it a library
 * records every exported interface and type alias (`undefined`), and an application (`x-bare-app`,
 * `x-nest-app`) only what its handlers and `@Infer` classes reach (an empty list, cli-707): its
 * other interfaces are no DTOs. `"shapes": "all"` records every one in an application too.
 */
function listedShapesOf(dir: string): readonly string[] | undefined {
  const json = packageJson.need(dir) as {
    leyyo?: { gen?: { shapes?: unknown } };
  };
  const shapes = json.leyyo?.gen?.shapes;
  if (Array.isArray(shapes)) {
    return shapes.filter((s): s is string => typeof s === 'string');
  }
  return packageTypes.isApplication(packageJson.need(dir)) && shapes !== 'all' ? [] : undefined;
}

/**
 * Keeps the listed shapes and what they, the `@Infer` classes and the handlers reach; drops the
 * records of the other shapes with their problems and warnings. A listed name that is no shape of
 * the package is a problem.
 */
function keepListedShapes(
  listed: readonly string[],
  shapes: ReadonlyMap<string, Shape>,
  byShape: ReadonlyMap<string, ShapeOutput>,
  types: Record<string, TypeRecord>,
  handlers: Readonly<Record<string, HandlerRecord>>,
  findings: { problems: FillProblem[]; warnings: FillProblem[]; foreign: FillProblem[] },
): void {
  const owned = new Map<string, string>();
  for (const [fqn, output] of byShape) {
    // A shape without a record (a problem) is reached all the same, so its problem stays.
    owned.set(fqn, fqn);
    for (const key of output.keys) {
      owned.set(key, fqn);
    }
  }
  const queue: string[] = [];
  for (const name of listed) {
    const shape = shapes.get(name);
    if (shape === undefined) {
      findings.problems.push({
        file: 'package.json',
        line: 1,
        class: name,
        member: undefined,
        message: `${name} of leyyo.gen.shapes is no exported interface or type alias of the package`,
      });
      continue;
    }
    queue.push(shape.fqn);
  }
  // The ref interface of another service's entity (it names that namespace) is read by the FQN a
  // relation gives as a text, so nothing here names it (cli-t1063).
  for (const shape of shapes.values()) {
    const isNamed = shape.interfaces.some((i) => namespaceMarkerOf(i) !== undefined);
    const record = types[shape.fqn];
    if (isNamed && record !== undefined && isRefRecord(record)) {
      queue.push(shape.fqn);
    }
  }
  // The records of @Infer classes (and their inline types) and the signatures stay; so does what
  // they name.
  for (const [key, record] of Object.entries(types)) {
    if (!owned.has(key)) {
      queue.push(...namesOfRecord(record));
    }
  }
  for (const handler of Object.values(handlers)) {
    queue.push(...namesOf(handler.input ?? ''), ...namesOf(handler.output ?? ''));
  }
  const kept = new Set<string>();
  while (queue.length > 0) {
    const fqn = queue.pop();
    if (fqn === undefined || kept.has(fqn)) {
      continue;
    }
    const owner = owned.get(fqn);
    if (owner === undefined) {
      continue;
    }
    // A shape is kept whole: its record and its inline records.
    for (const key of [owner, ...(byShape.get(owner)?.keys ?? [])]) {
      if (!kept.has(key)) {
        kept.add(key);
        const record = types[key];
        if (record !== undefined) {
          queue.push(...namesOfRecord(record));
        }
      }
    }
  }
  const dropped = new Set<FillProblem>();
  for (const [fqn, output] of byShape) {
    if (!kept.has(fqn)) {
      for (const key of output.keys) {
        Reflect.deleteProperty(types, key);
      }
      output.findings.forEach((f) => dropped.add(f));
    }
  }
  for (const list of [findings.problems, findings.warnings, findings.foreign]) {
    const left = list.filter((f) => !dropped.has(f));
    list.splice(0, list.length, ...left);
  }
}

/** The parent of every ref interface (`@leyyo/entity-types`). */
const BASE_REF = 'leyyo.entity.BaseRef';

/** Whether the record is of a ref interface (`interface BikeRef extends BaseRef`). */
function isRefRecord(record: TypeRecord): boolean {
  return record.extends?.some((parent) => parent.split('<')[0] === BASE_REF) === true;
}

/**
 * The records of the packages (`available`) an application reaches from its own records and
 * handlers (those of its packages included): every type named in a field, a parent, a union or a
 * signature, and what those name in turn. The ref interfaces are always kept (cli-t1062): the
 * relation that reads one names its entity as a text, `@Relation('velo.tax.TaxCode')`.
 */
function reachedRecords(
  available: ReadonlyMap<string, TypeRecord>,
  own: Readonly<Record<string, TypeRecord>>,
  handlers: Readonly<Record<string, HandlerRecord>>,
): Record<string, TypeRecord> {
  const out: Record<string, TypeRecord> = {};
  const queue: string[] = [];
  for (const record of Object.values(own)) {
    queue.push(...namesOfRecord(record));
  }
  for (const handler of Object.values(handlers)) {
    queue.push(...namesOf(handler.input ?? ''), ...namesOf(handler.output ?? ''));
  }
  for (const [fqn, record] of available) {
    if (isRefRecord(record)) {
      queue.push(fqn);
    }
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
    const version = dependencyFile.read(installed, 'package.json')?.['version'];
    if (typeof version === 'string') {
      out[name] = version;
    }
  }
  return out;
}
