import fs from 'node:fs';
import path from 'node:path';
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
import { NestFile, type ConvertFacts, type DraftItem, type ModuleBlock } from './nest-file.ts';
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
  const known = factsOf(sources);
  const facts: ConvertFacts = {
    prefix,
    ...known,
    ids,
    moduleBlocks: [] as ModuleBlock[],
    moves: new Map(
      moves.map((m) => [
        path.join(dir, m.to),
        m.was === undefined ? { from: m.from } : { from: m.from, was: m.was },
      ]),
    ),
  };
  const drafts: DraftItem[] = [];
  const texts = new Map<string, string>();
  const deleted: string[] = [];
  const add = new Set<string>();
  const order = (sf: SourceFile): number =>
    known.moduleFiles.has(sf.getFilePath()) ? 0 : sf.getFilePath() === known.entry ? 2 : 1;
  for (const sf of [...sources].sort((a, b) => order(a) - order(b))) {
    const rel = relative(dir, sf.getFilePath());
    const file = new NestFile(sf, rel, facts);
    if (
      !file.isNest &&
      !sf.getFullText().includes('NestFactory') &&
      !file.hasEnumToRegister &&
      !facts.moves.has(sf.getFilePath())
    ) {
      continue;
    }
    const after = file.run();
    drafts.push(...file.items);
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
  const tsconfig = tsconfigOf(dir);
  if (tsconfig !== undefined) {
    const item = draft(ids, 'replaced', undefined, 'tsconfig.json', {});
    item.isMarked = false;
    item.line = tsconfig.line;
    item.summary = 'experimentalDecorators and emitDecoratorMetadata removed: TC39 decorators';
    drafts.push(item);
    texts.set('tsconfig.json', tsconfig.text);
  }
  const hasRecord = (reason: string): boolean =>
    before?.items.some((i) => i.reason === reason) === true;
  if (Object.keys(deps).includes(NEST.config) && !hasRecord('env-keys')) {
    const env = ENV_FILES.find((f) => fs.existsSync(path.join(dir, f)));
    const fields = {
      deploy:
        'the keys keep their names; each one is read by a field of a @Config DTO in src/config/ (leyyo g config <Name>), and a missing required key now stops the start: check that every environment sets them',
    };
    if (env !== undefined) {
      const text = fs.readFileSync(path.join(dir, env), 'utf8');
      if (!text.includes(CONVERT_TAG)) {
        const item = draft(ids, 'config', 'env-keys', env, fields);
        drafts.push(item);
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
  const remove = Object.keys(deps)
    .filter((d) => isNestModule(d) || d === 'rxjs')
    .sort();
  if (remove.length > 0 && !hasRecord('packages')) {
    const item = draft(ids, 'config', 'packages', 'package.json', {
      fix: [
        `npm rm ${remove.join(' ')}`,
        ...(add.size === 0 ? [] : [`leyyo add ${[...add].sort().join(' ')}`]),
        ...(pkg.type === 'module' ? [] : ['set "type": "module"']),
      ].join('; '),
      deploy: 'the image installs the new packages; nothing of NestJS is left at runtime',
    });
    item.isMarked = false;
    drafts.push(item);
  }
  drafts.push(...outsideImports(dir, project, moves, ids));
  const items = drafts.map((d) => itemOf(d, texts));
  const record: ConvertRecord = {
    version: 1,
    source: 'nest',
    items: [...(before?.items ?? []), ...items],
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
        fs.writeFileSync(path.join(dir, rel), text);
        written.push(path.join(dir, rel));
      }
    }
    for (const rel of deleted) {
      fs.rmSync(path.join(dir, rel), { force: true });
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
      if (name === undefined || base === undefined || !(base in EXCEPTIONS)) {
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
function factsOf(files: readonly SourceFile[]): {
  dtos: Set<string>;
  enums: Set<string>;
  usedEnums: Set<string>;
  entry: string | undefined;
  moduleFiles: Set<string>;
} {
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
    for (const cls of sf.getClasses()) {
      const name = cls.getName();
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
      }
    }
  }
  return { dtos, enums, usedEnums, entry, moduleFiles };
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

function readOr(file: string): string | undefined {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
}

function relative(dir: string, file: string): string {
  return path.relative(dir, file).split(path.sep).join('/');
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
