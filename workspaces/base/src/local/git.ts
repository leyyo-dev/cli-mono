import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError, logger } from '@leyyo/core';
import { compareSemver, packageJson, type PackageJsonFile, parseSemver } from '@leyyo/cli-manifest';
import type { Shell } from '../shell.ts';
import { changedPackages, versionFiles, withoutVersions } from './version.ts';
import { FQN } from '../leyyo/namespace.ts';

/** Answers a git question, `undefined` when git fails (no HEAD, no upstream, ...). */
export function tryGit(shell: Shell, root: string, ...args: string[]): string | undefined {
  try {
    return shell.capture('git', args, root);
  } catch {
    return undefined;
  }
}

/** The top folder of the git repository `pwd` is in; `undefined` outside one. */
export function gitRoot(shell: Shell, pwd: string): string | undefined {
  return tryGit(shell, pwd, 'rev-parse', '--show-toplevel');
}

/** What is wrong with a version file about to be committed. */
export type GuardProblemKind = 'not-raised' | 'stray' | 'invalid' | 'reset';

/** The environment variable `leyyo reset` sets for its commit: the version it set. */
export const RESET_ENV = 'LEYYO_RESET';

/**
 * The file in the git folder where `leyyo reset` leaves the version of its commit, for that one
 * commit: the guard counts `LEYYO_RESET` only when this file holds the same version, and removes
 * it as it reads it. So a `LEYYO_RESET` left exported in a shell never makes a later commit a
 * reset.
 */
export const RESET_FILE = 'leyyo-reset';

const log = logger.named(FQN.of('Guard'));

/** The file of the commit message `leyyo stage` keeps for the next commit, in the git folder. */
export const STAGED_FILE = 'leyyo-staged';

/**
 * The git folder of `root` without running git: `.git` itself, or the folder a `.git` file points
 * to (`gitdir: ...`) in a linked worktree or a submodule; `undefined` outside a repository.
 */
export function gitDirOf(root: string): string | undefined {
  const dotGit = path.join(root, '.git');
  if (!fs.existsSync(dotGit)) {
    return undefined;
  }
  if (fs.statSync(dotGit).isDirectory()) {
    return dotGit;
  }
  const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
  return match?.[1] === undefined ? undefined : path.resolve(root, match[1].trim());
}

/** The path of `STAGED_FILE` in the git folder of `root`; `undefined` outside a repository. */
export function stagedFileOf(root: string): string | undefined {
  const dir = gitDirOf(root);
  return dir === undefined ? undefined : path.join(dir, STAGED_FILE);
}

/** The path of `RESET_FILE` in the git folder of `root`; `undefined` outside a repository. */
export function resetFileOf(shell: Shell, root: string): string | undefined {
  const dir = tryGit(shell, root, 'rev-parse', '--git-dir');
  return dir === undefined || dir.trim() === ''
    ? undefined
    : path.resolve(root, dir.trim(), RESET_FILE);
}

/**
 * The reset of the commit being made: the version of `LEYYO_RESET` when `leyyo reset` left the
 * same version in `RESET_FILE`, `undefined` otherwise. The file is removed as it is read, so it
 * serves one commit; a `LEYYO_RESET` without it is ignored with a warning.
 */
export function takeReset(
  shell: Shell,
  root: string,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): string | undefined {
  const given = env[RESET_ENV] ?? '';
  const file = resetFileOf(shell, root);
  let token = '';
  if (file !== undefined) {
    try {
      token = fs.readFileSync(file, 'utf8').trim();
      fs.rmSync(file, { force: true });
    } catch {
      // No reset is running.
    }
  }
  if (given === '') {
    return undefined;
  }
  if (token !== given) {
    log.warn('LEYYO_RESET is set, but no leyyo reset makes this commit; it is ignored', {
      reset: given,
      hint: `Only leyyo reset sets ${RESET_ENV}, for its own commit; one left in the shell would let any commit pass as a reset.`,
      fix: `unset ${RESET_ENV}`,
    });
    return undefined;
  }
  return given;
}

/** A version file whose version does not fit what changed. */
export interface GuardProblem {
  readonly file: string;
  readonly kind: GuardProblemKind;
  readonly message: string;
}

/** The non-empty lines of a git answer. */
export function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== '');
}

/**
 * The paths of a git answer given with `-z`: NUL-separated and never quoted, so a path with
 * non-ASCII letters or spaces comes as it is (`core.quotePath` quotes them otherwise).
 */
function pathsOf(text: string): string[] {
  return text.split('\0').filter((p) => p !== '');
}

/**
 * The files `git diff` names, with its arguments: every path as it is (`-z`), and a moved file
 * under both its old and its new path (`--no-renames`), so the package it left counts too.
 */
export function diffPaths(shell: Shell, root: string, ...args: string[]): string[] {
  return pathsOf(
    shell.capture('git', ['diff', '--name-only', '--no-renames', '-z', ...args], root),
  );
}

/**
 * The version files whose package changed against HEAD (`changedPackages`): in the index when
 * `isStaged`, otherwise in the working tree (new files included).
 */
export function changedVersionFiles(shell: Shell, root: string, isStaged: boolean): string[] {
  const files = isStaged
    ? diffPaths(shell, root, '--cached')
    : [
        ...diffPaths(shell, root, 'HEAD'),
        ...pathsOf(
          shell.capture('git', ['ls-files', '-z', '--others', '--exclude-standard'], root),
        ),
      ];
  const head = packageAt(shell, root, 'HEAD');
  const current = isStaged
    ? packageAt(shell, root, '')
    : (file: string): PackageJsonFile | undefined =>
        packageJson.read(path.dirname(path.join(root, file)));
  const isVersionOnly = (file: string): boolean => {
    const [before, after] = [head(file), current(file)];
    return (
      before !== undefined &&
      after !== undefined &&
      JSON.stringify(withoutVersions(before)) === JSON.stringify(withoutVersions(after))
    );
  };
  return changedPackages(root, files, isVersionOnly, versionFiles(root, current));
}

/**
 * The problems of the versions about to be committed (leyyo rule `ver`): a package that changed
 * keeps a version not greater than in HEAD (`not-raised`), a package that did not change has
 * another version (`stray`), a version is no semver (`invalid`). Packages version on their own.
 * `isStaged` reads the index, otherwise the working tree. Nothing is checked for the first commit,
 * a merge or a version file that is new. With `reset` (the version `leyyo reset` set, from
 * `LEYYO_RESET`) the commit is a fresh start: it is taken when every package is at that version
 * and only package.json and package-lock.json files are staged, a `reset` problem otherwise.
 */
export function guardProblems(
  shell: Shell,
  root: string,
  isStaged: boolean,
  reset?: string,
): GuardProblem[] {
  if (tryGit(shell, root, 'rev-parse', '--verify', '--quiet', 'HEAD') === undefined) {
    return [];
  }
  if (tryGit(shell, root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD') !== undefined) {
    return [];
  }
  const head = packageAt(shell, root, 'HEAD');
  const current = isStaged
    ? packageAt(shell, root, '')
    : (file: string): PackageJsonFile | undefined =>
        packageJson.read(path.dirname(path.join(root, file)));
  if (reset !== undefined && reset !== '') {
    return resetProblems(shell, root, isStaged, reset, current);
  }
  const changed = new Set(changedVersionFiles(shell, root, isStaged));
  const problems: GuardProblem[] = [];
  for (const file of versionFiles(root, current)) {
    const version = current(file)?.version;
    if (typeof version !== 'string') {
      continue;
    }
    if (parseSemver(version) === undefined) {
      problems.push({ file, kind: 'invalid', message: `"${version}" is not a semver version` });
      continue;
    }
    const before = head(file)?.version;
    if (typeof before !== 'string' || parseSemver(before) === undefined) {
      continue;
    }
    if (changed.has(file) && compareSemver(version, before) <= 0) {
      problems.push({
        file,
        kind: 'not-raised',
        message: `its package changed, but version ${version} is not greater than ${before} in HEAD`,
      });
    } else if (!changed.has(file) && version !== before) {
      problems.push({
        file,
        kind: 'stray',
        message: `nothing of its package changed, but its version moved from ${before} to ${version}`,
      });
    }
  }
  return problems;
}

/**
 * The problems of a reset commit: a version that is not `reset`, a file other than a package.json
 * or package-lock.json; never a version below HEAD, which is what a reset is for.
 */
function resetProblems(
  shell: Shell,
  root: string,
  isStaged: boolean,
  reset: string,
  current: (file: string) => PackageJsonFile | undefined,
): GuardProblem[] {
  if (parseSemver(reset) === undefined) {
    return [{ file: RESET_ENV, kind: 'invalid', message: `"${reset}" is not a semver version` }];
  }
  const problems: GuardProblem[] = [];
  for (const file of versionFiles(root, current)) {
    const version = current(file)?.version;
    if (typeof version === 'string' && version !== reset) {
      problems.push({
        file,
        kind: 'reset',
        message: `a reset to ${reset} leaves its version at ${version}`,
      });
    }
  }
  const files = isStaged ? diffPaths(shell, root, '--cached') : diffPaths(shell, root, 'HEAD');
  for (const file of files) {
    const base = path.posix.basename(file);
    if (base !== 'package.json' && base !== 'package-lock.json') {
      problems.push({
        file,
        kind: 'reset',
        message: 'a reset commits only package.json and package-lock.json files',
      });
    }
  }
  return problems;
}

/**
 * The version of a version file in HEAD (`undefined` without HEAD, a file new since it, or no
 * version there): the base `bump` raises from, so a second run for the same change raises nothing.
 */
export function headVersions(shell: Shell, root: string): (file: string) => string | undefined {
  const head = packageAt(shell, root, 'HEAD');
  return (file) => {
    const version = head(file)?.version;
    return typeof version === 'string' ? version : undefined;
  };
}

/** Reads a package.json at a revision (`HEAD`, or `''` for the index). */
function packageAt(
  shell: Shell,
  root: string,
  rev: string,
): (file: string) => PackageJsonFile | undefined {
  return (file) => {
    const text = tryGit(shell, root, 'show', `${rev}:${file}`);
    try {
      return text === undefined ? undefined : (JSON.parse(text) as PackageJsonFile);
    } catch {
      return undefined;
    }
  };
}

/**
 * Stops a commit whose versions do not fit what changed; the pre-commit hook runs it. `reset`
 * (`takeReset`: `LEYYO_RESET` with the token `leyyo reset` leaves for its own commit) takes a
 * fresh start of every package at one version instead.
 * @throws {DeveloperError} `leyyo.cli.guard.version` with the problems.
 */
export function guard(
  shell: Shell,
  root: string,
  reset: string | undefined = takeReset(shell, root),
): void {
  const problems = guardProblems(shell, root, true, reset);
  if (problems.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.guard.version',
      `Commit stopped: ${problems.map((p) => `${p.file}: ${p.message}`).join('; ')}`,
      {
        problems: problems.map((p) => `${p.file}: ${p.message}`),
        hint: 'Packages version on their own: a commit raises the version of every package it changes above HEAD and leaves the others as they are; the pre-commit hook checks it.',
        fix: 'Raise the changed ones (leyyo bump, or leyyo bump minor|major|patch|beta|rc -w <workspace>) and git add them, put back the version of an unchanged one (git checkout HEAD -- <file>), then commit again; leyyo commit "<message>" raises the changed ones itself.',
      },
    );
  }
}

/**
 * Stops a publish whose working tree does not match a pushed commit: changed, staged or
 * untracked files, no upstream, commits not pushed.
 * @throws {DeveloperError} `leyyo.cli.clean.changes`, `leyyo.cli.clean.no-upstream`,
 * `leyyo.cli.clean.not-pushed`.
 */
export function cleanCheck(shell: Shell, root: string): void {
  const changes = shell.capture('git', ['status', '--porcelain'], root);
  if (changes !== '') {
    throw new DeveloperError('leyyo.cli.clean.changes', 'Commit these files first', {
      files: changes.split('\n'),
      hint: 'A package is published only from a pushed commit, so its gitHead points to code others can see.',
      fix: 'Commit or discard the listed files (leyyo commit "<message>"), push, and run the command again.',
    });
  }
  const upstream = tryGit(
    shell,
    root,
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{upstream}',
  );
  if (upstream === undefined) {
    throw new DeveloperError(
      'leyyo.cli.clean.no-upstream',
      'The branch has no upstream; push it first',
      {
        hint: 'A package is published only from a pushed commit; a branch without an upstream was never pushed.',
        fix: 'Push the branch with an upstream: git push -u origin <branch>, then run the command again.',
      },
    );
  }
  const ahead = Number(shell.capture('git', ['rev-list', '--count', `${upstream}..HEAD`], root));
  if (ahead > 0) {
    throw new DeveloperError(
      'leyyo.cli.clean.not-pushed',
      `${String(ahead)} commit(s) not pushed`,
      {
        upstream,
        ahead,
        hint: 'A package is published only from a pushed commit; local commits are not on the remote yet.',
        fix: 'Push them (git push), then run the command again.',
      },
    );
  }
}
