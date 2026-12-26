import fs from 'node:fs';
import path from 'node:path';
import {
  Node,
  type CallExpression,
  type ClassDeclaration,
  type Project,
  type SourceFile,
} from 'ts-morph';
import { exportedNode } from './exported-node.ts';
import type { FillProblem } from './fill.ts';
import type { Manifest, ManifestEntry } from './manifest.ts';
import { projectLayout } from './project-layout.ts';

/** The package the base types come from. */
const TYPES_PACKAGE = '@leyyo/entity-types';

/** The keys of a lookup that only `DisplayLookup` has (`LookupKey` of `@leyyo/entity-types`). */
const DISPLAY_KEYS: readonly string[] = ['icon', 'color', 'bgColor', 'url'];

/** The scope of leyyo's own libraries, which never get the module. */
const LEYYO_SCOPE = '@leyyo/';

/** The literal marker of leyyo `lit.1.1`, the line above the declarations of a literal. */
const LITERAL_MARKER = 'leyyo-define:literal';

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
  /** The module, relative to the package (`src/leyyo/gen/models.ts`, `projectLayout`). */
  readonly file: string;
  /** The module, absolute. */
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
 * Generates `src/leyyo/gen/models.ts` (`projectLayout`) of the package in `dir` (`leyyo gen`, leyyo
 * `nam.6.3`): per entity `{Model}Lookup` and `{Model}Ref`, per literal and enum the same, as
 * aliases of the types of `@leyyo/entity-types`, unless the package declares or imports a type of
 * that name itself (a hand-written one wins). An entity is on `DisplayLookup` when a display key
 * has a source (an `@InLookup('icon')` field, a `color` function in `@Entity(fqn, { lookup })`),
 * its id type is the one of its `id` field (`string` when it cannot be read); a literal or an enum
 * is on `DisplayLookup` when its `defineLiteral` / `defineEnum` gives `display` values. An entity
 * whose ref embeds fields (`inRef`) gets no ref alias: its ref is an interface the developer
 * writes. A package that does not depend on `@leyyo/entity-types` gets nothing, with a warning when
 * it has entities.
 *
 * The aliases of a type belong to the package that declares the type: a `-types` package writes
 * those of its own literals (read from the literal marker, leyyo `lit.1.1`) and exported enums,
 * and a package registering a literal or an enum whose type comes from another package writes
 * none for it (one name, one package, so a consumer importing both never sees two). The display
 * fields of such a type are the declaring package's to state by hand; the registering package
 * warns while it does not. leyyo's own libraries (the `@leyyo` scope) get no module and no warning.
 */
export function generateModels(
  dir: string,
  own: Manifest,
  project: Project,
  options: ModelsGenOptions,
): ModelsGenResult {
  const module = projectLayout.of(dir).models;
  const target = path.join(dir, module);
  const pkg = packageOf(dir);
  if (pkg.name.startsWith(LEYYO_SCOPE)) {
    // leyyo's own libraries: their models are typed in their -types packages by hand.
    return {
      file: module,
      path: target,
      aliases: [],
      text: modelsText([]),
      isStale: false,
      isWritten: false,
      warnings: [],
    };
  }
  const warnings: FillProblem[] = [];
  const warn = (entry: Anchor, message: string): void => {
    warnings.push({
      file: entry.file,
      line: entry.line,
      class: entry.name,
      member: undefined,
      message,
    });
  };
  const sources = project
    .getSourceFiles()
    .filter((s) => !projectLayout.isModelsModule(s.getFilePath()));
  const taken = takenNamesOf(sources);
  const entities = own.entries.filter((e) => e.kind === 'entity' && e.model !== undefined);
  const values = own.entries.filter(
    (e) => (e.kind === 'literal' || e.kind === 'enum') && e.fqn !== undefined,
  );
  // A -types package declares the types a front end imports: its own literals and enums.
  const declared = pkg.name.endsWith('-types')
    ? declaredValuesOf(dir, sources).filter((d) => !values.some((v) => v.name === d.name))
    : [];
  const aliases: ModelAlias[] = [];
  for (const entry of entities) {
    unnamedEnumsOf(dir, project, entry, values, warn);
  }
  if (pkg.dependsOnTypes) {
    for (const entry of entities) {
      aliases.push(...entityAliasesOf(dir, project, entry, taken, warn));
    }
    for (const entry of values) {
      aliases.push(...valueAliasesOf(dir, project, entry, taken, warn));
    }
    for (const value of declared) {
      aliases.push(...declaredAliasesOf(value, taken));
    }
  } else {
    const [first] = [...entities, ...declared];
    if (first !== undefined) {
      warn(
        first,
        `the package has ${entities.length > 0 ? 'entities' : 'literals or enums for its users'} but does not depend on ${TYPES_PACKAGE}; add it to its dependencies, and leyyo gen writes their lookup and ref types into ${module}`,
      );
    }
  }
  const unique: ModelAlias[] = [];
  const models = [...entities, ...values, ...declared];
  for (const alias of aliases) {
    if (unique.some((u) => u.name === alias.name)) {
      const [first, ...others] = models.filter((e) => e.name === alias.model);
      const entry = others[0] ?? first;
      if (entry !== undefined) {
        const files =
          others.length === 0
            ? ''
            : ` (${[first, ...others].map((e) => e?.file ?? '').join(', ')})`;
        warn(
          entry,
          `two models${files} give the type ${alias.name}, and only the first is written; rename one of them, or write ${alias.name} yourself`,
        );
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
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  const index = path.join(dir, 'src/index.ts');
  const specifier = `./${path.posix.relative('src', module)}`;
  if (
    !options.isApp &&
    unique.length > 0 &&
    fs.existsSync(index) &&
    !fs.readFileSync(index, 'utf8').includes(specifier.replace(/\.ts$/, ''))
  ) {
    warnings.push({
      file: 'src/index.ts',
      line: 1,
      class: '(index)',
      member: undefined,
      message: `the package does not export its lookup and ref types; add export type * from '${specifier}';`,
    });
  }
  return {
    file: module,
    path: target,
    aliases: unique,
    text,
    isStale,
    isWritten: isStale && options.isWrite,
    warnings,
  };
}

/** Where a warning points: a model of the package, by its name, file and line. */
type Anchor = Pick<ManifestEntry, 'name' | 'file' | 'line'>;

/** A literal or an enum a `-types` package declares, found without a definition call. */
interface DeclaredValue extends Anchor {
  readonly kind: 'literal' | 'enum';
  /** The specifier of its file from the generated module. */
  readonly from: string;
}

/**
 * The name of the package and whether it lists `@leyyo/entity-types` among its dependencies of any
 * section.
 */
function packageOf(dir: string): { readonly name: string; readonly dependsOnTypes: boolean } {
  const file = path.join(dir, 'package.json');
  if (!fs.existsSync(file)) {
    return { name: '', dependsOnTypes: false };
  }
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Readonly<Record<string, unknown>>;
  const name = typeof json['name'] === 'string' ? json['name'] : '';
  const dependsOnTypes = ['dependencies', 'peerDependencies', 'devDependencies'].some((section) => {
    const deps = json[section];
    return typeof deps === 'object' && deps !== null && TYPES_PACKAGE in deps;
  });
  return { name, dependsOnTypes };
}

/**
 * The literals and enums a `-types` package declares: the type of each literal marker (`// leyyo-
 * define:literal` above `ITEMS`, the type and `{Domain}Items`, leyyo `lit.1.2`) and each exported
 * enum, of the files under `src`. A literal without a type (`lit.1.3`) has no lookup.
 */
function declaredValuesOf(dir: string, sources: readonly SourceFile[]): DeclaredValue[] {
  const src = path.join(dir, 'src') + path.sep;
  const found: DeclaredValue[] = [];
  for (const source of sources) {
    if (!source.getFilePath().startsWith(src) || source.isDeclarationFile()) {
      continue;
    }
    const anchor = (name: string, line: number): Omit<DeclaredValue, 'kind'> => ({
      name,
      file: path.relative(dir, source.getFilePath()).split(path.sep).join('/'),
      line,
      from: importOf(dir, source),
    });
    // The marker covers the declarations of one literal (lit.1.1): `ITEMS`, then its type. A
    // marker over anything else (a list without a type, lit.1.3) covers no type.
    let isMarked = false;
    for (const statement of source.getStatements()) {
      if (statement.getLeadingCommentRanges().some((c) => c.getText().includes(LITERAL_MARKER))) {
        isMarked = true;
      }
      if (!isMarked) {
        continue;
      }
      if (
        Node.isVariableStatement(statement) &&
        statement.getDeclarations().some((d) => d.getName() === 'ITEMS')
      ) {
        continue;
      }
      if (Node.isTypeAliasDeclaration(statement) && exportedNode.is(statement)) {
        found.push({
          ...anchor(statement.getName(), statement.getStartLineNumber()),
          kind: 'literal',
        });
      }
      isMarked = false;
    }
    for (const e of source.getEnums()) {
      if (exportedNode.is(e)) {
        found.push({ ...anchor(e.getName(), e.getStartLineNumber()), kind: 'enum' });
      }
    }
  }
  return found;
}

/**
 * The lookup and ref aliases of a literal or an enum a `-types` package declares, on `BaseLookup`:
 * the package registers no display values, so one with display fields writes its lookup by hand
 * (`export type CountryLookup = DisplayLookup<Country>;`), which wins by name.
 */
function declaredAliasesOf(value: DeclaredValue, taken: ReadonlySet<string>): ModelAlias[] {
  const imports = { name: value.name, from: value.from };
  return [
    { name: `${value.name}Lookup`, type: `BaseLookup<${value.name}>` },
    { name: `${value.name}Ref`, type: `BaseRef<${value.name}>` },
  ]
    .filter((a) => !taken.has(a.name))
    .map((a) => ({ ...a, model: value.name, kind: value.kind, imports }));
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
      const from = path.posix.dirname(source.getFilePath());
      if (projectLayout.isModelsModule(path.posix.join(from, i.getModuleSpecifierValue()))) {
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
  warn: (entry: Anchor, message: string) => void,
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
 * Warns for each `@Enum(list)` field of an entity whose list has no FQN (cli-627): an inline array,
 * or a list of the package that no `defineLiteral` / `defineEnum` names. `EntityResolver` of
 * `@leyyo/entity-graphql` refuses such an entity (`leyyo.entity.graphql.unnamed-enum`), since the
 * GraphQL enum and lookup type are named after the list, and the texts of its values have no
 * name either. A list of another package is that package's to register and is not checked here.
 */
function unnamedEnumsOf(
  dir: string,
  project: Project,
  entry: ManifestEntry,
  named: readonly ManifestEntry[],
  warn: (entry: Anchor, message: string) => void,
): void {
  const fields = (entry.model?.enums ?? []).filter((f) => !named.some((n) => n.name === f.literal));
  if (fields.length === 0) {
    return;
  }
  const src = path.join(dir, 'src') + path.sep;
  for (const field of fields) {
    let at = project.getSourceFile(path.join(dir, entry.file))?.getClass(entry.name);
    let property = at?.getProperty(field.field);
    for (let depth = 0; at !== undefined && property === undefined && depth < 5; depth++) {
      at = at.getBaseClass();
      property = at?.getProperty(field.field);
    }
    const list = property?.getDecorator('Enum')?.getArguments()[0];
    if (property === undefined || list === undefined) {
      continue;
    }
    const isInline = Node.isArrayLiteralExpression(list);
    // An imported list is read where it is declared; one of a package not installed is skipped.
    const symbol = Node.isIdentifier(list) ? list.getSymbol() : undefined;
    const declaration = (symbol?.isAlias() === true ? symbol.getAliasedSymbol() : symbol)
      ?.getDeclarations()
      .at(0);
    if (!isInline && !declaration?.getSourceFile().getFilePath().startsWith(src)) {
      continue;
    }
    const text = list.getText();
    const name = isInline ? 'Name' : typeNameOf(text);
    const define = Node.isEnumDeclaration(declaration) ? 'defineEnum' : 'defineLiteral';
    const fix = isInline
      ? `move the values into a literal of their own (leyyo lit.1.2) and register it: defineLiteral(${name}Items, FQN.of('${name}'))`
      : `give the list an FQN: ${define}(${text}, FQN.of('${name}'))`;
    warn(
      {
        name: entry.name,
        file: path.relative(dir, property.getSourceFile().getFilePath()).split(path.sep).join('/'),
        line: property.getStartLineNumber(),
      },
      `${entry.name}.${field.field}: the list of @Enum(${text}) has no FQN, so EntityResolver of @leyyo/entity-graphql refuses the entity over GraphQL (leyyo.entity.graphql.unnamed-enum) and the texts of its values have no name; ${fix}`,
    );
  }
}

/**
 * The type name a list suggests for its FQN: `BikeKindItems` → `BikeKind`, `BRAND_COUNTRIES` →
 * `BrandCountries`, `colors` → `Colors`.
 */
function typeNameOf(list: string): string {
  const base = list.replace(/Items$/, '');
  if (/^[A-Z0-9_]+$/.test(base)) {
    return base
      .toLowerCase()
      .split('_')
      .filter((w) => w !== '')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join('');
  }
  return base.charAt(0).toUpperCase() + base.slice(1);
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
 * its type (`BaseLookup<Country>`), imported from where it is declared. A type of another package
 * (a `-types` package, leyyo `lit.1.4`) gets none here: that package writes them.
 */
function valueAliasesOf(
  dir: string,
  project: Project,
  entry: ManifestEntry,
  taken: ReadonlySet<string>,
  warn: (entry: Anchor, message: string) => void,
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
  if (!from.startsWith('.')) {
    if (isDisplay && !taken.has(lookup) && !declaresDisplayLookup(dir, from, lookup)) {
      warn(
        entry,
        `the display values of ${entry.name} give its lookup display fields, but its type comes from ${packageNameOf(from)}, which writes ${lookup} as BaseLookup; write export type ${lookup} = DisplayLookup<${entry.name}>; there beside ${entry.name} (leyyo nam.6.3)`,
      );
    }
    return [];
  }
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
    [file.getTypeAlias(name), file.getEnum(name), file.getInterface(name)].some(
      (d) => d !== undefined && exportedNode.is(d),
    );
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

/** The package of a module specifier: `@acme/shop-types/x` -> `@acme/shop-types`. */
function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return (specifier.startsWith('@') ? parts.slice(0, 2) : parts.slice(0, 1)).join('/');
}

/**
 * Whether the package of `specifier`, as installed for the package in `dir` (its `node_modules` or
 * one above, a workspace link in a monorepo), writes `name` on `DisplayLookup` by hand, in its
 * sources or its declarations. A package that cannot be found counts as not writing it.
 */
function declaresDisplayLookup(dir: string, specifier: string, name: string): boolean {
  const pkg = packageNameOf(specifier);
  let root: string | undefined;
  for (let at = dir; ; at = path.dirname(at)) {
    const candidate = path.join(at, 'node_modules', pkg);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      root = fs.realpathSync(candidate);
      break;
    }
    if (path.dirname(at) === at) {
      return false;
    }
  }
  const pattern = new RegExp(
    `\\b(type\\s+${name}\\s*=\\s*DisplayLookup\\s*<|interface\\s+${name}\\b[^{]*\\bDisplayLookup\\s*<)`,
  );
  const visit = (folder: string, depth: number): boolean => {
    if (depth > 6) {
      return false;
    }
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      if (item.name === 'node_modules' || item.name.startsWith('.')) {
        continue;
      }
      const file = path.join(folder, item.name);
      if (
        item.isDirectory()
          ? visit(file, depth + 1)
          : isTypeScript(item.name) && pattern.test(fs.readFileSync(file, 'utf8'))
      ) {
        return true;
      }
    }
    return false;
  };
  return visit(root, 0);
}

/** Whether a file name is a TypeScript source or declaration. */
function isTypeScript(name: string): boolean {
  return /\.(ts|mts|cts)$/.test(name);
}

/** The specifier of a file of the package from the generated module. */
function importOf(dir: string, file: SourceFile): string {
  const folder = path.dirname(path.join(dir, projectLayout.of(dir).models));
  const relative = path.relative(folder, file.getFilePath()).split(path.sep).join('/');
  return relative.startsWith('.') ? relative : `./${relative}`;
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
