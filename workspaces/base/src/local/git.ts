import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import type { Shell } from '../shell.ts';
import {
  compareSemver,
  parseSemver,
  readPackage,
  versionFiles,
  type PackageFile,
} from './version.ts';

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

/** A version file that is not raised over HEAD, or the reason the versions do not fit. */
export interface GuardProblem {
  readonly file: string;
  readonly message: string;
}

/**
 * The problems of the versions about to be committed (leyyo rule `ver`): a version file whose
 * version is not greater than in HEAD, a version that is no semver, workspaces with different
 * versions. `staged` reads the index (`git show :file`), otherwise the working files. Nothing is
 * checked for the first commit, a merge or a file that is new.
 */
export function guardProblems(shell: Shell, root: string, staged: boolean): GuardProblem[] {
  if (tryGit(shell, root, 'rev-parse', '--verify', '--quiet', 'HEAD') === undefined) {
    return [];
  }
  if (tryGit(shell, root, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD') !== undefined) {
    return [];
  }
  const read =
    (rev: string) =>
    (file: string): PackageFile | undefined => {
      const text = tryGit(shell, root, 'show', `${rev}:${file}`);
      try {
        return text === undefined ? undefined : (JSON.parse(text) as PackageFile);
      } catch {
        return undefined;
      }
    };
  const current = staged
    ? read('')
    : (file: string): PackageFile | undefined => readPackage(path.join(root, file));
  const problems: GuardProblem[] = [];
  const versions = new Map<string, string>();
  for (const file of versionFiles(root, current)) {
    const version = current(file)?.version;
    if (typeof version !== 'string') {
      continue;
    }
    versions.set(file, version);
    if (parseSemver(version) === undefined) {
      problems.push({ file, message: `"${version}" is not a semver version` });
      continue;
    }
    const head = read('HEAD')(file)?.version;
    if (
      typeof head === 'string' &&
      parseSemver(head) !== undefined &&
      compareSemver(version, head) <= 0
    ) {
      problems.push({ file, message: `version ${version} is not greater than ${head} in HEAD` });
    }
  }
  if (new Set(versions.values()).size > 1) {
    problems.push({
      file: 'workspaces',
      message: `the workspaces must share one version: ${[...versions].map(([f, v]) => `${f}=${v}`).join(', ')}`,
    });
  }
  return problems;
}

/**
 * Stops a commit whose versions are not raised; the pre-commit hook runs it.
 * @throws {DeveloperError} `leyyo.cli.guard.version` with the problems.
 */
export function guard(shell: Shell, root: string): void {
  const problems = guardProblems(shell, root, true);
  if (problems.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.guard.version',
      `Commit stopped: ${problems.map((p) => `${p.file}: ${p.message}`).join('; ')}; raise the version (leyyo bump) and stage it`,
      {
        problems: problems.map((p) => `${p.file}: ${p.message}`),
        hint: 'Every commit raises the version above the one in HEAD, the same in every workspace; the pre-commit hook checks it.',
        fix: 'Run leyyo bump (or leyyo bump minor|major|patch|beta|rc), git add the version files and commit again; leyyo commit "<message>" does both.',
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
