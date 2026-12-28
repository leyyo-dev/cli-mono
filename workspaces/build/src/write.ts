import fs from 'node:fs';
import path from 'node:path';
import { config, namespaceTool } from '@leyyo/core';
import {
  MANIFEST_FILE,
  manifestSummaries,
  packageNamespace,
  projectFiles,
  scanPackage,
  sinceLedger,
  SUMMARY_FILE,
  unfilledFields,
  type Manifest,
} from '@leyyo/cli-manifest';
import { bundleAssets } from './bundle-assets.ts';
import { BuildConfig } from './config/build.config.ts';
import { deprecationWarnings } from './deprecation-warnings.ts';
import { limitWarnings } from './limit-warnings.ts';
import { llmsDoc } from './llms.ts';
import { packageCoverage } from './package-coverage.ts';
import { LISTS_START, readmeLists } from './readme-lists.ts';
import { removedLedger, type RemovedLedgerResult } from './removed-ledger.ts';
import { packageSbom } from './sbom.ts';
import { graphqlSchema } from './schema.ts';

/**
 * Writes the manifest of the package in `dir` to `dist/leyyo.manifest.json`, with the `since` of
 * its objects from its ledger `leyyo.since.json` (`sinceLedger`, common-1296), its summary to
 * `dist/leyyo.summary.json` (`manifestSummaries`: `version`, `package`, `namespace` and `project`
 * of that manifest, what a running service reads at its start), its `llms.md` next
 * to it (`dist/llms.md`, cli-416), updates its ledger of removed objects (`leyyo.removed.json` and
 * its copy in `dist/`, `removedLedger`) and writes the shipped `dist/assets/leyyo/types.json`
 * without indentation; answers the manifest file.
 */
export function writeManifest(dir: string): string {
  return writeAll(dir, scanPackage(dir)).file;
}

/** What the manifest is written from: the sources of a package, read once. */
export type ScannedPackage = ReturnType<typeof scanPackage>;

/** `writeManifest`, answering the result of the ledger too. */
function writeAll(
  dir: string,
  scanned: ScannedPackage,
): {
  file: string;
  manifest: Manifest;
  ledger: RemovedLedgerResult;
} {
  const file = path.join(dir, MANIFEST_FILE);
  const { objects } = scanned;
  // The versions that first defined its objects (common-1296), from the committed ledger.
  const since = sinceLedger.update(dir, scanned.manifest, objects);
  const manifest: Manifest =
    Object.keys(since).length === 0 ? scanned.manifest : { ...scanned.manifest, since };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  // The summary is derived from the manifest just written, never the other way.
  manifestSummaries.write(dir, manifest);
  llmsDoc.write(dir, manifest);
  const ledger = removedLedger.update(dir, manifest, objects);
  compactTypes(dir);
  return { file, manifest, ledger };
}

/** The copy of `types.json` the package ships, read by `@leyyo/core` when the application starts. */
const DIST_TYPES_FILE = 'dist/assets/leyyo/types.json';

/**
 * Rewrites the shipped `types.json` without indentation: the application reads it at every start,
 * and the indentation is about 40 % of it. The committed `src/assets/leyyo/types.json` stays
 * indented, so its diffs stay readable. A file that is not JSON is left as it is.
 */
function compactTypes(dir: string): void {
  const file = path.join(dir, DIST_TYPES_FILE);
  if (!fs.existsSync(file)) {
    return;
  }
  const text = fs.readFileSync(file, 'utf8');
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return;
  }
  const compact = JSON.stringify(value);
  if (compact !== text) {
    fs.writeFileSync(file, compact);
  }
}

/**
 * Checks the derived namespace of the package in `dir` against the lock of its package.json
 * (common-220) and writes the lock when it is missing, or when `isRename` confirms a new one.
 * Answers the lines to report when the derivation left the lock; nothing then is written.
 * A prefix written in the namespace file (`src/leyyo/namespace.ts`) always wins and is not locked:
 * the lock of a derived one it replaced is removed (cli-464), so package.json never keeps the old
 * prefix.
 */
export function checkNamespace(dir: string, isRename: boolean): readonly string[] {
  const current = packageNamespace.of(dir);
  if (current?.derivedFrom === undefined) {
    if (current !== undefined) {
      packageNamespace.dropLock(dir);
    }
    return [];
  }
  const lock = packageNamespace.lockOf(dir);
  const warning = isRename
    ? undefined
    : namespaceTool.check(current.derivedFrom, current.prefix, lock);
  if (warning !== undefined) {
    const fix = warning.params['fix'];
    return [
      `${warning.message} (${warning.key})`,
      ...(typeof fix === 'string' ? fix.split('\n').map((line) => `  ${line}`) : []),
    ];
  }
  if (lock?.prefix !== current.prefix || lock.derivedFrom !== current.derivedFrom) {
    packageNamespace.writeLock(dir, current);
  }
  return [];
}

/**
 * Why the manifest of the package in `dir` is not written, one line each: an empty `@Field()`, a
 * derived namespace that left its lock (`checkNamespace`); none when it can be.
 */
export function manifestRefusals(dir: string, isRename: boolean): readonly string[] {
  const unfilled = unfilledFields(dir);
  return unfilled.length > 0
    ? unfilled.map((p) => `${p.file}:${String(p.line)} ${p.message}`)
    : checkNamespace(dir, isRename);
}

/**
 * Writes the manifest and what goes with it (`writeManifest`) and says each file and warning to
 * `print`, the files relative to `cwd`; answers the manifest file. `scanned` is the package when it
 * was already read.
 */
export function writeManifestOf(
  dir: string,
  cwd: string,
  print: (line: string) => void,
  scanned: ScannedPackage = scanPackage(dir),
): string {
  const { file, manifest, ledger } = writeAll(dir, scanned);
  print(`manifest written: ${path.relative(cwd, file)}`);
  print(`summary written: ${path.relative(cwd, path.join(dir, SUMMARY_FILE))}`);
  if (ledger.file !== undefined) {
    const moved = ledger.removed.map((r) => r.fqn);
    print(
      `removed ledger written: ${path.relative(cwd, ledger.file)}${moved.length === 0 ? '' : ` (removed now: ${moved.join(', ')})`}`,
    );
  }
  [
    ...llmsDoc.warningsOf(dir),
    ...deprecationWarnings.of(manifest),
    ...ledger.warnings,
    ...limitWarnings.of(dir, todoFileOf(cwd)),
  ].forEach(print);
  return file;
}

/** The flags `runBuild` knows, with whether each takes a value. */
const FLAGS: Readonly<Record<string, boolean>> = {
  '--rename-namespace': false,
  '--module': false,
  '--summary': true,
  '--check': false,
  '--init': false,
  '--allow-dynamic-require': true,
  '--allow-renamed-classes': true,
};

/**
 * The command line of `leyyo-build`: `leyyo-build manifest [dir] [--rename-namespace]` writes the
 * manifest of the package in `dir` (the current folder by default); it fails, writing nothing,
 * while a `@Field()` of the package is still empty (`leyyo fill`), or while its derived namespace
 * left the lock of its package.json (`checkNamespace`; `--rename-namespace` confirms the new one);
 * it warns, without failing, where `llms.md` finds no type keyword or no definition
 * (`llmsDoc.warningsOf`), where `@Deprecated` and the JSDoc `@deprecated` tag disagree
 * (`deprecationWarnings`), where a deprecated object is removed before its `removeIn`
 * (`removedLedger`, which it keeps in `leyyo.removed.json`), and, when `LEYYO_BUILD_TODO_FILE`
 * names the shared to-do list, where an open `hot` item of it names the package and the package
 * has no `limits.md` (`limitWarnings`).
 * `leyyo-build assets <out> [dir]` puts the assets of the application in `dir` and of its packages
 * next to a bundle in `<out>` (`bundleAssets.copy`); it fails, copying nothing, when a bundle in
 * `<out>` calls `require` through esbuild's shim without a `require` of its own
 * (`bundleAssets.findDynamicRequires`), unless `--allow-dynamic-require "<reason>"` gives the
 * reason (an optional `require` in a `try` works without one), and when the bundle renamed a
 * class of the application (`bundleAssets.findRenamedClasses`, esbuild without `keepNames`),
 * unless `--allow-renamed-classes "<reason>"` gives the reason; with `--module`, `<out>` is the module (`.js`
 * or `.ts`) of `BundledAssetSource` for an edge bundle (`bundleAssets.generate`).
 * `leyyo-build schema [dir]` writes the GraphQL SDL of the package in `dir` to
 * `dist/schema.graphql` from its built entry (`graphqlSchema`); it fails when it cannot.
 * `leyyo-build coverage [dir] [--summary <file>]` writes `coverage/leyyo.coverage.json` of the package
 * in `dir` from Vitest's `coverage-summary.json` (`packageCoverage`); it fails when it cannot.
 * `leyyo-build sbom [dir]` writes the CycloneDX SBOM of the package in `dir` to
 * `dist/leyyo.sbom.json` from its lockfile or installed tree (`packageSbom`); it fails when it
 * cannot.
 * `leyyo-build lists [dir...] [--check] [--init]` writes the lists of the packages in the folders
 * into their READMEs (`readmeLists`); with `--check` it writes nothing and fails when one is
 * stale.
 * `leyyo-build files [dir] [--check]` writes the system files every project shares (`projectFiles`);
 * with `--check` it writes nothing and fails when one differs.
 * `leyyo-build lint [--fix]` is not here: it waits for its processes, so the bin calls `projectLint`.
 * Answers the exit code.
 */
export function runBuild(
  args: readonly string[],
  cwd: string,
  out: NodeJS.WritableStream = process.stdout,
): number {
  const flags = new Map<string, string | undefined>();
  const positional: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? '';
    if (arg in FLAGS) {
      flags.set(arg, FLAGS[arg] === true ? args[++index] : undefined);
    } else {
      positional.push(arg);
    }
  }
  const isRename = flags.has('--rename-namespace');
  const [command, first, second] = positional;
  if (command === 'assets' && first !== undefined && flags.has('--module')) {
    const file = path.resolve(cwd, first);
    const result = bundleAssets.generate(path.resolve(cwd, second ?? '.'), file);
    out.write(
      `assets module written: ${path.relative(cwd, file)} (${String(result.files)} files, ${String(result.sizeBytes)} bytes; ${[...result.packages, ...(result.isAppIncluded ? ['(application)'] : [])].join(', ') || 'no assets'})\n`,
    );
    return 0;
  }
  if (command === 'assets' && first !== undefined) {
    const outDir = path.resolve(cwd, first);
    const allowed = flags.get('--allow-dynamic-require');
    if (flags.has('--allow-dynamic-require') && (allowed === undefined || allowed.trim() === '')) {
      out.write(
        'assets not copied: --allow-dynamic-require needs its reason, e.g. --allow-dynamic-require "the only require is the optional pino-pretty in a try"\n',
      );
      return 1;
    }
    const shimmed = bundleAssets.findDynamicRequires(outDir);
    if (shimmed.length > 0 && allowed === undefined) {
      out.write(
        [
          `assets not copied: ${shimmed.join(', ')} of ${path.relative(cwd, outDir) || '.'} ${shimmed.length === 1 ? 'calls' : 'call'} require of CommonJS packages with no require of ${shimmed.length === 1 ? 'its' : 'their'} own; in an ES module bundle such a call fails when it runs ("Dynamic require of ... is not supported"), for an area that loads on its first request at that request.`,
          `  fix: give esbuild the banner { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } and bundle again,`,
          '  or, when every such require is optional (inside a try), run again with --allow-dynamic-require "<the reason>".',
          '',
        ].join('\n'),
      );
      return 1;
    }
    const appDir = path.resolve(cwd, second ?? '.');
    const renamedAllowed = flags.get('--allow-renamed-classes');
    if (
      flags.has('--allow-renamed-classes') &&
      (renamedAllowed === undefined || renamedAllowed.trim() === '')
    ) {
      out.write(
        'assets not copied: --allow-renamed-classes needs its reason, e.g. --allow-renamed-classes "the renamed classes are never looked up by name"\n',
      );
      return 1;
    }
    const renamed = bundleAssets.findRenamedClasses(appDir, outDir);
    if (renamed.length > 0 && renamedAllowed === undefined) {
      const shown = renamed.length > 5 ? [...renamed.slice(0, 5), '...'] : renamed;
      out.write(
        [
          `assets not copied: the bundle in ${path.relative(cwd, outDir) || '.'} renamed ${String(renamed.length)} ${renamed.length === 1 ? 'class' : 'classes'} of the application (${shown.join(', ')}); Leyyo finds a class by its name, so a lazy area or a unit that holds one fails at its first request, and an eager one runs under the new name.`,
          '  fix: give esbuild keepNames: true (terser: keep_classnames) and bundle again,',
          '  or, when the new names are meant (an eager bundle that logs and configures by them), run again with --allow-renamed-classes "<the reason>".',
          '',
        ].join('\n'),
      );
      return 1;
    }
    if (renamed.length > 0) {
      out.write(
        `assets: ${String(renamed.length)} renamed ${renamed.length === 1 ? 'class' : 'classes'} kept: ${String(renamedAllowed)}\n`,
      );
    }
    if (shimmed.length > 0) {
      out.write(
        `assets: ${shimmed.join(', ')} kept without a require of ${shimmed.length === 1 ? 'its' : 'their'} own: ${String(allowed)}\n`,
      );
    }
    const result = bundleAssets.copy(appDir, outDir);
    out.write(
      `assets copied: ${[...result.packages, ...(result.isAppCopied ? ['(application)'] : [])].join(', ') || 'none'}\n`,
    );
    return 0;
  }
  if (command === 'schema') {
    const result = graphqlSchema.write(path.resolve(cwd, first ?? '.'));
    if (!result.isWritten) {
      out.write(`schema not written: ${result.reason}\n`);
      return 1;
    }
    out.write(`schema written: ${path.relative(cwd, result.file)}\n`);
    return 0;
  }
  if (command === 'coverage') {
    const summary = flags.get('--summary');
    const result = packageCoverage.write(
      path.resolve(cwd, first ?? '.'),
      summary === undefined ? undefined : path.resolve(cwd, summary),
    );
    if (!result.isWritten) {
      out.write(`coverage not written: ${result.reason}\n`);
      return 1;
    }
    out.write(
      `coverage written: ${path.relative(cwd, result.file)} (from ${path.relative(cwd, result.summary)})\n`,
    );
    return 0;
  }
  if (command === 'sbom') {
    const result = packageSbom.write(path.resolve(cwd, first ?? '.'));
    if (!result.isWritten) {
      out.write(`sbom not written: ${result.reason}\n`);
      return 1;
    }
    out.write(
      `sbom written: ${path.relative(cwd, result.file)} (${String(result.components)} components, from ${result.source})\n`,
    );
    return 0;
  }
  if (command === 'lists') {
    const dirs = positional.slice(1);
    return writeLists(dirs.length === 0 ? ['.'] : dirs, cwd, out, {
      isCheck: flags.has('--check'),
      isInit: flags.has('--init'),
    });
  }
  if (command === 'files') {
    const root = path.resolve(cwd, first ?? '.');
    const isCheck = flags.has('--check');
    const problems = isCheck ? projectFiles.problems(root) : projectFiles.write(root);
    for (const problem of problems) {
      out.write(isCheck ? `${problem.file} ${problem.message}\n` : `written: ${problem.file}\n`);
    }
    if (isCheck && problems.length > 0) {
      out.write('  fix: leyyo-build files\n');
      return 1;
    }
    return 0;
  }
  if (command !== 'manifest') {
    out.write(
      'usage: leyyo-build manifest [dir] [--rename-namespace] | leyyo-build assets <out> [dir] [--module] | leyyo-build schema [dir] | leyyo-build coverage [dir] [--summary <file>] | leyyo-build sbom [dir] | leyyo-build lists [dir...] [--check] [--init] | leyyo-build files [dir] [--check] | leyyo-build lint [--fix]\n',
    );
    return command === undefined || command === 'help' ? 0 : 1;
  }
  const root = path.resolve(cwd, first ?? '.');
  const print = (line: string): void => {
    out.write(`${line}\n`);
  };
  const refusals = manifestRefusals(root, isRename);
  if (refusals.length > 0) {
    refusals.forEach(print);
    return 1;
  }
  writeManifestOf(root, cwd, print);
  return 0;
}

/**
 * `leyyo-build lists`: one line per README, below it what changes, what a person wrote there and
 * stays, and what the reader cannot tell. A folder without a package.json is passed over, so
 * `workspaces/*` can be given; one that does not exist fails. Answers the exit code.
 */
function writeLists(
  dirs: readonly string[],
  cwd: string,
  out: NodeJS.WritableStream,
  options: { readonly isCheck: boolean; readonly isInit: boolean },
): number {
  const { isCheck, isInit } = options;
  const stale: string[] = [];
  let failed = 0;
  for (const name of dirs) {
    const dir = path.resolve(cwd, name);
    if (!fs.existsSync(dir)) {
      out.write(`lists not written: ${name} does not exist\n`);
      failed++;
      continue;
    }
    if (!fs.existsSync(path.join(dir, 'package.json'))) {
      out.write(`lists skipped: ${name} has no package.json\n`);
      continue;
    }
    const result = readmeLists.of(dir, isInit);
    const file = path.relative(cwd, result.file);
    if (result.state === 'broken') {
      out.write(`lists not written: ${file} has ${result.reason ?? ''}\n`);
      failed++;
      continue;
    }
    if (result.state === 'none') {
      out.write(
        `lists skipped: ${file} ${fs.existsSync(result.file) ? `has no ${LISTS_START} (--init adds it)` : 'does not exist'}\n`,
      );
      continue;
    }
    const isStale = result.state === 'stale';
    if (isStale && !isCheck && result.text !== undefined) {
      fs.writeFileSync(result.file, result.text);
    }
    if (isStale) {
      stale.push(file);
    }
    out.write(`lists ${isStale ? (isCheck ? 'stale' : 'written') : 'current'}: ${file}\n`);
    const notes = [
      ...(isStale && result.changes.length === 0 ? ['only the layout or a sentence changes'] : []),
      ...result.changes,
      ...(isStale ? result.kept.map((k) => `kept, written by hand: ${k}`) : []),
      ...result.unread.map((u) => `cannot read ${u}`),
    ];
    for (const note of notes) {
      out.write(`  ${note}\n`);
    }
  }
  if (isCheck && stale.length > 0) {
    out.write(
      `${String(stale.length)} stale: ${stale.join(', ')}; run leyyo-build lists without --check and commit\n`,
    );
  }
  return failed > 0 || (isCheck && stale.length > 0) ? 1 : 0;
}

/**
 * The shared to-do list `LEYYO_BUILD_TODO_FILE` names, resolved against `cwd`; none when it is
 * empty or the config is not loaded (the bin loads it from the environment; a caller of `runBuild`
 * that loads no config skips the check).
 */
function todoFileOf(cwd: string): string | undefined {
  if (!config.isLoaded) {
    return undefined;
  }
  const file = config.get(BuildConfig).todoFile;
  return file === undefined || file === '' ? undefined : path.resolve(cwd, file);
}
