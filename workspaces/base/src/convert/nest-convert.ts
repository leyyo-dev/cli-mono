import fs from 'node:fs';
import path from 'node:path';
import { projectLayout } from '@leyyo/cli-manifest/names';
import { DeveloperError } from '@leyyo/core';
import { Node, Project, QuoteKind, SyntaxKind, type SourceFile } from 'ts-morph';
import { nodeShell, type Shell } from '../shell.ts';
import {
  CONVERT_TAG,
  convertMarkers,
  isOpen,
  NOTE_KINDS,
  readConvertRecord,
  renderConvertRecord,
  writeConvertRecord,
  type ConvertItem,
  type ConvertRecord,
} from './convert-record.ts';
import {
  httpSuperCall,
  NestFile,
  type ConvertFacts,
  type DraftItem,
  type ModuleBlock,
} from './nest-file.ts';
import { collectConfig, configClassText, type ConfigFacts } from './nest-config.ts';
import { moveDtos, typesIndex, typesTargetOf, type TypesTarget } from './nest-types.ts';
import { GRAPHQL_TYPES, schemaTestText } from './nest-graphql.ts';
import { testIds } from '../generate/test-ids.ts';
import { classKey, pipelinePlan, type ConfigKeys, type PipelineKind } from './nest-pipeline.ts';
import { nestToolchain, type ToolchainPlan } from './nest-toolchain.ts';
import { appTemplates } from '../new/new-project.ts';
import { channelsOf, PUBSUB_MODULES } from './nest-pubsub.ts';
import {
  literalTypeOf,
  namespaceImport,
  tokenOf,
  tokensText,
  TOKENS_FILE,
  type TokenFact,
} from './nest-tokens.ts';
import { EXCEPTIONS, isNestModule, MAPPED_TYPES, NEST } from './nest-tables.ts';

/** How `leyyo convert nest` runs. */
export interface ConvertOptions {
  /** Writes the converted files and the record; without it nothing is written (`--dry-run`). */
  readonly isWrite?: boolean;
  /** The FQN prefix of the converted classes; from the package name without it. */
  readonly fqn?: string;
  /** Runs `git` for the moves (`git mv`); the shell of the machine by default. */
  readonly shell?: Shell;
}

/** A file moved by the conversion (relative paths). */
export interface ConvertMove {
  readonly from: string;
  readonly to: string;
  /** Whether it was moved with `git mv` (written runs in a git repository only). */
  readonly isGit: boolean;
}

/** What `leyyo convert nest` did, or would do, to a project. */
export interface ConvertReport {
  /** The project folder. */
  readonly dir: string;
  readonly isWrite: boolean;
  /** The FQN prefix used, when there was one. */
  readonly prefix: string | undefined;
  /** `leyyo-convert.json` as it is written (or would be): the earlier items and the new ones. */
  readonly record: ConvertRecord;
  /** The items of this run. */
  readonly items: readonly ConvertItem[];
  /** The files that change, are moved or deleted (relative, the new path of a moved one). */
  readonly changed: readonly string[];
  /** The files moved. */
  readonly moves: readonly ConvertMove[];
  /** The files deleted (relative): module files whose content moved to the entry point. */
  readonly deleted: readonly string[];
  /** The files written (absolute); empty in a dry run. */
  readonly written: readonly string[];
  /** The packages to remove and to add, for the developer's package manager. */
  readonly dependencies: { readonly remove: readonly string[]; readonly add: readonly string[] };
}

/** The files a converter reads: the sources; the tests only get their imports and a region. */
const SOURCES = ['src/**/*.ts', '!src/**/*.d.ts', '!src/**/*.spec.ts', '!src/assets/**'];
const TESTS = ['src/**/*.spec.ts', 'test/**/*.ts'];
const TEST_FILE = /\.(?:e2e-)?(?:spec|test)\.ts$/;
const ENV_FILES = ['.env.example', '.env.sample', '.env'];

/**
 * `leyyo convert nest`: turns a NestJS project into a Leyyo one with ts-morph (leyyo/cli-mono todo
 * [3]): modules removed (their classes imported by the entry point), providers with `@Inject`
 * accessors, controllers with their routes and one input DTO per route, class-validator DTOs as
 * `@Field`s and rules, the exceptions as the errors of `@leyyo/core` (own exceptions renamed to
 * `...Error` and their files moved), the entry point, the legacy decorator options of
 * tsconfig.json. Every place is an item of `leyyo-convert.json` with a `leyyo-convert#N` marker
 * in the code; nothing is skipped silently. Without `isWrite` nothing is written.
 * @throws {DeveloperError} `leyyo.cli.convert.no-project` when `dir` has no package.json,
 * `leyyo.cli.convert.not-nest` when it does not use NestJS.
 */
export function convertNest(dir: string, options: ConvertOptions = {}): ConvertReport {
  const pkgFile = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgFile)) {
    throw new DeveloperError('leyyo.cli.convert.no-project', `No package.json in ${dir}`, {
      dir,
      hint: 'leyyo convert nest converts one NestJS project: the folder of its package.json.',
      fix: 'Run it in the folder of the NestJS project, or name it: leyyo convert nest <dir>.',
    });
  }
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as {
    name?: string;
    type?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const before = readConvertRecord(dir);
  if (!Object.keys(deps).some((d) => d.startsWith('@nestjs/')) && before === undefined) {
    throw new DeveloperError('leyyo.cli.convert.not-nest', `${dir} does not depend on NestJS`, {
      dir,
      hint: 'leyyo convert nest reads the decorators of @nestjs/* packages; a project without them has nothing to convert.',
      fix: 'Run it in a NestJS project (one with @nestjs/common in its package.json).',
    });
  }
  const isWrite = options.isWrite === true;
  const shell = options.shell ?? nodeShell;
  const prefix = options.fqn ?? prefixOf(pkg.name);
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    manipulationSettings: { quoteKind: QuoteKind.Single },
  });
  const glob = (list: readonly string[]): string[] =>
    list.map((s) => (s.startsWith('!') ? `!${dir}/${s.slice(1)}` : `${dir}/${s}`));
  const sources = project.addSourceFilesAtPaths(glob(SOURCES));
  const tests = project.addSourceFilesAtPaths(glob(TESTS)).filter((t) => !sources.includes(t));
  const originals = new Map<SourceFile, { path: string; text: string }>();
  for (const sf of project.getSourceFiles()) {
    originals.set(sf, { path: sf.getFilePath(), text: sf.getFullText() });
  }
  let lastId = Math.max(
    0,
    ...(before?.items.map((i) => i.id) ?? []),
    ...convertMarkers.scan(dir).map((m) => m.id),
  );
  const ids = { next: (): number => ++lastId };
  const moves = moveExceptions(dir, sources);
  // The config sections first: a pipeline class that reads them converts (cli-542).
  const configFacts = collectConfig(sources);
  const replacedFiles = configFiles(dir, project, configFacts);
  const known = factsOf(sources, prefix, configFacts.keys);
  const typesTarget = typesTargetOf(dir);
  const typesMoves =
    typesTarget === undefined ? [] : moveDtos(dir, sources, typesTarget, known.dtos, known.exposed);
  for (const m of typesMoves) {
    moves.push({
      from: relative(dir, m.from),
      to: relative(dir, m.to),
      was: undefined,
      reason: 'types-file',
    });
  }
  const facts: ConvertFacts = {
    prefix,
    ...known,
    ids,
    moduleBlocks: [] as ModuleBlock[],
    config: configFacts,
    channels: channelsOf(sources),
    // A guard for every route (useGlobalGuards, APP_GUARD): no controller is left open.
    hasGlobalGuard: sources.some((sf) =>
      /\.useGlobalGuards\s*\(|\bprovide\s*:\s*APP_GUARD\b/.test(sf.getFullText()),
    ),
    moves: new Map(
      moves.map((m) => [
        path.join(dir, m.to),
        {
          from: m.from,
          ...(m.was === undefined ? {} : { was: m.was }),
          ...(m.reason === undefined ? {} : { reason: m.reason }),
        },
      ]),
    ),
  };
  const drafts: DraftItem[] = [];
  /** The namespace file: the one the project has, else the one the conversion writes. */
  const namespaceFile = projectLayout.namespaceIn(dir);
  const texts = new Map<string, string>();
  for (const cls of configFacts.classes.values()) {
    const item = draft(ids, 'new', 'config-class', cls.file, {
      why: `the keys @nestjs/config read${cls.namespace === undefined ? '' : ` in registerAs('${cls.namespace}')`} are fields of a @Config section, read with @InjectConfig(${cls.name}) or config.get(${cls.name})`,
      ...(cls.from !== undefined && cls.from !== cls.file ? { from: cls.from } : {}),
    });
    drafts.push(item);
    const text = configClassText(
      cls,
      prefix === undefined ? undefined : specOf(cls.file, namespaceFile),
      convertMarkers.note(item.id, 'new', 'config-class', item.fields),
    );
    const file = path.join(dir, cls.file);
    const sf = project.getSourceFile(file);
    if (sf === undefined) {
      project.createSourceFile(file, text);
    } else {
      sf.replaceWithText(text);
    }
    texts.set(cls.file, text);
  }
  const tokensPath = path.join(dir, TOKENS_FILE);
  const declared = project.getSourceFile(tokensPath)?.getFullText() ?? readOr(tokensPath) ?? '';
  const fresh = [...known.tokens.values()].filter(
    (t) => !declared.includes(`export const ${t.name} =`),
  );
  if (fresh.length > 0) {
    const item = draft(ids, 'new', 'token-file', TOKENS_FILE, {
      why: "the string keys of the providers (@Inject('X'), { provide: 'X' }) are typed tokens of @leyyo/core",
    });
    drafts.push(item);
    const old = project.getSourceFile(tokensPath)?.getFullText() ?? readOr(tokensPath);
    const namespaceSpec = prefix === undefined ? undefined : specOf(TOKENS_FILE, namespaceFile);
    const made = tokensText(
      fresh,
      convertMarkers.note(item.id, 'new', 'token-file', item.fields),
      namespaceSpec,
    );
    const kept =
      old === undefined ||
      namespaceSpec === undefined ||
      old.includes(namespaceImport(namespaceSpec))
        ? old
        : `${namespaceImport(namespaceSpec)}\n${old}`;
    const text =
      kept === undefined
        ? made
        : `${kept.trimEnd()}\n${made
            .split('\n')
            .filter((l) => l.startsWith('export '))
            .join('\n')}\n`;
    if (kept !== undefined) {
      item.isMarked = false;
      item.line = kept.split('\n').length + 1;
    }
    const sf = project.getSourceFile(tokensPath);
    if (sf === undefined) {
      project.createSourceFile(tokensPath, text);
    } else {
      sf.replaceWithText(text);
    }
    texts.set(TOKENS_FILE, text);
  }
  const deleted: string[] = [];
  const add = new Set<string>();
  const channels = new Map<string, string>();
  const order = (sf: SourceFile): number =>
    known.moduleFiles.has(sf.getFilePath()) ? 0 : sf.getFilePath() === known.entry ? 2 : 1;
  for (const sf of [...sources].sort((a, b) => order(a) - order(b))) {
    const rel = relative(dir, sf.getFilePath());
    if (replacedFiles.has(rel)) {
      continue;
    }
    const file = new NestFile(sf, rel, facts);
    if (
      !file.isNest &&
      !sf.getFullText().includes('NestFactory') &&
      !file.hasEnumToRegister &&
      !file.hasTokenToDeclare &&
      !file.hasPubsub &&
      !facts.moves.has(sf.getFilePath()) &&
      !file.hasImportsToFix
    ) {
      continue;
    }
    const after = file.run();
    drafts.push(...file.items);
    for (const [trigger, channel] of file.channels) {
      channels.set(trigger, channel);
    }
    if (file.isDeleted) {
      deleted.push(relative(dir, originals.get(sf)?.path ?? sf.getFilePath()));
      continue;
    }
    for (const [module, names] of file.needs) {
      if (names.size > 0 && after?.includes(`'${module}'`) === true) {
        add.add(module);
      }
    }
    if (after !== undefined) {
      texts.set(rel, after);
    }
  }
  for (const sf of tests) {
    const rel = relative(dir, sf.getFilePath());
    let text = sf.getFullText();
    if (TEST_FILE.test(rel) && !text.includes(CONVERT_TAG)) {
      const item = draft(ids, 'manual', 'jest-test', rel, {
        problem: 'a Jest test of NestJS (Test.createTestingModule, jest.fn, expect)',
        fix: 'rewrite it on Vitest with the test kit of @leyyo/test (testKit, overrides) and node:assert',
      });
      drafts.push(item);
      text = `${convertMarkers.start(item.id, 'manual', 'jest-test', item.fields).join('\n')}\n${text.trimEnd()}\n${convertMarkers.end(item.id)}\n`;
    }
    texts.set(rel, text);
  }
  const hasRecord = (reason: string): boolean =>
    before?.items.some((i) => i.reason === reason) === true;
  const isWorkspace = nestToolchain.isWorkspace(dir);
  // A workspace of a monorepo keeps the toolchain of its root; it only loses the legacy options.
  const tsconfig = isWorkspace ? tsconfigOf(dir) : undefined;
  if (tsconfig !== undefined) {
    const item = draft(ids, 'replaced', undefined, 'tsconfig.json', {});
    item.isMarked = false;
    item.line = tsconfig.line;
    item.summary = 'experimentalDecorators and emitDecoratorMetadata removed: TC39 decorators';
    drafts.push(item);
    texts.set('tsconfig.json', tsconfig.text);
  }
  if (prefix !== undefined && !fs.existsSync(path.join(dir, namespaceFile))) {
    const item = draft(ids, 'new', 'namespace-file', namespaceFile, {
      why: `the FQNs of the converted classes are built from the namespace ${prefix} (@Fqn(FQN), FQN.of('Name')), never typed by hand`,
    });
    drafts.push(item);
    texts.set(
      namespaceFile,
      `${convertMarkers.note(item.id, 'new', 'namespace-file', item.fields)}\n${appTemplates.fileOf(
        projectLayout.current.namespace,
        { __NAMESPACE_ARG__: `'${prefix}'` },
      )}`,
    );
  }
  if (Object.keys(deps).includes(NEST.config) && !hasRecord('env-keys')) {
    const env = ENV_FILES.find((f) => fs.existsSync(path.join(dir, f)));
    const read = [...configFacts.classes.values()].flatMap((c) =>
      c.fields.map((f) => `${f.key} → ${c.name}.${f.name}`),
    );
    const fields = {
      ...(read.length === 0 ? {} : { to: read.join(', ') }),
      deploy:
        'the keys keep their names; each one is read by a field of a @Config section in src/config/ (leyyo g config <Name> for the keys the converter did not see), and a missing required key now stops the start: check that every environment sets them',
    };
    if (env !== undefined) {
      // The item is always there; a file that has an env-keys marker already (a record that
      // was removed, a copied file) keeps it and gets no second one (cli-546).
      const text = fs.readFileSync(path.join(dir, env), 'utf8');
      const item = draft(ids, 'config', 'env-keys', env, fields);
      drafts.push(item);
      if (/^# leyyo-convert#\d+:config env-keys\b/m.test(text)) {
        item.isMarked = false;
        item.line = 1;
      } else {
        texts.set(
          env,
          `${convertMarkers.note(item.id, 'config', 'env-keys', fields, undefined, '#')}\n${text}`,
        );
      }
    } else {
      const item = draft(ids, 'config', 'env-keys', 'package.json', fields);
      item.isMarked = false;
      drafts.push(item);
    }
  }
  if (typesTarget !== undefined && typesMoves.length > 0) {
    texts.set(
      relative(dir, path.join(typesTarget.dir, 'src', 'index.ts')),
      typesIndex(typesTarget, typesMoves),
    );
  }
  drafts.push(...graphqlSchemaTest(dir, known, ids, texts, hasRecord('graphql-schema'), isWrite));
  if (channels.size > 0 && !hasRecord('pubsub-connection')) {
    const item = draft(ids, 'config', 'pubsub-connection', 'package.json', {
      problem: `the PubSub of NestJS is the main connection of @leyyo/pubsub (pubsubs.get()); its triggers are channels now: ${[
        ...channels,
      ]
        .map(([t, c]) => `${t} → ${c}`)
        .join(', ')}`,
      fix: 'configure a driver at bootstrap: PubsubRedis.configure(PUBSUB_REDIS_CONFIG) of @leyyo/pubsub-redis (several pods), PubsubNats or PubsubPostgres; PubsubMemory of @leyyo/pubsub/testing keeps the one-process PubSub of NestJS',
      deploy: 'the PUBSUB_{DRIVER}_* keys of the chosen driver in every environment',
    });
    item.isMarked = false;
    drafts.push(item);
  }
  // A PubSub package of NestJS goes once no file imports it any more.
  const pubsubLeft = Object.keys(deps).filter(
    (d) =>
      d in PUBSUB_MODULES &&
      project.getSourceFiles().some((sf) => sf.getFullText().includes(`'${d}'`)),
  );
  const remove = Object.keys(deps)
    .filter(
      (d) => isNestModule(d) || d === 'rxjs' || (d in PUBSUB_MODULES && !pubsubLeft.includes(d)),
    )
    .sort();
  let toolchain: ToolchainPlan | undefined;
  const pkgText = packageText(
    pkgFile,
    remove,
    typesMoves.length === 0 ? undefined : typesTarget,
    (json) => {
      if (!isWorkspace) {
        toolchain = nestToolchain.plan(dir, json, {
          // A dry run writes nothing, so it asks the registry for nothing.
          shell: isWrite ? shell : undefined,
        });
      }
    },
  );
  if (pkgText !== undefined) {
    texts.set('package.json', pkgText);
  }
  if (toolchain !== undefined) {
    drafts.push(...toolchainItems(toolchain, ids, texts, hasRecord('toolchain')));
  }
  if (remove.length > 0 && !hasRecord('packages')) {
    const item = draft(ids, 'config', 'packages', 'package.json', {
      problem: `removed from package.json: ${remove.join(', ')}${pkg.type === 'module' ? '' : '; "type": "module" set'}${typesMoves.length === 0 || typesTarget === undefined ? '' : `; ${typesTarget.name} added`}`,
      fix: [
        ...(add.size === 0 ? [] : [`leyyo add ${[...add].sort().join(' ')}`]),
        'npm install',
      ].join('; '),
      deploy: 'the image installs the new packages; nothing of NestJS is left at runtime',
    });
    item.isMarked = false;
    drafts.push(item);
  }
  drafts.push(...outsideImports(dir, project, moves, ids));
  const items = drafts.map((d) => itemOf(d, texts));
  // A replaced note merged into the one of an earlier run keeps its id and its changes.
  const again = new Map((before?.items ?? []).map((i) => [i.id, i]));
  const merged = items.map((i) => {
    const old = again.get(i.id);
    return old === undefined
      ? i
      : { ...i, changes: [...(old.changes ?? []), ...(i.changes ?? [])] };
  });
  items.splice(0, items.length, ...merged);
  const record: ConvertRecord = {
    version: 1,
    source: 'nest',
    items: [...(before?.items ?? []).filter((i) => !items.some((n) => n.id === i.id)), ...items],
  };
  const changed: string[] = [];
  for (const [rel, text] of texts) {
    const sf = project.getSourceFile(path.join(dir, rel));
    const old = sf === undefined ? readOr(path.join(dir, rel)) : originals.get(sf)?.text;
    const moved = moves.some((m) => m.to === rel);
    if (text !== old || moved) {
      changed.push(rel);
    }
  }
  changed.push(...deleted);
  const written: string[] = [];
  const done: ConvertMove[] = [];
  if (isWrite) {
    const isGit = isGitRepo(shell, dir);
    for (const m of moves) {
      done.push({ from: m.from, to: m.to, isGit: moveFile(shell, dir, m.from, m.to, isGit) });
    }
    for (const rel of changed) {
      const text = texts.get(rel);
      if (text !== undefined) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
        written.push(path.join(dir, rel));
      }
    }
    for (const rel of deleted) {
      fs.rmSync(path.join(dir, rel), { force: true });
    }
    if (formatWritten(shell, dir, written)) {
      // Prettier moved lines: the lines of the markers are read again.
      for (const item of items) {
        if (item.isMarked !== false) {
          const text = readOr(path.join(dir, item.file)) ?? '';
          const line = convertMarkers.parse(text, item.file).find((m) => m.id === item.id)?.line;
          if (line !== undefined) {
            (item as { line: number }).line = line;
          }
        }
      }
    }
    if (items.length > 0 || before === undefined) {
      written.push(...writeConvertRecord(dir, record));
    }
  } else {
    done.push(...moves.map((m) => ({ from: m.from, to: m.to, isGit: false })));
  }
  return {
    dir,
    isWrite,
    prefix,
    record,
    items,
    changed: changed.sort(),
    moves: done,
    deleted,
    written,
    dependencies: { remove, add: [...add].sort() },
  };
}

function draft(
  ids: { next(): number },
  kind: DraftItem['kind'],
  reason: DraftItem['reason'],
  file: string,
  fields: DraftItem['fields'],
): DraftItem {
  return { id: ids.next(), kind, reason, file, fields };
}

/** The item of a draft, with the line of its marker read from the text of its file. */
function itemOf(d: DraftItem, texts: ReadonlyMap<string, string>): ConvertItem {
  let line = d.line ?? 0;
  if (d.isMarked !== false) {
    const text = texts.get(d.file) ?? '';
    line = convertMarkers.parse(text, d.file).find((m) => m.id === d.id)?.line ?? 0;
  }
  return {
    id: d.id,
    kind: d.kind,
    ...(d.reason === undefined ? {} : { reason: d.reason }),
    file: d.file,
    line,
    ...(d.isMarked === false ? { isMarked: false as const } : {}),
    ...(d.summary === undefined ? {} : { summary: d.summary }),
    ...(d.changes === undefined ? {} : { changes: d.changes }),
    ...d.fields,
  };
}

/** A moved file: its old and new path (relative) and the name its class had. */
interface PlannedMove {
  readonly from: string;
  readonly to: string;
  readonly was: string | undefined;
  /** The reason of its `moved` note: `exception-file` by default. */
  readonly reason?: 'types-file';
}

/**
 * Renames the own exceptions of the project (`BikeTakenException extends ConflictException`) to
 * `...Error` and moves their files (`bike-taken.exception.ts` → `bike-taken.error.ts`) with
 * ts-morph, which rewrites every import of the project; in memory, written later.
 */
function moveExceptions(dir: string, sources: readonly SourceFile[]): PlannedMove[] {
  const moves: PlannedMove[] = [];
  const names = new Set(sources.flatMap((s) => s.getClasses().map((c) => c.getName() ?? '')));
  for (const sf of sources) {
    const nestImports = new Map<string, string>();
    for (const decl of sf.getImportDeclarations()) {
      if (isNestModule(decl.getModuleSpecifierValue())) {
        for (const n of decl.getNamedImports()) {
          nestImports.set(n.getAliasNode()?.getText() ?? n.getName(), n.getName());
        }
      }
    }
    let was: string | undefined;
    for (const cls of sf.getClasses()) {
      const name = cls.getName();
      const base = nestImports.get(cls.getExtends()?.getExpression().getText() ?? '');
      const isError =
        base !== undefined &&
        (base in EXCEPTIONS || (base === 'HttpException' && httpSuperCall(cls) !== undefined));
      if (name === undefined || !isError) {
        continue;
      }
      if (name.endsWith('Exception')) {
        const renamed = `${name.slice(0, -'Exception'.length)}Error`;
        if (!names.has(renamed)) {
          cls.rename(renamed);
          names.add(renamed);
          was = name;
        }
      }
    }
    const from = sf.getFilePath();
    if (
      from.endsWith('.exception.ts') &&
      sf.getClasses().some((c) => c.getName()?.endsWith('Error'))
    ) {
      const to = from.replace(/\.exception\.ts$/, '.error.ts');
      if (sf.getProject().getSourceFile(to) === undefined && !fs.existsSync(to)) {
        sf.move(to);
        moves.push({ from: relative(dir, from), to: relative(dir, to), was });
      }
    }
  }
  return moves;
}

/**
 * The `registerAs` files a config section replaces as a whole (it is in `src/config/` and holds
 * nothing else); a section of a file with more in it is dropped, its `registerAs` stays.
 */
function configFiles(dir: string, project: Project, facts: ConfigFacts): Set<string> {
  const whole = new Set<string>();
  for (const [name, cls] of facts.classes) {
    if (cls.from === undefined || cls.from !== cls.file) {
      continue;
    }
    const sf = project.getSourceFile(path.join(dir, cls.from));
    const others = sf
      ?.getStatements()
      .filter((s) => !Node.isImportDeclaration(s) && !s.getText().includes('registerAs('));
    if (others === undefined || others.length > 0) {
      facts.classes.delete(name);
      for (const [key, at] of facts.keys) {
        if (at.cls === name) {
          facts.keys.delete(key);
        }
      }
      for (const [local, at] of facts.registered) {
        if (at === name) {
          facts.registered.delete(local);
        }
      }
      continue;
    }
    whole.add(cls.from);
  }
  return whole;
}

/**
 * The test of the GraphQL schema: the schema of the converted resolvers against the SDL file
 * NestJS wrote (`autoSchemaFile`), both ways, so no field is added, removed or retyped. Without
 * such a file a `review` item asks for one.
 */
function graphqlSchemaTest(
  dir: string,
  known: { resolvers: ReadonlySet<string>; schemaFile: string | undefined },
  ids: { next(): number },
  texts: Map<string, string>,
  isDone: boolean,
  isWrite: boolean,
): DraftItem[] {
  if (known.resolvers.size === 0 || isDone) {
    return [];
  }
  const sdl = known.schemaFile === undefined ? undefined : path.join(dir, known.schemaFile);
  if (sdl === undefined || !fs.existsSync(sdl)) {
    const item = draft(ids, 'review', 'graphql-schema', 'package.json', {
      why: `the schema NestJS writes is not in a file${known.schemaFile === undefined ? '' : ` (${known.schemaFile} is missing)`}: start the NestJS application once with autoSchemaFile: 'schema.gql' before the conversion and run leyyo convert nest again, so a test compares it with the schema of the converted resolvers`,
    });
    item.isMarked = false;
    return [item];
  }
  const file = 'test/graphql-schema.test.ts';
  if (fs.existsSync(path.join(dir, file))) {
    return [];
  }
  const testDir = path.join(dir, 'test');
  const drafted = [...texts]
    .filter(([f]) => f.endsWith('.test.ts'))
    .map(([f, content]) => ({ file: path.join(dir, f), content }));
  const [testId = ''] = testIds.take(dir, 1, { drafted, isDryRun: !isWrite });
  const item = draft(ids, 'new', 'graphql-schema', file, {
    why: `the schema of the converted resolvers must equal ${known.schemaFile ?? ''}, the one NestJS wrote: its clients must not break`,
  });
  const spec = (abs: string): string => {
    const rel = path.relative(testDir, abs).split(path.sep).join('/');
    return rel.startsWith('.') ? rel : `./${rel}`;
  };
  texts.set(
    file,
    schemaTestText(
      testId,
      spec(sdl),
      [...known.resolvers].map(spec),
      convertMarkers.note(item.id, 'new', 'graphql-schema', item.fields),
    ),
  );
  return [item];
}

/**
 * package.json without the packages of NestJS, with `"type": "module"` and the types package
 * the DTOs moved to; `undefined` when nothing changes. The indentation of the file is kept.
 */
function packageText(
  file: string,
  remove: readonly string[],
  types: TypesTarget | undefined,
  edit: (pkg: Record<string, unknown>) => void,
): string | undefined {
  const old = fs.readFileSync(file, 'utf8');
  const pkg = JSON.parse(old) as Record<string, unknown>;
  edit(pkg);
  const indent = /^(\s+)"/m.exec(old)?.[1] ?? '  ';
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const deps = pkg[section] as Record<string, string> | undefined;
    if (deps === undefined) {
      continue;
    }
    for (const name of remove) {
      Reflect.deleteProperty(deps, name);
    }
    if (Object.keys(deps).length === 0) {
      Reflect.deleteProperty(pkg, section);
    }
  }
  if (types !== undefined) {
    const deps = (pkg['dependencies'] ?? {}) as Record<string, string>;
    deps[types.name] ??= types.version === undefined ? '*' : `^${types.version}`;
    pkg['dependencies'] = deps;
  }
  const text = `${JSON.stringify({ ...pkg, ...(pkg['type'] === undefined ? { type: 'module' } : {}) }, null, indent)}\n`;
  return text === old ? undefined : text;
}

/**
 * Runs the Prettier of the project (its `node_modules/.bin/prettier`, or the one of its monorepo)
 * over the written TypeScript files; whether it ran.
 */
function formatWritten(shell: Shell, dir: string, written: readonly string[]): boolean {
  const files = written.filter((f) => f.endsWith('.ts'));
  if (files.length === 0) {
    return false;
  }
  for (let at = path.resolve(dir); at !== path.dirname(at); at = path.dirname(at)) {
    const bin = path.join(at, 'node_modules', '.bin', 'prettier');
    if (fs.existsSync(bin)) {
      try {
        shell.capture(bin, ['--write', ...files], dir);
        return true;
      } catch {
        // A file Prettier cannot parse stays as written; the developer sees it in tsc.
        return false;
      }
    }
  }
  return false;
}

/** Whether `dir` is inside a git repository. */
function isGitRepo(shell: Shell, dir: string): boolean {
  try {
    return shell.capture('git', ['rev-parse', '--is-inside-work-tree'], dir) === 'true';
  } catch {
    return false;
  }
}

/** Moves a file with `git mv` in a git repository (its history follows), else renames it. */
function moveFile(shell: Shell, dir: string, from: string, to: string, isGit: boolean): boolean {
  fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
  if (isGit) {
    try {
      shell.capture('git', ['mv', from, to], dir);
      return true;
    } catch {
      // Not tracked yet: a plain rename.
    }
  }
  fs.renameSync(path.join(dir, from), path.join(dir, to));
  return false;
}

/**
 * The imports of moved files in files outside the converted sources (scripts, other folders),
 * which ts-morph did not rewrite: one `manual` item each, without a marker.
 */
function outsideImports(
  dir: string,
  project: Project,
  moves: readonly PlannedMove[],
  ids: { next(): number },
): DraftItem[] {
  if (moves.length === 0) {
    return [];
  }
  const found: DraftItem[] = [];
  for (const rel of convertMarkers.files(dir)) {
    if (!/\.[cm]?[jt]sx?$/.test(rel) || project.getSourceFile(path.join(dir, rel)) !== undefined) {
      continue;
    }
    const text = fs.readFileSync(path.join(dir, rel), 'utf8');
    for (const m of moves) {
      const old = path.basename(m.from).replace(/\.ts$/, '');
      const at = text.indexOf(old);
      if (at === -1) {
        continue;
      }
      const item = draft(ids, 'manual', 'outside-import', rel, {
        problem: `imports ${old}, moved to ${m.to}; the converter does not rewrite files outside src and test`,
        fix: `import ${path.basename(m.to)} instead`,
        was: old,
      });
      item.isMarked = false;
      item.line = text.slice(0, at).split('\n').length;
      found.push(item);
    }
  }
  return found;
}

/** The FQN prefix of a package name: `@velo/bike-catalog` → `velo.bikecatalog`. */
function prefixOf(name: string | undefined): string | undefined {
  if (name === undefined) {
    return undefined;
  }
  const prefix = name
    .toLowerCase()
    .replace(/^@/, '')
    .split('/')
    .map((s) => s.replace(/[^a-z0-9]/g, ''))
    .filter((s) => s !== '')
    .join('.');
  return prefix === '' ? undefined : prefix;
}

/** What is known of the project before any file is converted. */
function factsOf(
  files: readonly SourceFile[],
  prefix: string | undefined,
  configKeys: ConfigKeys,
): {
  dtos: Set<string>;
  enums: Set<string>;
  usedEnums: Set<string>;
  entry: string | undefined;
  moduleFiles: Set<string>;
  pipeline: Map<string, PipelineKind>;
  checks: Set<string>;
  tokens: Map<string, TokenFact>;
  idTokens: Map<string, TokenFact>;
  exposed: Set<string>;
  unions: Map<string, string[]>;
  resolvers: Set<string>;
  schemaFile: string | undefined;
} {
  const exposed = new Set<string>();
  const unions = new Map<string, string[]>();
  const resolvers = new Set<string>();
  let schemaFile: string | undefined;
  const pipeline = new Map<string, PipelineKind>();
  const checks = new Set<string>();
  const planned = new Set<string>();
  const differing = new Set<string>();
  const tokens = new Map<string, TokenFact>();
  const idTokens = new Map<string, TokenFact>();
  // The constants a key may be: `export const TIME_ZONE = 'TIME_ZONE'` or `Symbol('...')`.
  const keyConsts = new Map<string, string>();
  for (const sf of files) {
    for (const v of sf.getVariableDeclarations()) {
      const init = v.getInitializer();
      if (
        init !== undefined &&
        (Node.isStringLiteral(init) ||
          (Node.isCallExpression(init) && init.getExpression().getText() === 'Symbol'))
      ) {
        keyConsts.set(v.getName(), sf.getFilePath());
      }
    }
  }
  const keyOf = (node: Node | undefined, type: string | undefined): void => {
    if (node === undefined) {
      return;
    }
    let fact: TokenFact | undefined;
    if (Node.isStringLiteral(node)) {
      const key = node.getLiteralText();
      fact = tokens.get(key) ?? tokenOf(key, prefix);
      if (fact !== undefined) {
        tokens.set(key, fact);
      }
    } else if (Node.isIdentifier(node) && keyConsts.has(node.getText())) {
      const name = node.getText();
      const made = idTokens.get(name) ?? tokenOf(name, prefix);
      fact = made === undefined ? undefined : { ...made, name };
      if (fact !== undefined) {
        idTokens.set(name, fact);
      }
    }
    if (fact?.type === 'unknown' && type !== undefined) {
      fact.type = type;
    }
  };
  const dtos = new Set<string>();
  const enums = new Set<string>();
  const usedEnums = new Set<string>();
  const moduleFiles = new Set<string>();
  let entry: string | undefined;
  for (const sf of files) {
    const imports = new Map<string, string>();
    for (const decl of sf.getImportDeclarations()) {
      for (const named of decl.getNamedImports()) {
        imports.set(
          named.getAliasNode()?.getText() ?? named.getName(),
          decl.getModuleSpecifierValue(),
        );
      }
    }
    if (entry === undefined && sf.getFullText().includes('NestFactory.create')) {
      entry = sf.getFilePath();
    }
    const isValidation = (name: string): boolean => {
      const module = imports.get(name);
      return (
        module === NEST.validator ||
        module === NEST.transformer ||
        (module === NEST.swagger && name.startsWith('ApiProperty'))
      );
    };
    for (const e of sf.getEnums()) {
      enums.add(e.getName());
    }
    const nestName = (local: string): string | undefined => {
      const module = imports.get(local);
      if (module === undefined || !isNestModule(module)) {
        return undefined;
      }
      const decl = sf.getImportDeclaration((d) => d.getModuleSpecifierValue() === module);
      const named = decl
        ?.getNamedImports()
        .find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === local);
      return named?.getName();
    };
    for (const cls of sf.getClasses()) {
      const name = cls.getName();
      for (const i of cls.getImplements()) {
        const face = nestName(i.getExpression().getText());
        if (name !== undefined && face !== undefined) {
          const plan = pipelinePlan(
            cls,
            face,
            `'${name}'`,
            (n) => nestName(n) !== undefined,
            configKeys,
          );
          const kind = 'kind' in plan ? plan.kind : undefined;
          if (kind === 'check') {
            checks.add(classKey(sf.getFilePath(), name));
          }
          // A name is told by its uses alone (`@UseGuards(AuthGuard)`), so classes of one name that
          // become different things leave the uses of all of them as they are.
          if (planned.has(name) && pipeline.get(name) !== kind) {
            differing.add(name);
          }
          planned.add(name);
          if (kind !== undefined) {
            pipeline.set(name, kind);
          }
        }
      }
      if (
        cls
          .getDecorators()
          .some((d) => d.getName() === 'Module' && imports.get('Module') === NEST.common)
      ) {
        moduleFiles.add(sf.getFilePath());
      }
      if (name === undefined) {
        continue;
      }
      const base = cls.getExtends()?.getExpression();
      const isMapped =
        base !== undefined &&
        Node.isCallExpression(base) &&
        MAPPED_TYPES.has(base.getExpression().getText());
      if (
        isMapped ||
        cls.getProperties().some((p) => p.getDecorators().some((d) => isValidation(d.getName())))
      ) {
        dtos.add(name);
      }
      for (const p of cls.getProperties()) {
        for (const d of p.getDecorators()) {
          const arg = d.getArguments()[0];
          if (
            d.getName() === 'IsEnum' &&
            imports.get('IsEnum') === NEST.validator &&
            arg !== undefined &&
            Node.isIdentifier(arg)
          ) {
            usedEnums.add(arg.getText());
          }
        }
      }
    }
    // GraphQL: the types (DTOs), the resolvers, the unions and the schema file NestJS writes.
    for (const cls of sf.getClasses()) {
      const names = cls
        .getDecorators()
        .map((d) => (imports.get(d.getName()) === NEST.graphql ? d.getName() : ''));
      if (names.some((n) => GRAPHQL_TYPES.has(n)) && cls.getName() !== undefined) {
        dtos.add(cls.getName() ?? '');
      }
      if (names.includes('Resolver')) {
        resolvers.add(sf.getFilePath());
      }
    }
    for (const v of sf.getVariableDeclarations()) {
      const init = v.getInitializer();
      if (
        init === undefined ||
        !Node.isCallExpression(init) ||
        nestName(init.getExpression().getText()) !== 'createUnionType'
      ) {
        continue;
      }
      const [options] = init.getArguments();
      const types =
        options !== undefined && Node.isObjectLiteralExpression(options)
          ? options.getProperty('types')
          : undefined;
      const list =
        types !== undefined && Node.isPropertyAssignment(types)
          ? types.getInitializer()?.getText()
          : undefined;
      const members = /\[([^\]]*)\]/
        .exec(list ?? '')?.[1]
        ?.split(',')
        .map((m) => m.trim())
        .filter((m) => /^\w+$/.test(m));
      if (members !== undefined && members.length > 0) {
        unions.set(v.getName(), members);
      }
    }
    const schema =
      /autoSchemaFile\s*:\s*(?:join\([^)]*?['"]([^'"]+\.(?:gql|graphql))['"]\s*\)|['"]([^'"]+)['"])/.exec(
        sf.getFullText(),
      );
    if (schema !== null) {
      schemaFile = (schema[1] ?? schema[2] ?? '').replace(/^\.\//, '');
    }
    // The keys of injections and of providers.
    for (const p of sf.getDescendantsOfKind(SyntaxKind.Parameter)) {
      for (const d of p.getDecorators()) {
        if (nestName(d.getName()) === 'Inject') {
          keyOf(d.getArguments()[0], p.getTypeNode()?.getText());
        }
      }
    }
    for (const o of sf.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
      const provide = o.getProperty('provide');
      if (provide === undefined || !Node.isPropertyAssignment(provide)) {
        continue;
      }
      const value = o.getProperty('useValue');
      const valueText =
        value !== undefined && Node.isPropertyAssignment(value)
          ? value.getInitializer()?.getText()
          : undefined;
      keyOf(
        provide.getInitializer(),
        valueText === undefined ? undefined : literalTypeOf(valueText),
      );
    }
    // The types of whole route inputs (`@Body() dto: CreateBikeDto`) are DTOs too.
    for (const p of sf.getDescendantsOfKind(SyntaxKind.Parameter)) {
      const d = p.getDecorators()[0];
      const type = p.getTypeNode()?.getText();
      if (
        d !== undefined &&
        ['Body', 'Query'].includes(d.getName()) &&
        d.getArguments().length === 0 &&
        type !== undefined &&
        /^\w+$/.test(type)
      ) {
        dtos.add(type);
        exposed.add(type);
      }
    }
    // The answers of the routes.
    for (const m of sf.getDescendantsOfKind(SyntaxKind.MethodDeclaration)) {
      const isRoute = m
        .getDecorators()
        .some((d) =>
          ['Get', 'Post', 'Put', 'Patch', 'Delete'].includes(nestName(d.getName()) ?? ''),
        );
      const ret = m.getReturnTypeNode()?.getText() ?? '';
      const inner = /^(?:Promise|Observable)<(.+)>$/.exec(ret)?.[1] ?? ret;
      const name = /^(\w+)(?:\[\])?$/.exec(inner)?.[1];
      if (isRoute && name !== undefined) {
        exposed.add(name);
      }
    }
  }
  for (const name of differing) {
    pipeline.delete(name);
  }
  return {
    dtos,
    enums,
    usedEnums,
    entry,
    moduleFiles,
    pipeline,
    checks,
    tokens,
    idTokens,
    exposed,
    unions,
    resolvers,
    schemaFile,
  };
}

/** tsconfig.json without the options of legacy decorators; `undefined` when it has none. */
function tsconfigOf(dir: string): { text: string; line: number } | undefined {
  const file = path.join(dir, 'tsconfig.json');
  if (!fs.existsSync(file)) {
    return undefined;
  }
  const text = fs.readFileSync(file, 'utf8');
  const pattern =
    /^[ \t]*"(?:experimentalDecorators|emitDecoratorMetadata)"\s*:\s*\w+,?[ \t]*\r?\n/gm;
  const first = pattern.exec(text);
  if (first === null) {
    return undefined;
  }
  const line = text.slice(0, first.index).split('\n').length;
  return { text: text.replace(pattern, ''), line };
}

/**
 * The items of the toolchain of `leyyo new` (cli-540): the replaced tsconfig.json, one `new
 * toolchain` note on package.json with the files, scripts and dev dependencies, and a review of
 * what the old toolchain leaves (an ESLint config no longer read, path aliases); its files go
 * into `texts`.
 */
function toolchainItems(
  plan: ToolchainPlan,
  ids: { next(): number },
  texts: Map<string, string>,
  isDone: boolean,
): DraftItem[] {
  const items: DraftItem[] = [];
  for (const [rel, text] of plan.texts) {
    texts.set(rel, text);
  }
  const tsconfig = plan.texts.get('tsconfig.json');
  if (tsconfig !== undefined) {
    const item = draft(ids, 'replaced', undefined, 'tsconfig.json', {});
    item.isMarked = false;
    item.line = 1;
    item.summary = `the tsconfig.json of leyyo new: ES modules (module nodenext), TC39 decorators transformed (target ES2025), no experimentalDecorators or emitDecoratorMetadata${plan.kept.length === 0 ? '' : `; kept from the old one: ${plan.kept.join(', ')}`}`;
    items.push(item);
  }
  const files = [...plan.texts.keys()].filter((f) => f !== 'tsconfig.json');
  if (
    !isDone &&
    (files.length > 0 || plan.scripts.set.length > 0 || plan.devDependencies.set.length > 0)
  ) {
    const removed = [
      ...plan.scripts.removed.map((s) => `script ${s}`),
      ...plan.devDependencies.removed,
    ];
    const item = draft(ids, 'new', 'toolchain', 'package.json', {
      why: `the toolchain of leyyo new: ${files.join(', ') || 'no file'}; scripts ${plan.scripts.set.join(', ') || 'kept'}; dev dependencies ${plan.devDependencies.set.join(', ') || 'kept'}${removed.length === 0 ? '' : `; removed: ${removed.join(', ')}`}. npm run dev starts the application (tsx runs the TC39 decorators), npm run check type-checks, lints, formats and tests it`,
    });
    item.isMarked = false;
    items.push(item);
  }
  if (!isDone && plan.oldEslint.length > 0) {
    const item = draft(ids, 'review', 'eslint-config', plan.oldEslint[0] ?? 'package.json', {
      why: `ESLint reads eslint.config.js of leyyo new first; ${plan.oldEslint.join(', ')} ${plan.oldEslint.length === 1 ? 'is' : 'are'} no longer read: move your own rules into eslint.config.js and delete ${plan.oldEslint.length === 1 ? 'it' : 'them'}`,
    });
    item.isMarked = false;
    items.push(item);
  }
  if (!isDone && plan.hasPaths) {
    const item = draft(ids, 'review', 'tsconfig-paths', 'tsconfig.json', {
      why: 'the paths and baseUrl of the old tsconfig.json are not carried: Node.js runs no path aliases; use relative imports or the imports field of package.json (#src/*)',
    });
    item.isMarked = false;
    items.push(item);
  }
  return items;
}

function readOr(file: string): string | undefined {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
}

function relative(dir: string, file: string): string {
  return path.relative(dir, file).split(path.sep).join('/');
}

/** The import specifier of `target` from `from`, both relative to the project. */
function specOf(from: string, target: string): string {
  const spec = path.posix.relative(path.posix.dirname(from), target);
  return spec.startsWith('.') ? spec : `./${spec}`;
}

/**
 * The report as text: a line on the run (dry or written, the counts, the files), the FQN
 * prefix, the moves, then `leyyo-convert.md` as it is (or would be) written.
 */
export function renderConvertReport(report: ConvertReport): string {
  const mode = report.isWrite ? 'written' : 'dry run, nothing written';
  const open = report.items.filter((i) => isOpen(i) && !NOTE_KINDS.has(i.kind)).length;
  const lines = [
    `leyyo convert nest (${mode}): ${String(report.items.length)} new item(s), ${String(open)} open; ${String(report.changed.length)} file(s) change`,
    `FQN prefix: ${report.prefix ?? '(none: give one with --fqn <prefix>)'}`,
  ];
  for (const m of report.moves) {
    lines.push(`moved: ${m.from} -> ${m.to}${m.isGit ? ' (git mv)' : ''}`);
  }
  for (const d of report.deleted) {
    lines.push(`deleted: ${d} (its content moved to the entry point)`);
  }
  lines.push(
    `Next: grep -rn "${CONVERT_TAG}" . ; leyyo doctor checks the markers; leyyo convert clear removes the notes once the work is done.`,
    '',
    renderConvertRecord(report.record),
  );
  return lines.join('\n');
}
