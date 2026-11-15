import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DeveloperError, logger } from '@leyyo/core';
import type { Shell } from '../shell.ts';
import { cleanCheck, diffPaths, guardProblems, linesOf, RESET_ENV, tryGit } from './git.ts';
import { minify } from './minify.ts';
import {
  bump,
  readPackage,
  reset,
  versionFiles,
  withoutVersions,
  type RaisedVersion,
} from './version.ts';

const log = logger.named('leyyo.cli.Release');

/** Where packages are published by default, by registry key. */
export const DEFAULT_REGISTRIES: Readonly<Record<string, string>> = {
  verdaccio: 'http://localhost:4873',
  npm: 'https://registry.npmjs.org',
};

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
 * unless a version file has another unstaged change. A failed commit (the hook) restores the
 * files it wrote. The files left out are answered.
 * @throws {DeveloperError} `leyyo.cli.commit.nothing`, `leyyo.cli.commit.no-message`,
 * `leyyo.cli.commit.unstaged`, `leyyo.cli.commit.versions` (an unchanged package with another
 * version, a version that is no semver).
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
  const written = new Map<string, string>();
  const toRaise = problems.map((p) => p.file);
  if (toRaise.length > 0) {
    assertStaged(shell, root, versioned);
    for (const file of versioned) {
      written.set(file, fs.readFileSync(path.join(root, file), 'utf8'));
    }
    const result = bump(root, 'build', toRaise);
    raised = result.raised.map((r) => `${r.name ?? r.file}@${r.to}`);
    shell.run('git', ['add', '--', ...result.files], root);
    log.info('version raised', { raised });
  }
  try {
    shell.run('git', ['commit', '-m', message], root);
  } catch (e) {
    // The files were staged as they were on disk, so writing them back and staging them again
    // restores the index too.
    for (const [file, text] of written) {
      fs.writeFileSync(path.join(root, file), text);
    }
    if (written.size > 0) {
      shell.run('git', ['add', '--', ...written.keys()], root);
    }
    throw e;
  }
  return { raised, left: changedOf(shell, root) };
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
 * change. A failed commit restores the files it wrote.
 * @throws {DeveloperError} `leyyo.cli.reset.dirty`, `leyyo.cli.version.invalid`,
 * `leyyo.cli.version.none`.
 */
export function resetCommit(
  shell: Shell,
  root: string,
  version: string,
  message = `Reset every version to ${version}`,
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
  const written = new Map<string, string>();
  for (const file of versioned) {
    written.set(file, fs.readFileSync(path.join(root, file), 'utf8'));
  }
  const result = reset(root, version);
  if (result.files.length === 0) {
    return { moved: [] };
  }
  shell.run('git', ['add', '--', ...result.files], root);
  try {
    shell.run('git', ['commit', '-m', message], root, { ...process.env, [RESET_ENV]: version });
  } catch (e) {
    for (const [file, text] of written) {
      fs.writeFileSync(path.join(root, file), text);
    }
    shell.run('git', ['reset', '-q', '--', ...written.keys()], root);
    throw e;
  }
  return { moved: result.moved };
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

/** The changed, staged or new files of `root`, as `git status` names them. */
function changedOf(shell: Shell, root: string): string[] {
  return linesOf(shell.capture('git', ['status', '--porcelain'], root)).map((l) => l.slice(3));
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
 * Publishes a project: commits its changes first (with `message`, else stops), pushes, checks
 * that the tree matches the pushed commit, then runs `npm test` and `npm run build`, minifies
 * when asked, checks that every package loads from its build (`loadCheck`) and publishes every
 * component whose version is not in the registry yet, in the order of the workspaces. Private
 * packages are skipped. Answers what it published.
 * @throws {DeveloperError} `leyyo.cli.publish.changes` for changes without a message,
 * `leyyo.cli.publish.unknown-registry`, `leyyo.cli.publish.load-failed`, and the errors of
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
    const pending = pendingOf();
    if (pending.length > 0) {
      shell.run('npm', ['run', 'build'], root);
      loadCheck(shell, pending);
    }
    for (const p of pending) {
      log.info('would publish', { package: p.label, from: path.relative(root, p.dir) || '.' });
    }
    return pending;
  }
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
  shell.run('npm', ['test'], root);
  shell.run('npm', ['run', 'build'], root);
  if (options.isMinified === true) {
    await minify(root);
  }
  loadCheck(shell, pending);
  for (const p of pending) {
    const rel = path.relative(root, p.dir);
    // The leading ./ keeps npm from reading the path as a GitHub repository.
    shell.run('npm', ['publish', rel === '' ? '.' : `./${rel}`, '--registry', url], root);
    log.info('published', { package: p.label, registry: key });
  }
  return pending;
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
 * Whether the registry at `url` has the package version `label` (`name@version`); a failure
 * (`E404`) counts as missing. `timeoutMs` bounds the question (the default of `capture`).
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
        ['view', label, 'version', '--registry', url, '--loglevel', 'error'],
        root,
        timeoutMs,
      ) !== ''
    );
  } catch {
    return false;
  }
}
