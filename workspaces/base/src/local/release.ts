import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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
    throw new DeveloperError('leyyo.cli.commit.no-message', 'A commit needs a message', {
      hint: 'leyyo commit takes the message from its words, -m, or the one staged with leyyo stage; none was given.',
      fix: 'Give a message: leyyo commit "fix the retry delay", or stage one first with leyyo stage "<message>".',
    });
  }
  const status = shell.capture('git', ['status', '--porcelain'], root);
  if (status === '') {
    throw new DeveloperError('leyyo.cli.commit.nothing', `Nothing to commit in ${root}`, {
      root,
      hint: 'git status shows no changed or new file, so there is nothing for a commit to hold.',
      fix: 'Change a file first, or check that the files you expect are not ignored by .gitignore.',
    });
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
        'There are changes; give a message (leyyo publish -m "<message>") or commit them',
        {
          files: changes.split('\n'),
          hint: 'A package is published only from a pushed commit, so the working tree must be clean.',
          fix: 'Commit them first (leyyo commit "<message>"), or let publish commit them: leyyo publish -m "<message>".',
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
