import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError, logger } from '@leyyo/core';
import type { Shell } from '../shell.ts';
import { cleanCheck, guardProblems, tryGit } from './git.ts';
import { minify } from './minify.ts';
import { bump, readPackage, versionFiles } from './version.ts';

const log = logger.named('leyyo.cli.Release');

/** Where packages are published by default, by registry key. */
export const DEFAULT_REGISTRIES: Readonly<Record<string, string>> = {
  verdaccio: 'http://localhost:4873',
  npm: 'https://registry.npmjs.org',
};

/** The keywords of the published component types (leyyo rule `key`). */
const COMPONENT_TYPES = ['x-be-component', 'x-nj-component', 'x-ng-component', 'x-js-component'];

/** Options of `commit`. */
export interface CommitOptions {
  /** Commits only what is staged, without `git add -A`. */
  readonly isStagedOnly?: boolean;
}

/** What `commit` did. */
export interface CommitResult {
  /** The version raised before the commit, when it was not raised yet. */
  readonly bumped: string | undefined;
  /** New files the commit added. */
  readonly added: readonly string[];
}

/**
 * Commits a project: stops without changes; adds every file (`git add -A`, the `.gitignore`
 * decides) unless only the staged ones go; raises the build number when the versions are not
 * above HEAD (and stages the version files); commits with the message. The hook checks again.
 * @throws {DeveloperError} `leyyo.cli.commit.nothing`, `leyyo.cli.commit.no-message`.
 */
export function commit(
  shell: Shell,
  root: string,
  message: string,
  options: CommitOptions = {},
): CommitResult {
  if (message.trim() === '') {
    throw new DeveloperError('leyyo.cli.commit.no-message', 'A commit needs a message');
  }
  const status = shell.capture('git', ['status', '--porcelain'], root);
  if (status === '') {
    throw new DeveloperError('leyyo.cli.commit.nothing', `Nothing to commit in ${root}`, { root });
  }
  const added = status
    .split('\n')
    .filter((line) => line.startsWith('??'))
    .map((line) => line.slice(3));
  if (options.isStagedOnly !== true) {
    for (const file of added) {
      log.info('new file', { file });
    }
    shell.run('git', ['add', '-A'], root);
  }
  let bumped: string | undefined;
  if (guardProblems(shell, root, false).length > 0) {
    bumped = bump(root, 'build').to;
    const files = [...versionFiles(root)];
    if (fs.existsSync(path.join(root, 'package-lock.json'))) {
      files.push('package-lock.json');
    }
    shell.run('git', ['add', ...files], root);
    log.info('version raised', { version: bumped });
  }
  shell.run('git', ['commit', '-m', message], root);
  return { bumped, added: options.isStagedOnly === true ? [] : added };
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
  /** Only lists what would be published. */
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
 * when asked and publishes every component whose version is not in the registry yet, in the
 * order of the workspaces. Private packages are skipped. Answers what it published.
 * @throws {DeveloperError} `leyyo.cli.publish.changes` for changes without a message,
 * `leyyo.cli.publish.unknown-registry`, and the errors of `cleanCheck`.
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
        'There are changes; give a message (leyyo publish -m "<message>") or commit them',
        { files: changes.split('\n') },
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
  for (const p of pending) {
    const rel = path.relative(root, p.dir);
    // The leading ./ keeps npm from reading the path as a GitHub repository.
    shell.run('npm', ['publish', rel === '' ? '.' : `./${rel}`, '--registry', url], root);
    log.info('published', { package: p.label, registry: key });
  }
  return pending;
}

function isPublished(shell: Shell, root: string, label: string, url: string): boolean {
  try {
    return (
      shell.capture(
        'npm',
        ['view', label, 'version', '--registry', url, '--loglevel', 'error'],
        root,
      ) !== ''
    );
  } catch {
    return false;
  }
}
