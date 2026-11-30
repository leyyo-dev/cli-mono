import fs from 'node:fs';
import path from 'node:path';
import {
  Node,
  type CallExpression,
  type ClassDeclaration,
  type Project,
  type SourceFile,
} from 'ts-morph';
import type { FillProblem } from './fill.ts';
import type { Manifest, ManifestEntry } from './manifest.ts';

/**
 * Where `leyyo gen` writes the lookup and ref types of the entities, literals and enums of a
 * package (leyyo `nam.6.3`), relative to the package.
 */
export const MODELS_FILE = 'src/leyyo.models.gen.ts';

/** The package the base types come from. */
const TYPES_PACKAGE = '@leyyo/entity-types';

/** The keys of a lookup that only `DisplayLookup` has (`LookupKey` of `@leyyo/entity-types`). */
const DISPLAY_KEYS: readonly string[] = ['icon', 'color', 'bgColor', 'url'];

/** The id types an entity may declare (`EntityId` of `@leyyo/entity-types`). */
const ID_TYPES: readonly string[] = ['string', 'number', 'bigint'];

/** One alias of the generated module: `export type OrderLookup = BaseLookup<string>;`. */
export interface ModelAlias {
  /** The alias: the model's name and `Lookup` or `Ref`. */
  readonly name: string;
  /** The aliased type: `BaseLookup<string>`, `DisplayLookup<Country>`, `BaseRef<Country>`. */
  readonly type: string;
  /** The entity, literal or enum it belongs to. */
  readonly model: string;
  readonly kind: 'entity' | 'literal' | 'enum';
  /** The type of a literal or an enum, imported by the module; none for an entity's id type. */
  readonly imports?: { readonly name: string; readonly from: string };
}

/** What `leyyo gen` found of the lookup and ref types, and whether their module is out of date. */
export interface ModelsGenResult {
  /** The path of `leyyo.models.gen.ts`, absolute. */
  readonly path: string;
  readonly aliases: readonly ModelAlias[];
  /** The text the module has when it is up to date. */
  readonly text: string;
  /**
   * Whether the module on disk differs from the generated one. A package without aliases and
   * without the module has nothing to write; one that has the module keeps it, empty (its index
   * may export it).
   */
  readonly isStale: boolean;
  readonly isWritten: boolean;
  /** What it left out and why; never a failure of `leyyo gen`. */
  readonly warnings: readonly FillProblem[];
}

/** Options of `generateModels`. */
export interface ModelsGenOptions {
  /** Writes the module when it is stale. */
  readonly isWrite: boolean;
  /** The package is an application: nothing exports its types, so its index is not checked. */
  readonly isApp: boolean;
}

/**
 * Generates `src/leyyo.models.gen.ts` of the package in `dir` (`leyyo gen`, leyyo `nam.6.3`): per
 * entity `{Model}Lookup` and `{Model}Ref`, per literal and enum the same, as aliases of the types of
 * `@leyyo/entity-types`, unless the package declares or imports a type of that name itself (a
 * hand-written one wins). An entity is on `DisplayLookup` when a display key has a source (an
 * `@InLookup('icon')` field, a `color` function in `@Entity(fqn, { lookup })`), its id type is the
 * one of its `id` field (`string` when it cannot be read); a literal or an enum is on
 * `DisplayLookup` when its `defineLiteral` / `defineEnum` gives `display` values. An entity whose
 * ref embeds fields (`inRef`) gets no ref alias: its ref is an interface the developer writes. A
 * package that does not depend on `@leyyo/entity-types` gets nothing, with a warning when it has
 * entities.
 */
export function generateModels(
  dir: string,
  own: Manifest,
  project: Project,
  options: ModelsGenOptions,
): ModelsGenResult {
  const target = path.join(dir, MODELS_FILE);
  const warnings: FillProblem[] = [];
  const warn = (entry: ManifestEntry, message: string): void => {
    warnings.push({
      file: entry.file,
      line: entry.line,
      class: entry.name,
      member: undefined,
      message,
    });
  };
  const sources = project.getSourceFiles().filter((s) => s.getFilePath() !== target);
  const taken = takenNamesOf(sources);
  const entities = own.entries.filter((e) => e.kind === 'entity' && e.model !== undefined);
  const values = own.entries.filter(
    (e) => (e.kind === 'literal' || e.kind === 'enum') && e.fqn !== undefined,
  );
  const aliases: ModelAlias[] = [];
  if (dependsOnTypes(dir)) {
    for (const entry of entities) {
      aliases.push(...entityAliasesOf(dir, project, entry, taken, warn));
    }
    for (const entry of values) {
      aliases.push(...valueAliasesOf(dir, project, entry, taken, warn));
    }
  } else if (entities.length > 0) {
    const [first] = entities;
    if (first !== undefined) {
      warn(
        first,
        `the package has entities but does not depend on ${TYPES_PACKAGE}; add it to its dependencies, and leyyo gen writes their lookup and ref types into ${MODELS_FILE}`,
      );
    }
  }
  const unique: ModelAlias[] = [];
  for (const alias of aliases) {
    if (unique.some((u) => u.name === alias.name)) {
      const entry = [...entities, ...values].find((e) => e.name === alias.model);
      if (entry !== undefined) {
        warn(entry, `two models give the type ${alias.name}; rename one of them`);
      }
      continue;
    }
    unique.push(alias);
  }
  unique.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const text = modelsText(unique);
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
  const isStale = (unique.length > 0 || current !== undefined) && current !== text;
  if (isStale && options.isWrite) {
    fs.writeFileSync(target, text);
  }
  const index = path.join(dir, 'src/index.ts');
  if (
    !options.isApp &&
    unique.length > 0 &&
    fs.existsSync(index) &&
    !fs.readFileSync(index, 'utf8').includes('leyyo.models.gen')
  ) {
    warnings.push({
      file: 'src/index.ts',
      line: 1,
      class: '(index)',
      member: undefined,
      message: `the package does not export its lookup and ref types; add export type * from './leyyo.models.gen.ts';`,
    });
  }
  return {
    path: target,
    aliases: unique,
    text,
    isStale,
    isWritten: isStale && options.isWrite,
    warnings,
  };
}

/** Whether the package lists `@leyyo/entity-types` among its dependencies of any section. */
function dependsOnTypes(dir: string): boolean {
  const file = path.join(dir, 'package.json');
  if (!fs.existsSync(file)) {
    return false;
  }
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Readonly<
    Record<string, Readonly<Record<string, string>> | undefined>
  >;
  return ['dependencies', 'peerDependencies', 'devDependencies'].some(
    (section) => json[section]?.[TYPES_PACKAGE] !== undefined,
  );
}

/**
 * The type names a package writes or imports itself (interfaces, aliases, classes, enums, named
 * imports), which the generated module leaves to it.
 */
function takenNamesOf(sources: readonly SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const source of sources) {
    for (const d of [
      ...source.getInterfaces(),
      ...source.getTypeAliases(),
      ...source.getClasses(),
      ...source.getEnums(),
    ]) {
      const name = d.getName();
      if (name !== undefined) {
        names.add(name);
      }
    }
    for (const i of source.getImportDeclarations()) {
      // The imports of the generated module itself are its own aliases, not hand-written ones.
      if (/(^|\/)leyyo\.models\.gen(\.[jt]s)?$/.test(i.getModuleSpecifierValue())) {
        continue;
      }
      for (const n of i.getNamedImports()) {
        names.add((n.getAliasNode() ?? n.getNameNode()).getText());
      }
    }
  }
  return names;
}

/** The lookup and ref aliases of an entity that the package does not write itself. */
function entityAliasesOf(
  dir: string,
  project: Project,
  entry: ManifestEntry,
  taken: ReadonlySet<string>,
  warn: (entry: ManifestEntry, message: string) => void,
): ModelAlias[] {
  const model = entry.model;
  if (model === undefined) {
    return [];
  }
  const cls = project.getSourceFile(path.join(dir, entry.file))?.getClass(entry.name);
  const id = cls === undefined ? 'string' : idTypeOf(cls);
  const isDisplay = Object.keys(model.lookup).some((k) => DISPLAY_KEYS.includes(k));
  const aliases: ModelAlias[] = [];
  const lookup = `${entry.name}Lookup`;
  if (!taken.has(lookup)) {
    aliases.push({
      name: lookup,
      type: `${isDisplay ? 'DisplayLookup' : 'BaseLookup'}<${id}>`,
      model: entry.name,
      kind: 'entity',
    });
  }
  const ref = `${entry.name}Ref`;
  if (!taken.has(ref)) {
    if (model.ref.length > 0) {
      warn(
        entry,
        `the ref of ${entry.name} embeds ${model.ref.join(', ')}; write export interface ${ref} extends BaseRef<${id}> { ... } with them (leyyo nam.6.3), leyyo gen writes no alias for it`,
      );
    } else {
      aliases.push({ name: ref, type: `BaseRef<${id}>`, model: entry.name, kind: 'entity' });
    }
  }
  return aliases;
}

/**
 * The id type of an entity: the type of its `id` field, of the class or of a class it extends;
 * `string` (the default of `EntityId`) when it is none of `string`, `number`, `bigint` or cannot be
 * read.
 */
function idTypeOf(cls: ClassDeclaration): string {
  let at: ClassDeclaration | undefined = cls;
  for (let depth = 0; at !== undefined && depth <= 5; depth++) {
    const id = at.getProperty('id');
    if (id !== undefined) {
      const written = id.getTypeNode()?.getText();
      if (written !== undefined && ID_TYPES.includes(written)) {
        return written;
      }
      const type = id.getType();
      return type.isNumber() || type.isNumberLiteral()
        ? 'number'
        : type.isBigInt() || type.isBigIntLiteral()
          ? 'bigint'
          : 'string';
    }
    at = at.getBaseClass();
  }
  return 'string';
}

/**
 * The lookup and ref aliases of a literal or an enum that the package does not write itself, over
 * its type (`BaseLookup<Country>`), imported from where it is declared.
 */
function valueAliasesOf(
  dir: string,
  project: Project,
  entry: ManifestEntry,
  taken: ReadonlySet<string>,
  warn: (entry: ManifestEntry, message: string) => void,
): ModelAlias[] {
  const lookup = `${entry.name}Lookup`;
  const ref = `${entry.name}Ref`;
  if (taken.has(lookup) && taken.has(ref)) {
    return [];
  }
  const source = project.getSourceFile(path.join(dir, entry.file));
  const call = source === undefined ? undefined : definitionCallOf(source, entry);
  const from = source === undefined ? undefined : importOfType(dir, project, source, entry);
  if (from === undefined) {
    warn(
      entry,
      `the type ${entry.name} of the ${entry.kind} is not found; export it beside its ${entry.kind === 'literal' ? `${entry.name}Items` : 'declaration'}, leyyo gen writes its lookup and ref types over it`,
    );
    return [];
  }
  const isDisplay = call !== undefined && hasDisplay(call);
  const kind = entry.kind === 'enum' ? 'enum' : 'literal';
  const imports = { name: entry.name, from };
  return [
    ...(taken.has(lookup)
      ? []
      : [
          {
            name: lookup,
            type: `${isDisplay ? 'DisplayLookup' : 'BaseLookup'}<${entry.name}>`,
            model: entry.name,
            kind,
            imports,
          } as const,
        ]),
    ...(taken.has(ref)
      ? []
      : [{ name: ref, type: `BaseRef<${entry.name}>`, model: entry.name, kind, imports } as const]),
  ];
}

/** The `defineLiteral(...)` / `defineEnum(...)` call of an entry, found by its line. */
function definitionCallOf(source: SourceFile, entry: ManifestEntry): CallExpression | undefined {
  const callee = entry.kind === 'enum' ? 'defineEnum' : 'defineLiteral';
  return source
    .getDescendants()
    .find(
      (n): n is CallExpression =>
        Node.isCallExpression(n) &&
        n.getStartLineNumber() === entry.line &&
        n.getExpression().getText() === callee,
    );
}

/**
 * Whether a definition gives its values display fields: a `display` option written in place
 * (`defineLiteral(CountryItems, fqn, { display: { TR: { icon: '...' } } })`, leyyo `nam.6.5`).
 * Options that are not written in place cannot be read and count as none.
 */
function hasDisplay(call: CallExpression): boolean {
  const options = call.getArguments()[2];
  if (options === undefined || !Node.isObjectLiteralExpression(options)) {
    return false;
  }
  const display = options.getProperty('display');
  if (display === undefined) {
    return false;
  }
  const value = Node.isPropertyAssignment(display) ? display.getInitializer() : undefined;
  // `display: {}` gives no value a display field.
  return !(
    value !== undefined &&
    Node.isObjectLiteralExpression(value) &&
    value.getProperties().length === 0
  );
}

/**
 * The module specifier the generated module imports the type of a literal or an enum from: a file
 * of the package that exports it (relative to `src`), else the package the definition imports its
 * list or enum from (a `-types` package of the monorepo, leyyo `lit.1.4`).
 */
function importOfType(
  dir: string,
  project: Project,
  source: SourceFile,
  entry: ManifestEntry,
): string | undefined {
  const name = entry.name;
  const declares = (file: SourceFile): boolean =>
    file.getTypeAlias(name)?.isExported() === true ||
    file.getEnum(name)?.isExported() === true ||
    file.getInterface(name)?.isExported() === true;
  if (declares(source)) {
    return importOf(dir, source);
  }
  const via = entry.kind === 'literal' ? `${name}Items` : name;
  for (const declaration of source.getImportDeclarations()) {
    if (!declaration.getNamedImports().some((n) => n.getName() === via)) {
      continue;
    }
    const specifier = declaration.getModuleSpecifierValue();
    if (!specifier.startsWith('.')) {
      return specifier;
    }
    const file =
      declaration.getModuleSpecifierSourceFile() ??
      project.getSourceFile(path.resolve(path.dirname(source.getFilePath()), specifier));
    return file !== undefined && declares(file) ? importOf(dir, file) : undefined;
  }
  const declaring = project.getSourceFiles().find((f) => declares(f));
  return declaring === undefined ? undefined : importOf(dir, declaring);
}

/** The specifier of a file of the package from the generated module in `src`. */
function importOf(dir: string, file: SourceFile): string {
  const relative = path
    .relative(path.join(dir, 'src'), file.getFilePath())
    .split(path.sep)
    .join('/');
  return `./${relative}`;
}

/** The text of the generated module: the imports, then the aliases sorted by name. */
function modelsText(aliases: readonly ModelAlias[]): string {
  const lines = [
    '// Generated by `leyyo gen` from the entities, literals and enums of the package; never edit it',
    '// by hand. Each has a lookup and a ref type (leyyo nam.6.3); a type of the same name written in',
    '// the package wins, and none is written here for it.',
  ];
  if (aliases.length === 0) {
    return `${[...lines, 'export {};'].join('\n')}\n`;
  }
  const bases = ['BaseLookup', 'BaseRef', 'DisplayLookup'].filter((b) =>
    aliases.some((a) => a.type.startsWith(`${b}<`)),
  );
  lines.push(`import type { ${bases.join(', ')} } from '${TYPES_PACKAGE}';`);
  const byModule = new Map<string, Set<string>>();
  for (const a of aliases) {
    if (a.imports !== undefined) {
      const names = byModule.get(a.imports.from) ?? new Set<string>();
      names.add(a.imports.name);
      byModule.set(a.imports.from, names);
    }
  }
  // Packages first, then the files of the package, as imports are usually written.
  const order = (from: string): string => `${from.startsWith('.') ? '1' : '0'}${from}`;
  for (const [from, names] of [...byModule].sort(([a], [b]) => (order(a) < order(b) ? -1 : 1))) {
    lines.push(`import type { ${[...names].sort().join(', ')} } from '${from}';`);
  }
  lines.push('');
  for (const a of aliases) {
    lines.push(`export type ${a.name} = ${a.type};`);
  }
  return `${lines.join('\n')}\n`;
}
