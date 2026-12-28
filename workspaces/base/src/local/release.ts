import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DeveloperError, logger } from '@leyyo/core';
import type { Shell } from '../shell.ts';
import {
  cleanCheck,
  diffPaths,
  guardProblems,
  headVersions,
  linesOf,
  RESET_ENV,
  resetFileOf,
  tryGit,
} from './git.ts';
import {
  MANIFEST_FILE,
  manifestSummaries,
  scanPackage,
  SINCE_FILE,
  sinceLedger,
  SUMMARY_FILE,
} from '@leyyo/cli-manifest';
import { changelog, CHANGELOG_FILE } from './changelog.ts';
import { floorCheck, isNotFound } from './floors.ts';
import { minify } from './minify.ts';
import {
  bump,
  compareSemver,
  parseSemver,
  readPackage,
  reset,
  versionFiles,
  withoutVersions,
  type RaisedVersion,
} from './version.ts';
import { registryArgs } from './registry-args.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('Release'));

/** Where packages are published by default, by registry key. */
export const DEFAULT_REGISTRIES: Readonly<Record<string, string>> = {
  verdaccio: 'http://localhost:4873',
  npm: 'https://registry.npmjs.org',
};

/** How long a registry may take to tell the versions of a package before a reset: 30 seconds. */
const REGISTRY_TIMEOUT_MS = 30_000;

/** The keywords of the published component types (leyyo rule `key`). */
const COMPONENT_TYPES = ['x-be-component', 'x-nj-component', 'x-ng-component', 'x-js-component'];

/** What `commit` did. */
export interface CommitResult {
  /** The versions raised before the commit (`name@version`), of the packages that changed. */
  readonly raised: readonly string[];
  /** Changed or new files the commit left out because they were not staged. */
  readonly left: readonly string[];
}

/** The files of `root` whose working copy differs from their staged copy, of the given ones. */
function unstagedOf(shell: Shell, root: string, files: readonly string[]): string[] {
  if (files.length === 0) {
    return [];
  }
  return diffPaths(shell, root, '--', ...files);
}

/** The staged files of `root`. */
function stagedOf(shell: Shell, root: string): string[] {
  return diffPaths(shell, root, '--cached');
}

/**
 * Stops when a file that leyyo is about to write has a change that is not staged: staging the
 * file after writing it would put that change, maybe another session's, into the commit.
 * @throws {DeveloperError} `leyyo.cli.commit.unstaged`.
 */
export function assertStaged(shell: Shell, root: string, files: readonly string[]): void {
  const dirty = unstagedOf(shell, root, files);
  if (dirty.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.commit.unstaged',
      `Files that leyyo writes have changes that are not staged: ${dirty.join(', ')}`,
      {
        root,
        files: dirty,
        hint: 'leyyo writes these files (the versions, the ranges, package-lock.json) and stages them; staging them now would also put a change into the commit that nobody staged, maybe the work of another session.',
        fix: 'Stage the change if it belongs to this commit (git add <file>), or finish or set it aside first (git stash push <file>), then run the command again.',
      },
    );
  }
}

/**
 * Commits what is staged, nothing else: a version file whose only unstaged change is its version
 * (`leyyo bump`, or raised by hand) is staged with it. Packages version on their own: a package
 * whose staged changes leave its version not above HEAD gets its build number raised (and the
 * packages of the project whose ranges that leaves, `bump`), staged with package-lock.json,
 * unless a version file has another unstaged change. Raising, staging and committing are one
 * step: when any of them fails (a lock that is no JSON, a file that cannot be written, a held
 * `index.lock`, the hook), the files it wrote and the index are put back as they were. The files
 * left out are answered.
 * @throws {DeveloperError} `leyyo.cli.commit.nothing`, `leyyo.cli.commit.no-message`,
 * `leyyo.cli.commit.unstaged`, `leyyo.cli.commit.versions` (an unchanged package with another
 * version, a version that is no semver), `leyyo.cli.version.broken-lock`,
 * `leyyo.cli.commit.failed` (the cause in `$causes`).
 */
export function commit(shell: Shell, root: string, message: string): CommitResult {
  if (message.trim() === '') {
    throw new DeveloperError('leyyo.cli.commit.no-message', 'A commit needs a message', {
      hint: 'leyyo commit takes the message from its words, -m, or the one staged with leyyo stage; none was given.',
      fix: 'Give a message: leyyo commit "fix the retry delay", or stage one first with leyyo stage "<message>".',
    });
  }
  const versioned = [...versionFiles(root)];
  if (fs.existsSync(path.join(root, 'package-lock.json'))) {
    versioned.push('package-lock.json');
  }
  const byHand = unstagedOf(shell, root, versioned).filter((file) =>
    isVersionOnly(shell, root, file),
  );
  if (byHand.length > 0) {
    shell.run('git', ['add', '--', ...byHand], root);
  }
  if (stagedOf(shell, root).length === 0) {
    throw new DeveloperError('leyyo.cli.commit.nothing', `Nothing staged in ${root}`, {
      root,
      left: changedOf(shell, root),
      hint: 'leyyo commit commits only what is staged, so a change of another session is never swept in; nothing is staged now.',
      fix: 'Stage the files of this commit first (git add <files>), then commit again.',
    });
  }
  const problems = guardProblems(shell, root, true);
  const wrong = problems.filter((p) => p.kind !== 'not-raised');
  if (wrong.length > 0) {
    throw versionError(
      root,
      wrong.map((p) => `${p.file}: ${p.message}`),
    );
  }
  let raised: string[] = [];
  const toRaise = problems.map((p) => p.file);
  if (toRaise.length > 0) {
    assertStaged(shell, root, versioned);
  }
  // The version files were staged as they are on disk (`assertStaged`), so writing them back and
  // staging them again restores the index too.
  const headOf = headVersions(shell, root);
  inStep(shell, root, toRaise.length > 0 ? versioned : [], 'commit', (remember) => {
    if (toRaise.length > 0) {
      const result = bump(root, 'build', toRaise, headOf);
      raised = result.raised.map((r) => `${r.name ?? r.file}@${r.to}`);
      shell.run('git', ['add', '--', ...result.files], root);
      log.info('version raised', { raised });
    }
    writeSinceLedgers(shell, root, headOf, remember);
    writeChangelogs(shell, root, message, headOf, remember);
    shell.run('git', ['commit', '-m', message], root);
  });
  return { raised, left: changedOf(shell, root) };
}

/**
 * Updates `leyyo.since.json` (`sinceLedger` of `@leyyo/cli-manifest`, common-1296) of every package
 * whose version this commit raises and whose build writes a manifest (`leyyo-build manifest`), with
 * the version it is raised to, and stages it: the ledger is committed with the change that adds the
 * objects, so the build of `leyyo publish` finds it up to date and leaves the tree clean (the user,
 * 2026-12-04). Each file is handed to `remember` before it is written, so a failed commit puts it
 * back.
 * @throws {DeveloperError} `leyyo.cli.commit.unstaged` when a ledger has a change that is not
 * staged.
 */
function writeSinceLedgers(
  shell: Shell,
  root: string,
  headOf: (file: string) => string | undefined,
  remember: (file: string) => void,
): void {
  const dirs = versionFiles(root).flatMap((file) => {
    const json = readPackage(path.join(root, file)) as
      | { readonly version?: unknown; readonly scripts?: Readonly<Record<string, unknown>> }
      | undefined;
    const build = json?.scripts?.['build'];
    if (
      json === undefined ||
      typeof json.version !== 'string' ||
      json.version === headOf(file) ||
      typeof build !== 'string' ||
      !build.includes('leyyo-build manifest')
    ) {
      return [];
    }
    return [path.posix.dirname(file)];
  });
  const ledgers = dirs.map((dir) => path.posix.join(dir, SINCE_FILE));
  assertStaged(
    shell,
    root,
    ledgers.filter((f) => fs.existsSync(path.join(root, f))),
  );
  const written: string[] = [];
  for (const [index, dir] of dirs.entries()) {
    const ledger = ledgers[index] ?? SINCE_FILE;
    remember(ledger);
    const absolute = path.join(root, dir);
    const { manifest, objects } = scanPackage(absolute);
    sinceLedger.update(absolute, manifest, objects);
    if (fs.existsSync(path.join(root, ledger))) {
      written.push(ledger);
    }
  }
  if (written.length > 0) {
    shell.run('git', ['add', '--', ...written], root);
  }
}

/**
 * Adds the section of the new version to `CHANGELOG.md` of every published package whose version
 * this commit raises (by `bump`, by hand or as a dependent), from the commit message (`changelog`;
 * `docs/release.md` of leyyo/common-mono), lists the file in the package's `files` when it has
 * them, and stages both. A private package (an application) gets none. Each file is handed to
 * `remember` before it is written, so a failed commit puts it back.
 * @throws {DeveloperError} `leyyo.cli.commit.unstaged` when one of those files has a change that
 * is not staged.
 */
function writeChangelogs(
  shell: Shell,
  root: string,
  message: string,
  headOf: (file: string) => string | undefined,
  remember: (file: string) => void,
): void {
  const raised = versionFiles(root).flatMap((file) => {
    const json = readPackage(path.join(root, file));
    const version = json?.version;
    if (
      json === undefined ||
      json.private === true ||
      typeof version !== 'string' ||
      version === headOf(file)
    ) {
      return [];
    }
    const dir = path.posix.dirname(file);
    const notes = path.posix.join(dir, CHANGELOG_FILE);
    const files = (json as { readonly files?: unknown }).files;
    const isListed = !Array.isArray(files) || files.includes(CHANGELOG_FILE);
    return [{ file, version, dir, notes, touched: isListed ? [notes] : [notes, file] }];
  });
  // Only the files written here must be staged as they are on disk.
  assertStaged(
    shell,
    root,
    raised.flatMap((r) => r.touched).filter((f) => fs.existsSync(path.join(root, f))),
  );
  const written: string[] = [];
  for (const { file, version, dir, notes, touched } of raised) {
    touched.forEach(remember);
    if (changelog.add(path.join(root, dir), version, message)) {
      written.push(notes);
    }
    if (changelog.addToFiles(path.join(root, dir))) {
      written.push(file);
    }
  }
  if (written.length > 0) {
    shell.run('git', ['add', '--', ...written], root);
    log.info('changelog written', { files: written });
  }
}

/**
 * Runs the writing part of `commit` or `reset` as one step: `work` writes `files` (and the files
 * it hands to `remember` before writing them), stages and commits them. When it fails, every one
 * of them is written back as it was before (removed when it did not exist) and staged again,
 * which puts the index back too (the callers make sure the index held them as they were on
 * disk). A `DeveloperError` of `work` is thrown as it is; any other failure as
 * `leyyo.cli.{command}.failed` with its cause, so the developer reads a hint, not a stack.
 * @throws {DeveloperError} what `work` throws, `leyyo.cli.commit.failed`, `leyyo.cli.reset.failed`.
 */
function inStep(
  shell: Shell,
  root: string,
  files: readonly string[],
  command: 'commit' | 'reset',
  work: (remember: (file: string) => void) => void,
): void {
  const before = new Map<string, string | undefined>();
  const remember = (file: string): void => {
    if (!before.has(file)) {
      const full = path.join(root, file);
      before.set(file, fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : undefined);
    }
  };
  for (const file of files) {
    remember(file);
  }
  try {
    work(remember);
  } catch (e) {
    const isRestored = restoreFiles(shell, root, before);
    if (e instanceof DeveloperError) {
      throw e;
    }
    const cause = e instanceof Error ? e.message : String(e);
    const files = [...before.keys()].join(' ');
    // One literal key, message, hint and fix per command (y:err.2.4), so each has its page.
    const failed =
      command === 'commit'
        ? new DeveloperError(
            'leyyo.cli.commit.failed',
            `leyyo commit failed; nothing was committed: ${cause}`,
            {
              root,
              cause,
              isRestored,
              hint: isRestored
                ? 'leyyo commit raises the versions, stages them and commits as one step; a step failed, so the files it wrote and the index were put back as they were.'
                : 'leyyo commit failed; the files it wrote were written back, but the index could not be put back (see the log).',
              fix: isRestored
                ? 'Read the cause: a held .git/index.lock (another git, an IDE; remove the lock once nothing runs), a pre-commit hook that refused (its output is above), a file that cannot be written. Fix it and run leyyo commit again.'
                : `Put the index back by hand (git reset -q -- ${files}), fix the cause and run leyyo commit again.`,
            },
          )
        : new DeveloperError(
            'leyyo.cli.reset.failed',
            `leyyo reset failed; nothing was committed: ${cause}`,
            {
              root,
              cause,
              isRestored,
              hint: isRestored
                ? 'leyyo reset writes the versions and ranges, stages them and commits as one step; a step failed, so the files it wrote and the index were put back as they were.'
                : 'leyyo reset failed; the files it wrote were written back, but the index could not be put back (see the log).',
              fix: isRestored
                ? 'Read the cause: a held .git/index.lock (another git, an IDE; remove the lock once nothing runs), a pre-commit hook that refused (its output is above), a file that cannot be written. Fix it and run leyyo reset again.'
                : `Put the index back by hand (git reset -q -- ${files}), fix the cause and run leyyo reset again.`,
            },
          );
    if (e instanceof Error) {
      failed.$causes.push(e);
    }
    throw failed;
  }
}

/**
 * Writes the files back as they were and stages them again (a file that did not exist is removed,
 * from the index too); answers whether the index was put back too. A failure to stage is logged,
 * never thrown, so the first failure stays the one told.
 */
export function restoreFiles(
  shell: Shell,
  root: string,
  before: ReadonlyMap<string, string | undefined>,
): boolean {
  const kept: string[] = [];
  const gone: string[] = [];
  for (const [file, text] of before) {
    if (text === undefined) {
      fs.rmSync(path.join(root, file), { force: true });
      gone.push(file);
    } else {
      fs.writeFileSync(path.join(root, file), text);
      kept.push(file);
    }
  }
  try {
    if (kept.length > 0) {
      shell.run('git', ['add', '--', ...kept], root);
    }
    if (gone.length > 0) {
      shell.run('git', ['rm', '--cached', '-q', '--ignore-unmatch', '--', ...gone], root);
    }
    return true;
  } catch (e) {
    log.error('the files were written back, but the index could not be put back', e, {
      files: [...before.keys()],
    });
    return false;
  }
}

/** What `resetCommit` did. */
export interface ResetCommitResult {
  /** The versions moved. */
  readonly moved: readonly RaisedVersion[];
}

/**
 * Sets every package of the project to `version` (`reset` of the versions) and commits only that,
 * with `LEYYO_RESET` in the environment of git, so the pre-commit hook takes this one commit as a
 * fresh start; nothing may be staged before and no package.json or package-lock.json may have a
 * change.
 *
 * A registry that has a version of a package of the project at or above `version` in its major
 * refuses the reset: `^<version>` would resolve to that old build, and `leyyo publish` would skip
 * `<version>` as published (`registries`, the defaults when left out; a registry that does not
 * answer is not checked). With package-lock.json, `npm install --package-lock-only` writes the
 * lock again after the versions, so every entry (also the packages of the scope from the
 * registry) fits the new ranges and `npm ci` takes the commit; the registry must have the
 * packages of the scope at `version` then. Writing, the lock, staging and committing are one
 * step: when any of them fails, the files and the index are put back as they were.
 * @throws {DeveloperError} `leyyo.cli.reset.dirty`, `leyyo.cli.version.invalid`,
 * `leyyo.cli.version.none`, `leyyo.cli.version.broken-lock`, `leyyo.cli.reset.published`,
 * `leyyo.cli.reset.lock`, `leyyo.cli.reset.failed` (the cause in `$causes`).
 */
export function resetCommit(
  shell: Shell,
  root: string,
  version: string,
  message = `Reset every version to ${version}`,
  registries: Readonly<Record<string, string>> = DEFAULT_REGISTRIES,
): ResetCommitResult {
  const versioned = ['package.json', ...versionFiles(root)];
  if (fs.existsSync(path.join(root, 'package-lock.json'))) {
    versioned.push('package-lock.json');
  }
  const dirty = [...stagedOf(shell, root), ...unstagedOf(shell, root, versioned)];
  if (dirty.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.reset.dirty',
      `Commit or set aside these files before a reset: ${dirty.join(', ')}`,
      {
        root,
        files: dirty,
        hint: 'A reset commits only the versions and ranges it writes; a staged file or a change of a package.json would go into that commit, maybe the work of another session.',
        fix: 'Commit the change first (leyyo commit "<message>") or set it aside (git stash push <file>), then run leyyo reset again.',
      },
    );
  }
  if (parseSemver(version) !== undefined) {
    refusePublished(shell, root, version, registries);
  }
  const hasLock = versioned.includes('package-lock.json');
  let moved: readonly RaisedVersion[] = [];
  // Nothing was staged and the files equal HEAD (`dirty` above), so staging them as they were
  // puts the index back.
  inStep(shell, root, versioned, 'reset', () => {
    const result = reset(root, version);
    moved = result.moved;
    if (result.files.length === 0) {
      return;
    }
    if (hasLock) {
      refreshLock(shell, root, version);
    }
    const files = hasLock ? [...new Set([...result.files, 'package-lock.json'])] : result.files;
    shell.run('git', ['add', '--', ...files], root);
    // The token of this one commit: the guard takes LEYYO_RESET only with it, and removes it.
    const token = resetFileOf(shell, root);
    if (token !== undefined) {
      fs.writeFileSync(token, version);
    }
    try {
      shell.run('git', ['commit', '-m', message], root, { ...process.env, [RESET_ENV]: version });
    } finally {
      if (token !== undefined) {
        fs.rmSync(token, { force: true });
      }
    }
  });
  return { moved };
}

/**
 * Writes package-lock.json again from the reset package.json files, without installing: the
 * entries of the packages of the scope from the registry move to the new ranges too.
 * @throws {DeveloperError} `leyyo.cli.reset.lock`.
 */
function refreshLock(shell: Shell, root: string, version: string): void {
  try {
    shell.run(
      'npm',
      ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'],
      root,
    );
  } catch (e) {
    const failed = new DeveloperError(
      'leyyo.cli.reset.lock',
      `package-lock.json of ${root} could not follow the reset to ${version}`,
      {
        root,
        version,
        cause: e instanceof Error ? e.message : String(e),
        hint: `A reset commits the lock with the versions, so npm ci takes the commit; npm install --package-lock-only resolves every ^${version} range of the scope, so the registry must answer and have those packages at ${version}. Nothing was changed.`,
        fix: `Publish the repositories this one depends on at ${version} first (leyyo publish there, in the order of their dependencies), make sure the registry of .npmrc answers, then run leyyo reset ${version} again.`,
      },
    );
    if (e instanceof Error) {
      failed.$causes.push(e);
    }
    throw failed;
  }
}

/**
 * Refuses a reset to `version` when a registry has a version of a package of the project at or
 * above it in the same major: `^<version>` would resolve to that build, and `leyyo publish` would
 * take `<version>` as published if it is there. A registry that does not answer (or does not know
 * the package) is not counted. Only the project's own packages are asked: the packages of the
 * scope from other repositories rightly have newer builds once they were reset and published.
 * @throws {DeveloperError} `leyyo.cli.reset.published`.
 */
function refusePublished(
  shell: Shell,
  root: string,
  version: string,
  registries: Readonly<Record<string, string>>,
): void {
  const major = parseSemver(version)?.numbers[0];
  const names = new Set<string>();
  for (const file of versionFiles(root)) {
    const name = readPackage(path.join(root, file))?.name;
    if (name !== undefined) {
      names.add(name);
    }
  }
  const found: string[] = [];
  for (const name of names) {
    for (const [key, url] of Object.entries(registries)) {
      const versions = versionsOf(shell, root, name, url);
      const above = versions.filter((v) => (parseSemver(v)?.numbers[0] ?? 0) > (major ?? 0));
      if (above.length > 0) {
        log.warn('a higher major is published: npm refuses this version as the latest', {
          package: name,
          registry: key,
          version,
          published: above.at(-1),
        });
      }
      for (const published of versions) {
        if (
          parseSemver(published)?.numbers[0] === major &&
          compareSemver(published, version) >= 0
        ) {
          found.push(`${name}@${published} (${key})`);
        }
      }
    }
  }
  if (found.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.reset.published',
      `The registry already has these versions at or above ${version}: ${found.join(', ')}`,
      {
        root,
        version,
        found,
        hint: `After a reset to ${version} the ranges are ^${version}; npm would resolve them to these older builds, and leyyo publish would skip ${version} where it is published already. Nothing was changed.`,
        fix: `Reset to a version above every one of that major on the registries (e.g. the next minor or major), or remove those versions from the registry first (npm unpublish <name>@<version> on Verdaccio).`,
      },
    );
  }
}

/** The versions of a package on a registry; none when it does not answer or know the package. */
function versionsOf(shell: Shell, root: string, name: string, url: string): string[] {
  let output: string;
  try {
    output = shell.capture(
      'npm',
      ['view', name, 'versions', '--json', ...registryArgs(name, url), '--loglevel', 'error'],
      root,
      REGISTRY_TIMEOUT_MS,
    );
  } catch {
    return [];
  }
  try {
    const versions: unknown = JSON.parse(output === '' ? '[]' : output);
    // One version comes as a string, several as an array.
    const list: unknown[] = Array.isArray(versions) ? versions : [versions];
    return list.filter((v): v is string => typeof v === 'string');
  } catch {
    return [];
  }
}

/** Whether the only unstaged change of a version file is its version (and the lock's entries). */
function isVersionOnly(shell: Shell, root: string, file: string): boolean {
  const staged = tryGit(shell, root, 'show', `:${file}`);
  const full = path.join(root, file);
  if (staged === undefined || !fs.existsSync(full)) {
    return false;
  }
  try {
    return (
      JSON.stringify(withoutVersions(JSON.parse(staged))) ===
      JSON.stringify(withoutVersions(JSON.parse(fs.readFileSync(full, 'utf8'))))
    );
  } catch {
    return false;
  }
}

/** The error of versions that do not fit what changed, which commit cannot fix itself. */
function versionError(root: string, problems: readonly string[]): DeveloperError {
  return new DeveloperError(
    'leyyo.cli.commit.versions',
    `The versions do not fit what changed: ${problems.join('; ')}`,
    {
      root,
      problems,
      hint: 'Packages version on their own: commit raises the packages that changed, but it never puts back the version of a package that did not change, and it cannot read a version that is no semver.',
      fix: 'Put back the version of an unchanged package (git checkout HEAD -- <file>), or stage a change of it; correct a version that is no semver; then commit again.',
    },
  );
}

/**
 * The changed, staged or new files of `root`, as `git status` names them. A line is two status
 * letters, a space and the path; the captured text comes trimmed, so the first line has lost the
 * space of a file that is changed and not staged (` M path` → `M path`).
 */
function changedOf(shell: Shell, root: string): string[] {
  return linesOf(shell.capture('git', ['status', '--porcelain'], root)).map((l) =>
    l.slice(l.charAt(2) === ' ' ? 3 : 2),
  );
}

/** Options of `publish`. */
export interface PublishLocalOptions {
  /** The registry key; `verdaccio` by default. */
  readonly registry?: string;
  /** The URLs by key; the defaults when left out. */
  readonly registries?: Readonly<Record<string, string>>;
  /** The commit message when there are changes; without one, changes stop the publish. */
  readonly message?: string;
  /** Minifies `dist` before publishing (`leyyo minify`). */
  readonly isMinified?: boolean;
  /** Builds and runs the load check, then only lists what would be published. */
  readonly isDryRun?: boolean;
}

/** A package to publish: its name and version and the folder npm publishes. */
export interface PublishTarget {
  readonly label: string;
  readonly dir: string;
}

/** The published packages of a project and the folders npm publishes them from. */
export function publishTargets(root: string): {
  readonly name: string;
  readonly version: string;
  readonly dir: string;
  readonly isPrivate: boolean;
}[] {
  const rootPackage = readPackage(path.join(root, 'package.json'));
  const isComponent = (keywords: readonly string[] | undefined): boolean =>
    (keywords ?? []).some((k) => COMPONENT_TYPES.includes(k));
  const fromNg = (
    dir: string,
  ): { name: string; version: string; dir: string; isPrivate: boolean }[] => {
    const projects = path.join(dir, 'projects');
    if (!fs.existsSync(projects)) {
      return [];
    }
    return fs.readdirSync(projects).flatMap((name) => {
      const pkg = readPackage(path.join(projects, name, 'package.json'));
      return pkg?.name === undefined || pkg.version === undefined
        ? []
        : [
            {
              name: pkg.name,
              version: pkg.version,
              dir: path.join(dir, 'dist', name),
              isPrivate: pkg.private === true,
            },
          ];
    });
  };
  const of = (
    dir: string,
  ): { name: string; version: string; dir: string; isPrivate: boolean }[] => {
    const pkg = readPackage(path.join(dir, 'package.json'));
    if (!isComponent(pkg?.keywords)) {
      return [];
    }
    if (pkg?.keywords?.includes('x-ng-component') === true) {
      return fromNg(dir);
    }
    return pkg?.name === undefined || pkg.version === undefined
      ? []
      : [{ name: pkg.name, version: pkg.version, dir, isPrivate: pkg.private === true }];
  };
  return rootPackage?.workspaces === undefined
    ? of(root)
    : rootPackage.workspaces.flatMap((w) => of(path.join(root, w)));
}

/**
 * The Vitest options a release adds to `npm test`: the summary `leyyo-build coverage` reads. The
 * release only measures: the project's coverage thresholds are its `test:coverage` gate, not a
 * condition of `npm test`, so they are set to 0 here.
 */
const COVERAGE_ARGS = [
  '--',
  '--coverage',
  '--coverage.reporter=json-summary',
  '--coverage.reporter=text-summary',
  ...['lines', 'functions', 'branches', 'statements'].map((k) => `--coverage.thresholds.${k}=0`),
];

/**
 * The arguments of the release's `npm test`: with coverage when the test script ends in
 * `vitest run` (the options go to its last command), so the coverage of the release is measured
 * on the commit it publishes; a script of another runner is run as it is.
 */
function testArgs(root: string): string[] {
  const script = readPackage(path.join(root, 'package.json'))?.scripts?.['test'];
  return typeof script === 'string' && /\bvitest run\b[^&|;]*$/.test(script)
    ? ['test', ...COVERAGE_ARGS]
    : ['test'];
}

/** The root script that runs the project's tests against its built packages. */
const DIST_TEST = 'test:dist';

/**
 * Whether the root package of the project has a `test:dist` script: its tests run against the
 * built (bundled, minified) packages instead of the sources. A release runs it after the build
 * and the minify, on what it is about to publish; no other command does (`leyyo check` tests the
 * sources), so a project whose script fails would not notice it otherwise.
 */
function hasDistTest(root: string): boolean {
  const script = readPackage(path.join(root, 'package.json'))?.scripts?.[DIST_TEST];
  return typeof script === 'string' && script.trim() !== '';
}

/**
 * Writes the coverage of every package of the project (`coverage/leyyo.coverage.json`, site-32),
 * published in this run or not, with `leyyo-build coverage` of the project's `@leyyo/build`, from
 * the coverage of the release's `npm test`: a package published earlier gets the numbers of the
 * same run. A project without `@leyyo/build` or without a coverage summary goes on without the
 * file; a package the summary has no file of (an Angular build output) is warned about and
 * published all the same.
 */
function writeCoverage(shell: Shell, root: string, targets: readonly PublishTarget[]): void {
  const bin = path.join(root, 'node_modules', '.bin', 'leyyo-build');
  if (!fs.existsSync(bin)) {
    log.info('coverage not written, no @leyyo/build', { project: path.basename(root) });
    return;
  }
  if (!fs.existsSync(path.join(root, 'coverage', 'coverage-summary.json'))) {
    log.info('coverage not written, no coverage summary', { project: path.basename(root) });
    return;
  }
  for (const p of targets) {
    try {
      shell.run(bin, ['coverage'], p.dir);
    } catch (e) {
      log.warn('coverage not written', { package: p.label, error: e });
    }
  }
}

/**
 * Publishes a project: commits its changes first (with `message`, else stops), pushes, checks
 * that the tree matches the pushed commit, then runs `npm test` (with coverage, `testArgs`) and
 * `npm run build`, minifies when asked, checks that every package loads from its build
 * (`loadCheck`), runs `npm run test:dist` when the root package has that script (the tests against
 * the built packages; a failure stops the release before anything is published), writes the coverage of every package (`writeCoverage`) and publishes every
 * component whose version is not in the registry yet, in the order of the workspaces. Private
 * packages are skipped. Answers what it published.
 * @throws {DeveloperError} `leyyo.cli.publish.changes` for changes without a message,
 * `leyyo.cli.publish.unknown-registry`, `leyyo.cli.publish.load-failed`,
 * `leyyo.cli.publish.summary-stale`, and the errors of
 * `cleanCheck`.
 */
export async function publish(
  shell: Shell,
  root: string,
  options: PublishLocalOptions = {},
): Promise<PublishTarget[]> {
  const key = options.registry ?? 'verdaccio';
  const url = (options.registries ?? DEFAULT_REGISTRIES)[key];
  if (url === undefined) {
    throw new DeveloperError('leyyo.cli.publish.unknown-registry', `No registry ${key}`, {
      registry: key,
      known: Object.keys(options.registries ?? DEFAULT_REGISTRIES),
      hint: '--registry takes a registry key, not a URL: one of registry.available in cluster.yaml, or verdaccio without a cluster.',
      fix: 'Use one of the known keys (leyyo publish --registry verdaccio), or add the key and its URL under registry.available in cluster.yaml.',
    });
  }
  const pendingOf = (): PublishTarget[] => {
    const pending: PublishTarget[] = [];
    for (const target of publishTargets(root)) {
      const label = `${target.name}@${target.version}`;
      if (target.isPrivate) {
        log.info('skip, private', { package: label });
      } else if (isPublished(shell, root, label, url)) {
        log.info('skip, already published', { package: label, registry: key });
      } else {
        pending.push({ label, dir: target.dir });
      }
    }
    return pending;
  };
  if (options.isDryRun === true) {
    // Every command of a dry run goes through a shell that refuses to publish, commit or push.
    const dry = dryShellOf(shell);
    // What a release needs from the registry is read in a dry run too (common-1595).
    releaseCheck(dry, root, url);
    const pending = pendingOf();
    if (pending.length > 0) {
      dry.run('npm', ['run', 'build'], root);
      loadCheck(dry, pending);
      summaryCheck(pending);
      if (hasDistTest(root)) {
        log.info('would run', { script: DIST_TEST, after: 'the build and the minify' });
      }
    }
    for (const p of pending) {
      log.info('would publish', { package: p.label, from: path.relative(root, p.dir) || '.' });
    }
    return pending;
  }
  // Before anything is committed or pushed: a floor to raise is one more change of the commit.
  releaseCheck(shell, root, url);
  const changes = shell.capture('git', ['status', '--porcelain'], root);
  if (changes !== '') {
    if (options.message === undefined) {
      throw new DeveloperError(
        'leyyo.cli.publish.changes',
        'There are changes; stage them and give a message (leyyo publish -m "<message>"), or commit them',
        {
          files: changes.split('\n'),
          hint: 'A package is published only from a pushed commit, so the working tree must be clean.',
          fix: 'Stage the files of the commit (git add <files>) and commit them (leyyo commit "<message>"), or let publish commit what is staged: leyyo publish -m "<message>".',
        },
      );
    }
    commit(shell, root, options.message);
  }
  if (
    tryGit(shell, root, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}') !==
    undefined
  ) {
    shell.run('git', ['push'], root);
  }
  cleanCheck(shell, root);
  const pending = pendingOf();
  if (pending.length === 0) {
    log.info('nothing to publish', { registry: key });
    return [];
  }
  shell.run('npm', testArgs(root), root);
  shell.run('npm', ['run', 'build'], root);
  if (options.isMinified === true) {
    await minify(root);
  }
  loadCheck(shell, pending);
  summaryCheck(pending);
  if (hasDistTest(root)) {
    // A failure is the shell's error of the command, as for `npm test`; nothing is published yet.
    shell.run('npm', ['run', DIST_TEST], root);
  }
  writeCoverage(
    shell,
    root,
    publishTargets(root).map((t) => ({ label: `${t.name}@${t.version}`, dir: t.dir })),
  );
  for (const p of pending) {
    const rel = path.relative(root, p.dir);
    try {
      // The leading ./ keeps npm from reading the path as a GitHub repository.
      shell.run(
        'npm',
        ['publish', rel === '' ? '.' : `./${rel}`, ...registryArgs(p.label, url)],
        root,
      );
    } catch (e) {
      // npm refuses a version the registry has: another run published it meanwhile, or the
      // registry answered late. It is there, so the run goes on with the next package.
      let isThere = false;
      try {
        isThere = isPublished(shell, root, p.label, url);
      } catch {
        // No clear answer: the refusal of npm stands.
      }
      if (!isThere) {
        throw e;
      }
      log.warn('skip, npm refused a version the registry has already', {
        package: p.label,
        registry: key,
      });
      continue;
    }
    log.info('published', { package: p.label, registry: key });
  }
  return pending;
}

/**
 * The shell of a dry run: it refuses every command that would leave the machine or the tree as a
 * release does (`npm publish` without `--dry-run`, `npm unpublish`, `git commit`, `git push`,
 * `git tag`), so a dry run can never publish, whatever runs inside it (03b-01).
 */
export function dryShellOf(shell: Shell): Shell {
  const refuse = (command: string, args: readonly string[]): void => {
    const [verb] = args;
    const isWrite =
      (command === 'npm' &&
        ((verb === 'publish' && !args.includes('--dry-run')) || verb === 'unpublish')) ||
      (command === 'git' && (verb === 'commit' || verb === 'push' || verb === 'tag'));
    if (isWrite) {
      throw new DeveloperError(
        'leyyo.cli.publish.dry-run-write',
        `A dry run refused to run ${[command, ...args].join(' ')}`,
        {
          command: [command, ...args].join(' '),
          hint: 'A dry run only builds, checks and lists what would be published; a command that publishes, commits or pushes is refused, so a dry run never releases anything.',
          fix: 'This is a defect of leyyo publish: report it with the command above. Run leyyo publish without --dry-run to release.',
        },
      );
    }
  };
  return {
    capture: (command, args, cwd, timeoutMs) => {
      refuse(command, args);
      return shell.capture(command, args, cwd, timeoutMs);
    },
    run: (command, args, cwd, env, timeoutMs) => {
      refuse(command, args);
      shell.run(command, args, cwd, env, timeoutMs);
    },
  };
}

/**
 * What the registry must say before a release commits anything: the floors of the ranges and the
 * latest versions.
 * @throws {DeveloperError} `leyyo.cli.publish.floor`, `leyyo.cli.publish.below-latest`.
 */
export function releaseCheck(shell: Shell, root: string, url: string): void {
  checkFloors(shell, root, url);
  checkLatest(shell, root, url);
}

/**
 * Checks the floors of the `@leyyo/*` ranges (and those of the package's own scope) of every
 * published package of the project (`floorCheck`): each name a package imports from a dependency
 * or peer must exist in the lowest version of the registry its range accepts, or an application
 * whose lock holds that version breaks at start after it upgrades (Y5-08, common-1595). It runs in
 * `leyyo publish` (and its dry run), not in `leyyo commit`: it needs the registry, which a commit
 * never asks, and a release is where a range reaches the applications.
 * @throws {DeveloperError} `leyyo.cli.publish.floor` naming each package, import and range.
 */
function checkFloors(shell: Shell, root: string, url: string): void {
  const targets = publishTargets(root).filter(
    (t) => !t.isPrivate && fs.existsSync(path.join(t.dir, 'src')),
  );
  const problems = floorCheck.check(shell, root, targets, { url });
  if (problems.length === 0) {
    return;
  }
  const lines = problems.map(
    (p) =>
      `${p.package} imports ${p.missing.join(', ')} from ${p.dependency}${p.entry === '.' ? '' : p.entry.slice(1)}, which ${p.floor === undefined ? `has no version on the registry in ${p.range}` : `${p.floor} (the lowest version of ${p.range}) does not export`}; raise ${p.kind}.${p.dependency} in ${p.file}${p.raiseTo === undefined ? '' : ` to ${p.raiseTo}`}`,
  );
  throw new DeveloperError(
    'leyyo.cli.publish.floor',
    `The lowest versions some ranges accept lack names the packages import: ${lines.join('; ')}`,
    {
      root,
      problems,
      hint: 'npm keeps the version a lock holds while it is in the range, so an application that upgrades this package may still run the lowest version the range accepts; a name that version lacks breaks the application at start. Nothing was committed, pushed or published.',
      fix: 'Raise each range named above (to the installed version the build used, where it is named), stage and commit it, then run leyyo publish again.',
    },
  );
}

/**
 * Refuses a release below the `latest` of the registry (`create-leyyo` 2.0.107 while npm has
 * 4.1.53): npm refuses it only at the publish itself, after the commit and the push, and
 * `npm install <name>` would keep giving the higher one. A package the registry does not know, or
 * a registry that does not answer, is not judged here.
 * @throws {DeveloperError} `leyyo.cli.publish.below-latest` naming each package.
 */
function checkLatest(shell: Shell, root: string, url: string): void {
  const below: string[] = [];
  for (const target of publishTargets(root).filter((t) => !t.isPrivate)) {
    let latest: string;
    try {
      latest = shell.capture(
        'npm',
        ['view', target.name, 'version', ...registryArgs(target.name, url), '--loglevel', 'error'],
        root,
        REGISTRY_TIMEOUT_MS,
      );
    } catch {
      continue;
    }
    if (parseSemver(latest) !== undefined && compareSemver(latest, target.version) > 0) {
      below.push(`${target.name}@${target.version} (latest is ${latest})`);
    }
  }
  if (below.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.publish.below-latest',
      `The registry has a higher latest version: ${below.join(', ')}`,
      {
        root,
        packages: below,
        hint: 'npm refuses to make a lower version the latest one, and npm install would keep giving the higher one. Nothing was committed, pushed or published.',
        fix: 'Pull the newer version when this checkout is behind. Else raise the version above the latest (leyyo reset <x.y.z>), or publish this one by hand under a tag and move the tag: npm publish --tag next, then npm dist-tag add <name>@<version> latest.',
      },
    );
  }
}

/**
 * Checks that every package with a built manifest has the summary of that manifest beside it
 * (`dist/leyyo.summary.json`, `manifestSummaries`): a running service reads only the summary at
 * its start, so a package published without it, or with a stale one, starts with the wrong
 * namespace or project. A package without a built manifest is not judged.
 * @throws {DeveloperError} `leyyo.cli.publish.summary-stale` naming the packages.
 */
function summaryCheck(targets: readonly PublishTarget[]): void {
  const stale = targets.flatMap((t) => {
    const problem = manifestSummaries.problemOf(t.dir);
    return problem === undefined ? [] : [`${t.label}: ${SUMMARY_FILE} ${problem}`];
  });
  if (stale.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.publish.summary-stale',
      `The summary of the manifest is missing or stale: ${stale.join('; ')}`,
      {
        packages: stale,
        hint: `The build writes ${SUMMARY_FILE} from ${MANIFEST_FILE} in the same run (leyyo-build manifest); an older @leyyo/build writes only the manifest.`,
        fix: 'Update @leyyo/build (leyyo update), run npm run build and publish again.',
      },
    );
  }
}

/** What the load check prints before the error of a package that does not load. */
const LOAD_FAILED = 'LEYYO_LOAD_FAILED:';

/**
 * Imports the package (`process.argv[1]`) and exits at once, so timers it starts never hold the
 * process; a failure is printed after `LOAD_FAILED`.
 */
const LOAD_SCRIPT = `try { await import(process.argv[1]); process.exit(0); } catch (e) { process.stdout.write('${LOAD_FAILED}' + (e instanceof Error ? e.message : String(e))); process.exit(0); }`;

/**
 * Imports every package from its build in a plain Node.js process, the way an application loads
 * it. Vitest hides the CommonJS interop of Node.js, so a named import of a CommonJS module that
 * Node.js refuses (`Named export 'X' not found`) passes the tests and fails only here. A package
 * with an `exports` map is imported by its own name, else its `main` (`index.js`) by path. Angular
 * libraries (a peer of `@angular/core`) are skipped: they need the Angular compiler to load.
 * @throws {DeveloperError} `leyyo.cli.publish.load-failed` naming the package and its error.
 */
function loadCheck(shell: Shell, targets: readonly PublishTarget[]): void {
  for (const target of targets) {
    const pkg = readPackage(path.join(target.dir, 'package.json'));
    if (pkg?.peerDependencies?.['@angular/core'] !== undefined) {
      log.info('skip load check, Angular library', { package: target.label });
      continue;
    }
    const specifier =
      pkg?.exports !== undefined && pkg.name !== undefined
        ? pkg.name
        : pathToFileURL(path.join(target.dir, pkg?.main ?? 'index.js')).href;
    const output = shell.capture(
      'node',
      ['--input-type=module', '-e', LOAD_SCRIPT, specifier],
      target.dir,
    );
    const at = output.indexOf(LOAD_FAILED);
    if (at !== -1) {
      const error = output.slice(at + LOAD_FAILED.length);
      throw new DeveloperError(
        'leyyo.cli.publish.load-failed',
        `${target.label} does not load from its build: ${error}`,
        {
          package: target.label,
          error,
          hint: 'The build is imported in plain Node.js as an application would; tests pass named imports of CommonJS that Node.js refuses.',
          fix: "Fix the import named in the error, e.g. import pkg from 'x'; const { X } = pkg; for a CommonJS module, then npm run build and publish again.",
        },
      );
    }
    log.info('loads', { package: target.label });
  }
}

/**
 * Whether the registry at `url` has the package version `label` (`name@version`). Only an answer
 * that the registry has no such version (`E404`) counts as missing; any other failure (no answer
 * in `timeoutMs`, a refused connection, an error of the registry) is thrown, since reading it as
 * missing would publish a version that is there already. `timeoutMs` bounds the question (the
 * default of `capture`).
 * @throws {CliCommandError} when the registry gives no clear answer.
 */
export function isPublished(
  shell: Shell,
  root: string,
  label: string,
  url: string,
  timeoutMs?: number,
): boolean {
  try {
    return (
      shell.capture(
        'npm',
        ['view', label, 'version', ...registryArgs(label, url), '--loglevel', 'error'],
        root,
        timeoutMs,
      ) !== ''
    );
  } catch (e) {
    if (isNotFound(e)) {
      return false;
    }
    throw e;
  }
}
