import fs from 'node:fs';
import path from 'node:path';
import { config, namespaceTool } from '@leyyo/core';
import {
  MANIFEST_FILE,
  manifestSummaries,
  packageNamespace,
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
  return writeAll(dir).file;
}

/** `writeManifest`, answering the result of the ledger too. */
function writeAll(
  dir: string,
  scanned: ReturnType<typeof scanPackage> = scanPackage(dir),
): { file: string; manifest: Manifest; ledger: RemovedLedgerResult } {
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
 * A prefix written in `src/namespace.ts` always wins and is not locked: the lock of a derived one
 * it replaced is removed (cli-464), so package.json never keeps the old prefix.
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

/** The flags `runBuild` knows, with whether each takes a value. */
const FLAGS: Readonly<Record<string, boolean>> = {
  '--rename-namespace': false,
  '--module': false,
  '--summary': true,
};

/**
 * The command line of `leyyo-build`: `leyyo-build manifest [dir] [--rename-namespace]` writes the
 * manifest of the package in `dir` (the current folder by default); it fails, writing nothing,
 * while a `@Field()` of the package is still empty (`leyyo fill`), while two classes of the
 * package have the same name (both files and lines named), or while its derived namespace
 * left the lock of its package.json (`checkNamespace`; `--rename-namespace` confirms the new one);
 * it warns, without failing, where `llms.md` finds no type keyword or no definition
 * (`llmsDoc.warningsOf`), where `@Deprecated` and the JSDoc `@deprecated` tag disagree
 * (`deprecationWarnings`), where a deprecated object is removed before its `removeIn`
 * (`removedLedger`, which it keeps in `leyyo.removed.json`), and, when `LEYYO_BUILD_TODO_FILE`
 * names the shared to-do list, where an open `hot` item of it names the package and the package
 * has no `limits.md` (`limitWarnings`).
 * `leyyo-build assets <out> [dir]` puts the assets of the application in `dir` and of its packages
 * next to a bundle in `<out>` (`bundleAssets.copy`); with `--module`, `<out>` is the module (`.js`
 * or `.ts`) of `BundledAssetSource` for an edge bundle (`bundleAssets.generate`).
 * `leyyo-build schema [dir]` writes the GraphQL SDL of the package in `dir` to
 * `dist/schema.graphql` from its built entry (`graphqlSchema`); it fails when it cannot.
 * `leyyo-build coverage [dir] [--summary <file>]` writes `coverage/leyyo.coverage.json` of the package
 * in `dir` from Vitest's `coverage-summary.json` (`packageCoverage`); it fails when it cannot.
 * `leyyo-build sbom [dir]` writes the CycloneDX SBOM of the package in `dir` to
 * `dist/leyyo.sbom.json` from its lockfile or installed tree (`packageSbom`); it fails when it
 * cannot.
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
    const result = bundleAssets.copy(path.resolve(cwd, second ?? '.'), path.resolve(cwd, first));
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
  if (command !== 'manifest') {
    out.write(
      'usage: leyyo-build manifest [dir] [--rename-namespace] | leyyo-build assets <out> [dir] [--module] | leyyo-build schema [dir] | leyyo-build coverage [dir] [--summary <file>] | leyyo-build sbom [dir]\n',
    );
    return command === undefined || command === 'help' ? 0 : 1;
  }
  const dir = first;
  const root = path.resolve(cwd, dir ?? '.');
  const unfilled = unfilledFields(root);
  if (unfilled.length > 0) {
    for (const problem of unfilled) {
      out.write(`${problem.file}:${String(problem.line)} ${problem.message}\n`);
    }
    return 1;
  }
  const changed = checkNamespace(root, isRename);
  if (changed.length > 0) {
    for (const line of changed) {
      out.write(`${line}\n`);
    }
    return 1;
  }
  const scanned = scanPackage(root);
  if (scanned.duplicates.length > 0) {
    for (const { name, first: one, second: other } of scanned.duplicates) {
      out.write(
        `${other.file}:${String(other.line)} the class ${name} is declared in ${one.file}:${String(one.line)} too; a manifest names a class of its package by its name alone, rename one of them\n`,
      );
    }
    return 1;
  }
  const { file, manifest, ledger } = writeAll(root, scanned);
  out.write(`manifest written: ${path.relative(cwd, file)}\n`);
  out.write(`summary written: ${path.relative(cwd, path.join(root, SUMMARY_FILE))}\n`);
  if (ledger.file !== undefined) {
    const moved = ledger.removed.map((r) => r.fqn);
    out.write(
      `removed ledger written: ${path.relative(cwd, ledger.file)}${moved.length === 0 ? '' : ` (removed now: ${moved.join(', ')})`}\n`,
    );
  }
  for (const line of [
    ...llmsDoc.warningsOf(root),
    ...deprecationWarnings.of(manifest),
    ...ledger.warnings,
    ...limitWarnings.of(root, todoFileOf(cwd)),
  ]) {
    out.write(`${line}\n`);
  }
  return 0;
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
