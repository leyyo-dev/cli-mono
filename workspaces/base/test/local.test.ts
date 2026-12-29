import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import type { BaseError, DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import {
  MANIFEST_FILE,
  manifestSummaries,
  SINCE_FILE,
  SUMMARY_FILE,
  type Manifest,
} from '@leyyo/cli-manifest';
import {
  bannerOf,
  changelog,
  CHANGELOG_FILE,
  bump,
  CAPTURE_MAX_BYTES,
  changedVersionFiles,
  cleanCheck,
  cli,
  commit,
  copyAssets,
  changedPackages,
  guard,
  guardProblems,
  installGuard,
  isVersionRange,
  leaves,
  minify,
  nextVersion,
  nodeShell,
  Project,
  publish,
  reset,
  resetCommit,
  resetFileOf,
  gitDirOf,
  stagedFileOf,
  satisfies,
  takeReset,
  versionFiles,
  writeBanners,
  type Shell,
} from '@leyyo/cli';
import { FakeShell, makeCluster } from './fixture.ts';
import { jsonFile, projectFiles } from '@leyyo/cli-manifest';

afterEach(() => {
  logger.$testReset();
});

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`);
};
const read = (file: string): { version?: string } =>
  JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: string };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

/** A real git repository of a monorepo with two workspaces at `version`, committed. */
function makeRepo(version = '1.2.3'): string {
  const root = testKit.tempFolder({}).path;
  write(path.join(root, 'package.json'), {
    name: '@leyyo/demo-mono',
    private: true,
    keywords: ['x-monorepo'],
    workspaces: ['workspaces/a', 'workspaces/b'],
  });
  for (const w of ['a', 'b']) {
    write(path.join(root, 'workspaces', w, 'package.json'), {
      name: `@leyyo/demo-${w}`,
      version,
      keywords: ['x-be-component', 'x-mr-child'],
    });
  }
  write(path.join(root, 'package-lock.json'), {
    packages: { '': {}, 'workspaces/a': { version }, 'workspaces/b': { version } },
  });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'dev@example.com');
  git(root, 'config', 'user.name', 'Dev');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'first');
  return root;
}

/**
 * The shell of the process for git; npm is answered here, never run: `npm view <name> versions`
 * from `views` (by name; a missing name is not known to the registry) and `npm install` by
 * `onInstall`. Every npm command is kept in `npm`.
 */
function npmFake(
  views: Readonly<Record<string, readonly string[]>> = {},
  onInstall: (cwd: string) => void = () => undefined,
): Shell & { readonly npm: string[] } {
  const npm: string[] = [];
  return {
    npm,
    capture(command, args, cwd, timeoutMs) {
      if (command !== 'npm') {
        return nodeShell.capture(command, args, cwd, timeoutMs);
      }
      npm.push(args.join(' '));
      const versions = args[0] === 'view' ? views[args[1] ?? ''] : undefined;
      if (versions === undefined) {
        throw new RangeError('E404');
      }
      return JSON.stringify(versions);
    },
    run(command, args, cwd, env, timeoutMs) {
      if (command !== 'npm') {
        nodeShell.run(command, args, cwd, env, timeoutMs);
        return;
      }
      npm.push(args.join(' '));
      onInstall(cwd);
    },
  };
}

describe('versions', () => {
  test('[cli-t203] the next version by step', () => {
    assert.equal(nextVersion('1.2.3'), '1.2.4');
    assert.equal(nextVersion('1.2.0-beta.1'), '1.2.0-beta.2');
    assert.equal(nextVersion('1.2.0-beta'), '1.2.0-beta.1');
    assert.equal(nextVersion('1.2.3', 'patch'), '1.2.4');
    assert.equal(nextVersion('1.2.3-rc.1', 'patch'), '1.2.3');
    assert.equal(nextVersion('1.2.3', 'minor'), '1.3.0');
    assert.equal(nextVersion('1.2.3', 'major'), '2.0.0');
    assert.equal(nextVersion('1.2.3', 'beta'), '1.2.4-beta.1');
    assert.equal(nextVersion('1.2.4-beta.1', 'beta'), '1.2.4-beta.2');
    assert.equal(nextVersion('1.2.3', '4.0.0'), '4.0.0');
    assert.equal(
      (testTool.errorOf(() => nextVersion('1.2', 'build')) as DeveloperError).code,
      'leyyo.cli.version.invalid',
    );
    assert.equal(
      (testTool.errorOf(() => nextVersion('1.2.3', 'huge')) as DeveloperError).code,
      'leyyo.cli.version.invalid',
    );
  });

  test('[cli-t204] bump raises each package from its own version; the lock follows', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/b/package.json'), {
      name: '@leyyo/demo-b',
      version: '1.2.9',
    });
    testMatch.same(versionFiles(root), ['workspaces/a/package.json', 'workspaces/b/package.json']);
    testMatch.same(bump(root), {
      raised: [
        { file: 'workspaces/a/package.json', name: '@leyyo/demo-a', from: '1.2.3', to: '1.2.4' },
        { file: 'workspaces/b/package.json', name: '@leyyo/demo-b', from: '1.2.9', to: '1.2.10' },
      ],
      kept: [],
      files: [...versionFiles(root), 'package-lock.json'],
    });
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string }>;
    };
    assert.equal(lock.packages['workspaces/b']?.version, '1.2.10');
    testMatch.same(
      bump(root, 'minor', ['workspaces/a/package.json']).raised.map((r) => r.to),
      ['1.3.0'],
    );
    assert.equal(read(path.join(root, 'workspaces/b/package.json')).version, '1.2.10');
    const single = testKit.tempFolder({}).path;
    write(path.join(single, 'package.json'), { name: '@leyyo/x', version: '0.1.0' });
    assert.equal(bump(single).raised[0]?.to, '0.1.1');
    const none = testKit.tempFolder({}).path;
    write(path.join(none, 'package.json'), { name: 'x' });
    assert.equal(
      (testTool.errorOf(() => bump(none)) as DeveloperError).code,
      'leyyo.cli.version.none',
    );
  });

  test('[cli-t762] bump with a lock that is no JSON writes no package.json', () => {
    const root = makeRepo();
    const aFile = path.join(root, 'workspaces/a/package.json');
    const before = fs.readFileSync(aFile, 'utf8');
    fs.writeFileSync(path.join(root, 'package-lock.json'), '<<<<<<< HEAD\n{}\n');
    assert.equal(
      (testTool.errorOf(() => bump(root)) as DeveloperError).code,
      'leyyo.cli.version.broken-lock',
    );
    assert.equal(fs.readFileSync(aFile, 'utf8'), before);
  });

  test('[cli-t205] a range holds a version as npm reads it', () => {
    assert.equal(satisfies('4.1.9', '^4.1.2'), true);
    assert.equal(satisfies('5.0.0', '^4.1.2'), false);
    assert.equal(satisfies('4.1.1', '^4.1.2'), false);
    assert.equal(satisfies('0.2.5', '^0.2.1'), true);
    assert.equal(satisfies('0.3.0', '^0.2.1'), false);
    assert.equal(satisfies('0.0.4', '^0.0.3'), false);
    assert.equal(satisfies('1.2.9', '~1.2.0'), true);
    assert.equal(satisfies('1.3.0', '~1.2.0'), false);
    assert.equal(satisfies('9.0.0', '>=1.0.0'), true);
    assert.equal(satisfies('1.2.3', '1.2.3'), true);
    assert.equal(satisfies('1.2.4', '1.2.3'), false);
    assert.equal(satisfies('1.2.4', '*'), true);
    assert.equal(satisfies('1.3.0-beta.1', '^1.2.0'), false);
    assert.equal(satisfies('1.3.0-beta.2', '^1.3.0-beta.1'), true);
    assert.equal(satisfies('1.2.3', 'latest'), false);
  });

  test('[cli-t206] the packages a change touches; a range left moves and raises its package', () => {
    const files = [
      'workspaces/a/package.json',
      'workspaces/ng/projects/x/package.json',
      'workspaces/ng/projects/y/package.json',
    ];
    const versionOnly = (f: string): boolean => f === 'workspaces/a/package.json';
    const changed = (list: string[]): string[] => changedPackages('/', list, versionOnly, files);
    testMatch.same(changed(['workspaces/a/src/x.ts']), ['workspaces/a/package.json']);
    testMatch.same(changed(['workspaces/a/package.json', 'package-lock.json', 'README.md']), []);
    testMatch.same(changed(['workspaces/ng/projects/x/src/x.ts']), [
      'workspaces/ng/projects/x/package.json',
    ]);
    testMatch.same(changed(['workspaces/ng/angular.json']), files.slice(1));
    testMatch.same(
      changedPackages('/', ['src/x.ts'], () => false, ['package.json']),
      ['package.json'],
    );
    const root = makeRepo('0.1.0');
    write(path.join(root, 'workspaces/b/package.json'), {
      name: '@leyyo/demo-b',
      version: '0.1.0',
      peerDependencies: { '@leyyo/demo-a': '^0.1.0' },
      devDependencies: { '@leyyo/demo-a': '*' },
    });
    // A build number stays in ^0.1.0: b keeps its version.
    assert.equal(bump(root, 'build', ['workspaces/a/package.json']).raised.length, 1);
    // A minor on 0.x leaves it: b gets ^0.2.0 and its build number.
    testMatch.same(bump(root, 'minor', ['workspaces/a/package.json']).raised, [
      { file: 'workspaces/a/package.json', name: '@leyyo/demo-a', from: '0.1.1', to: '0.2.0' },
      { file: 'workspaces/b/package.json', name: '@leyyo/demo-b', from: '0.1.0', to: '0.1.1' },
    ]);
    const b = JSON.parse(fs.readFileSync(path.join(root, 'workspaces/b/package.json'), 'utf8')) as {
      peerDependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    assert.equal(b.peerDependencies['@leyyo/demo-a'], '^0.2.0');
    assert.equal(b.devDependencies['@leyyo/demo-a'], '*');
  });
  test('[cli-t700] an exact pin moves to the new version and raises its package', () => {
    const root = makeRepo('0.1.0');
    write(path.join(root, 'workspaces/b/package.json'), {
      name: '@leyyo/demo-b',
      version: '0.1.0',
      dependencies: { '@leyyo/demo-a': '0.1.0' },
    });
    // Every release of a leaves the pin: b pins the new version and gets its build number, so a
    // package that pins a CLI is released with it (npm create never reuses a CLI npx cached).
    testMatch.same(
      bump(root, 'build', ['workspaces/a/package.json']).raised.map(
        (r) => `${String(r.name)}@${r.to}`,
      ),
      ['@leyyo/demo-a@0.1.1', '@leyyo/demo-b@0.1.1'],
    );
    const b = JSON.parse(fs.readFileSync(path.join(root, 'workspaces/b/package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    assert.equal(b.dependencies['@leyyo/demo-a'], '0.1.1');
  });

  test('[cli-t207] a pre-release is released or moved on as npm raises it', () => {
    // A step whose pre-release this is releases it; npm version gives the same.
    assert.equal(nextVersion('2.0.0-beta.3', 'major'), '2.0.0');
    assert.equal(nextVersion('2.1.0-beta.3', 'major'), '3.0.0');
    assert.equal(nextVersion('1.3.0-beta.1', 'minor'), '1.3.0');
    assert.equal(nextVersion('1.3.1-beta.1', 'minor'), '1.4.0');
    assert.equal(nextVersion('1.3.0-beta.1', 'patch'), '1.3.0');
    // beta to rc of the same version; back to beta only above it.
    assert.equal(nextVersion('1.3.0-beta.2', 'rc'), '1.3.0-rc.1');
    assert.equal(nextVersion('1.3.0-rc.1', 'rc'), '1.3.0-rc.2');
    assert.equal(nextVersion('1.3.0-rc.2', 'beta'), '1.3.1-beta.1');
    assert.equal(nextVersion('1.3.0', 'rc'), '1.3.1-rc.1');
  });

  test('[cli-t208] partial versions, x-ranges, comparator sets, hyphens and || are ranges', () => {
    assert.equal(satisfies('4.3.0', '^4.1'), true);
    assert.equal(satisfies('5.0.0', '^4.1'), false);
    assert.equal(satisfies('4.0.9', '^4.1'), false);
    assert.equal(satisfies('0.3.1', '^0.3'), true);
    assert.equal(satisfies('0.4.0', '^0.3'), false);
    assert.equal(satisfies('1.9.0', '1.x'), true);
    assert.equal(satisfies('2.0.0', '1.x'), false);
    assert.equal(satisfies('1.2.7', '1.2'), true);
    assert.equal(satisfies('1.3.0', '~1.2'), false);
    assert.equal(satisfies('1.5.0', '>=1 <2'), true);
    assert.equal(satisfies('2.0.0', '>=1 <2'), false);
    assert.equal(satisfies('1.5.0', '>= 1.2.0 < 2'), true);
    assert.equal(satisfies('2.3.9', '1.2 - 2.3'), true);
    assert.equal(satisfies('2.4.0', '1.2 - 2.3'), false);
    assert.equal(satisfies('3.1.0', '^1.0.0 || ^3.0.0'), true);
    assert.equal(satisfies('2.1.0', '^1.0.0 || ^3.0.0'), false);
    assert.equal(satisfies('2.0.0', '>1'), true);
    assert.equal(satisfies('1.9.9', '>1'), false);
    assert.equal(satisfies('1.9.9', '<=1'), true);
    assert.equal(satisfies('2.0.0-beta.1', '<2'), false);
    assert.equal(satisfies('2.0.0', 'v2.0.0'), true);
    for (const range of ['^4.1', '1.x', '>=1 <2', '*', '~1', '1.2 - 2', '<2 || >3']) {
      assert.equal(isVersionRange(range), true, range);
    }
    for (const range of ['workspace:*', 'file:../core', 'link:../x', 'latest', 'npm:x@^1']) {
      assert.equal(isVersionRange(range), false, range);
    }
  });

  test('[cli-t209] only version ranges are left; links, paths and tags stay', () => {
    assert.equal(leaves('5.0.0', '^4.1'), true);
    assert.equal(leaves('4.3.0', '^4.1'), false);
    assert.equal(leaves('2.0.0', '>=1 <2'), true);
    for (const range of ['*', 'workspace:*', 'workspace:^1.0.0', 'file:../core-1.0.0.tgz']) {
      assert.equal(leaves('5.0.0', range), false, range);
    }
    for (const range of ['link:../core', 'git+https://github.com/x/y.git', 'latest']) {
      assert.equal(leaves('5.0.0', range), false, range);
    }
    // A cluster project keeps those specifiers and a partial range that still holds.
    const { pwd } = makeCluster({ 'app-mono': [{ name: 'app', version: '1.0.0' }] });
    const file = path.join(pwd('app-mono'), 'workspaces/app/package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const ranges = {
      '@leyyo/a': '^4.1',
      '@leyyo/b': '1.x',
      '@leyyo/c': 'workspace:*',
      '@leyyo/d': 'file:../d',
      '@leyyo/e': '>=1 <2',
      '@leyyo/f': '^4.1',
    };
    fs.writeFileSync(file, JSON.stringify({ ...json, peerDependencies: ranges }));
    const project = new Project(pwd('app-mono'));
    const versions = new Map([
      ['@leyyo/a', '4.2.0'],
      ['@leyyo/b', '1.4.0'],
      ['@leyyo/c', '9.0.0'],
      ['@leyyo/d', '9.0.0'],
      ['@leyyo/e', '1.9.0'],
      ['@leyyo/f', '5.0.0'],
    ]);
    testMatch.same(project.leftBy(versions), ['@leyyo/f@5.0.0']);
    project.useVersions(versions);
    const after = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      peerDependencies: Record<string, string>;
    };
    testMatch.same(after.peerDependencies, { ...ranges, '@leyyo/f': '^5.0.0' });
  });

  test('[cli-t210] bump raises a change once, from HEAD, and never lowers a version', async () => {
    const root = makeRepo('2.0.0');
    const a = path.join(root, 'workspaces/a/package.json');
    write(path.join(root, 'workspaces/a/x.txt'), 'x');
    await cli.one(['bump'], root);
    assert.equal(read(a).version, '2.0.1');
    // A second run for the same change raises nothing.
    await cli.one(['bump'], root);
    assert.equal(read(a).version, '2.0.1');
    // A bigger step is taken from HEAD, then kept by a smaller one.
    await cli.one(['bump', 'minor'], root);
    assert.equal(read(a).version, '2.1.0');
    await cli.one(['bump'], root);
    assert.equal(read(a).version, '2.1.0');
    // A version below the one in the file is refused, and nothing is written.
    await assert.rejects(
      cli.one(['bump', '2.0.0'], root),
      testMatch.error({ code: 'leyyo.cli.version.lower', params: { version: '2.1.0' } }),
    );
    assert.equal(read(a).version, '2.1.0');
    await cli.one(['bump', '3.0.0'], root);
    assert.equal(read(a).version, '3.0.0');
    assert.equal(read(path.join(root, 'workspaces/b/package.json')).version, '2.0.0');
    // Without HEAD versions a step is taken from the file; a lower version is refused too.
    testMatch.same(bump(root, 'build', ['workspaces/a/package.json']).raised[0]?.to, '3.0.1');
    assert.equal(
      (testTool.errorOf(() => bump(root, '1.0.0')) as DeveloperError).code,
      'leyyo.cli.version.lower',
    );
    testMatch.same(bump(root, '3.0.1', ['workspaces/a/package.json']), {
      raised: [],
      kept: [
        { file: 'workspaces/a/package.json', name: '@leyyo/demo-a', from: '3.0.1', to: '3.0.1' },
      ],
      files: [],
    });
  });
});

describe('commit and guard', () => {
  test('[cli-t211] the guard wants the changed packages raised and the others untouched', () => {
    const root = makeRepo();
    const problemsOf = (): unknown =>
      (
        testTool.errorOf(() => {
          guard(nodeShell, root);
        }) as DeveloperError
      ).params['problems'];
    // A file of the monorepo's root changes no package.
    write(path.join(root, 'notes.txt'), 'x');
    git(root, 'add', '-A');
    assert.doesNotThrow(() => {
      guard(nodeShell, root);
    });
    write(path.join(root, 'workspaces/a/src.txt'), 'x');
    git(root, 'add', '-A');
    testMatch.same(problemsOf(), [
      testMatch.text('workspaces/a/package.json: its package changed'),
    ]);
    bump(root, 'build', ['workspaces/a/package.json']);
    git(root, 'add', '-A');
    assert.doesNotThrow(() => {
      guard(nodeShell, root);
    });
    // b did not change, so its version stays.
    write(path.join(root, 'workspaces/b/package.json'), {
      name: '@leyyo/demo-b',
      version: '9.0.0',
      keywords: ['x-be-component', 'x-mr-child'],
    });
    git(root, 'add', '-A');
    testMatch.same(problemsOf(), [
      testMatch.text('workspaces/b/package.json: nothing of its package changed'),
    ]);
    testMatch.same(
      guardProblems(nodeShell, root, true).map((p) => p.kind),
      ['stray'],
    );
  });

  test('[cli-t846] commit names a changed file it left out whole, also as the first line of the status', () => {
    const root = makeRepo();
    // Tracked and changed, not staged: ` M aaa.txt`, the first line of `git status`.
    write(path.join(root, 'aaa.txt'), 'one');
    git(root, 'add', 'aaa.txt');
    commit(nodeShell, root, 'a tracked file');
    write(path.join(root, 'aaa.txt'), 'two');
    write(path.join(root, 'workspaces/a/new.txt'), 'hello');
    git(root, 'add', 'workspaces/a/new.txt');
    testMatch.same(commit(nodeShell, root, 'add a file').left, ['aaa.txt']);
  });

  test('[cli-t212] commit commits what is staged, raises the build number and leaves the rest', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/new.txt'), 'hello');
    write(path.join(root, 'other.txt'), 'not mine');
    git(root, 'add', 'workspaces/a/new.txt');
    const result = commit(nodeShell, root, 'add a file');
    testMatch.same(result, { raised: ['@leyyo/demo-a@1.2.4'], left: ['other.txt'] });
    assert.equal(git(root, 'log', '-1', '--format=%s'), 'add a file');
    assert.equal(git(root, 'status', '--porcelain'), '?? other.txt');
    assert.ok(git(root, 'show', 'HEAD:workspaces/a/package.json').includes('1.2.4'));
    // Packages version on their own: b did not change.
    assert.ok(git(root, 'show', 'HEAD:workspaces/b/package.json').includes('1.2.3'));
    assert.ok(git(root, 'show', 'HEAD:package-lock.json').includes('1.2.4'));
    assert.equal(
      (testTool.errorOf(() => commit(nodeShell, root, 'again')) as DeveloperError).code,
      'leyyo.cli.commit.nothing',
    );
    assert.equal(
      (testTool.errorOf(() => commit(nodeShell, root, ' ')) as DeveloperError).code,
      'leyyo.cli.commit.no-message',
    );
    // A version raised by leyyo bump (not staged) is staged with the commit, and kept.
    write(path.join(root, 'workspaces/a/more.txt'), 'more');
    git(root, 'add', 'workspaces/a/more.txt');
    bump(root, 'minor', ['workspaces/a/package.json']);
    testMatch.same(commit(nodeShell, root, 'minor step'), { raised: [], left: ['other.txt'] });
    assert.ok(git(root, 'show', 'HEAD:workspaces/a/package.json').includes('1.3.0'));
    // Raising a package that did not change is refused.
    write(path.join(root, 'workspaces/a/last.txt'), 'last');
    git(root, 'add', 'workspaces/a/last.txt');
    bump(root, 'build', ['workspaces/b/package.json']);
    assert.equal(
      (testTool.errorOf(() => commit(nodeShell, root, 'stray')) as DeveloperError).code,
      'leyyo.cli.commit.versions',
    );
  });

  test('[cli-t213] the hook is installed; a tree that is not pushed is not clean', () => {
    const root = makeRepo();
    assert.equal(installGuard(nodeShell, root), true);
    assert.equal(
      fs.readFileSync(path.join(root, '.githooks/pre-commit'), 'utf8'),
      projectFiles.hook,
    );
    assert.equal(git(root, 'config', 'core.hooksPath'), '.githooks');
    assert.equal(installGuard(nodeShell, root), false);
    assert.equal(installGuard(nodeShell, os.tmpdir()), false);
    // The hook runs the global leyyo, which tests do not have.
    git(root, 'config', '--unset', 'core.hooksPath');
    assert.equal(
      (
        testTool.errorOf(() => {
          cleanCheck(nodeShell, root);
        }) as DeveloperError
      ).code,
      'leyyo.cli.clean.changes',
    );
    git(root, 'add', '-A');
    bump(root);
    git(root, 'commit', '-q', '-am', 'hook');
    assert.equal(
      (
        testTool.errorOf(() => {
          cleanCheck(nodeShell, root);
        }) as DeveloperError
      ).code,
      'leyyo.cli.clean.no-upstream',
    );
    const remote = testKit.tempFolder({}).path;
    git(remote, 'init', '-q', '--bare');
    git(root, 'remote', 'add', 'origin', remote);
    git(root, 'push', '-q', '-u', 'origin', 'main');
    assert.doesNotThrow(() => {
      cleanCheck(nodeShell, root);
    });
    write(path.join(root, 'c.txt'), 'c');
    git(root, 'add', '-A');
    bump(root);
    git(root, 'commit', '-q', '-am', 'later');
    assert.equal(
      (
        testTool.errorOf(() => {
          cleanCheck(nodeShell, root);
        }) as DeveloperError
      ).code,
      'leyyo.cli.clean.not-pushed',
    );
  });

  test('[cli-t214] a version file with a change nobody staged stops the commit; a failed commit restores', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/x.txt'), 'x');
    git(root, 'add', 'workspaces/a/x.txt');
    // Another session added a dependency to workspace b and did not stage it.
    const theirsFile = path.join(root, 'workspaces/b/package.json');
    const theirs = { name: '@leyyo/demo-b', version: '1.2.3', dependencies: { lodash: '^4' } };
    write(theirsFile, theirs);
    assert.equal(
      (testTool.errorOf(() => commit(nodeShell, root, 'mine')) as DeveloperError).code,
      'leyyo.cli.commit.unstaged',
    );
    testMatch.same(read(theirsFile), theirs);
    assert.equal(git(root, 'log', '-1', '--format=%s'), 'first');
    git(root, 'checkout', '--', 'workspaces/b/package.json');
    const file = path.join(root, 'workspaces/a/package.json');
    // A hook that refuses the commit: the versions and the index are as they were.
    write(path.join(root, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n');
    fs.chmodSync(path.join(root, '.git/hooks/pre-commit'), 0o755);
    assert.throws(() => commit(nodeShell, root, 'refused'));
    assert.equal(read(file).version, '1.2.3');
    assert.equal(git(root, 'diff', '--cached', '--name-only'), 'workspaces/a/x.txt');
  });
  test('[cli-t215] a moved file changes both packages; paths with other letters are read as they are', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/moved.txt'), 'moved');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'add');
    git(root, 'mv', 'workspaces/a/moved.txt', 'workspaces/b/moved.txt');
    testMatch.same(changedVersionFiles(nodeShell, root, true).sort(), [
      'workspaces/a/package.json',
      'workspaces/b/package.json',
    ]);
    testMatch.same(changedVersionFiles(nodeShell, root, false).sort(), [
      'workspaces/a/package.json',
      'workspaces/b/package.json',
    ]);
    git(root, 'commit', '-q', '-m', 'move');
    write(path.join(root, 'workspaces/b/çiçek ağacı.txt'), 'flower');
    testMatch.same(changedVersionFiles(nodeShell, root, false), ['workspaces/b/package.json']);
    git(root, 'add', '-A');
    testMatch.same(changedVersionFiles(nodeShell, root, true), ['workspaces/b/package.json']);
    testMatch.same(
      guardProblems(nodeShell, root, true).map((p) => p.file),
      ['workspaces/b/package.json'],
    );
  });

  test('[cli-t216] a captured output above 1 MiB is read; above the limit it fails with its cause', () => {
    const root = testKit.tempFolder({}).path;
    const print = (bytes: number): string => `process.stdout.write('x'.repeat(${String(bytes)}))`;
    assert.equal(
      nodeShell.capture(process.execPath, ['-e', print(3 * 1024 * 1024)], root).length,
      3 * 1024 * 1024,
    );
    const error = testTool.errorOf(() =>
      nodeShell.capture(process.execPath, ['-e', print(CAPTURE_MAX_BYTES + 1024)], root),
    ) as BaseError;
    assert.equal(error.name, 'CliCommandError');
    assert.ok(error.message.includes('MiB of output'));
    testMatch.like(error.params, { maxBytes: CAPTURE_MAX_BYTES });
  });

  test('[cli-t217] a reset moves every package and the ranges of its scope to one version; the guard takes it only as a reset', () => {
    const root = makeRepo('4.1.7');
    const bFile = path.join(root, 'workspaces/b/package.json');
    write(bFile, {
      name: '@leyyo/demo-b',
      version: '4.1.7',
      keywords: ['x-be-component', 'x-mr-child'],
      dependencies: { '@leyyo/demo-a': '*', '@leyyo/core': '^4.1.0', lodash: '^4.0.0' },
      peerDependencies: { '@leyyo/http': '^4.1.2' },
    });
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'deps');
    // The guard: a lowered version is a reset only with LEYYO_RESET at that version, and only
    // package.json and package-lock.json files.
    reset(root, '2.0.0');
    git(root, 'add', '-A');
    testMatch.same(
      guardProblems(nodeShell, root, true).map((p) => p.kind),
      ['stray', 'not-raised'],
    );
    testMatch.same(guardProblems(nodeShell, root, true, '2.0.0'), []);
    testMatch.same(
      guardProblems(nodeShell, root, true, '2.0.1').map((p) => p.kind),
      ['reset', 'reset'],
    );
    write(path.join(root, 'notes.txt'), 'x');
    git(root, 'add', '-A');
    testMatch.same(
      guardProblems(nodeShell, root, true, '2.0.0').map((p) => p.file),
      ['notes.txt'],
    );
    // A staged new file is gone with a hard reset.
    git(root, 'reset', '-q', '--hard');
    // Nothing may be staged before a reset.
    write(path.join(root, 'workspaces/a/x.txt'), 'x');
    git(root, 'add', 'workspaces/a/x.txt');
    assert.equal(
      (testTool.errorOf(() => resetCommit(nodeShell, root, '2.0.0')) as DeveloperError).code,
      'leyyo.cli.reset.dirty',
    );
    git(root, 'reset', '-q', '--', 'workspaces/a/x.txt');
    const result = resetCommit(npmFake(), root, '2.0.0');
    testMatch.same(
      result.moved.map((m) => `${m.name ?? m.file}@${m.from}>${m.to}`),
      ['@leyyo/demo-a@4.1.7>2.0.0', '@leyyo/demo-b@4.1.7>2.0.0'],
    );
    assert.equal(git(root, 'log', '-1', '--format=%s'), 'Reset every version to 2.0.0');
    assert.equal(git(root, 'status', '--porcelain'), '?? workspaces/a/x.txt');
    testMatch.like(JSON.parse(git(root, 'show', 'HEAD:workspaces/b/package.json')), {
      version: '2.0.0',
      dependencies: { '@leyyo/demo-a': '*', '@leyyo/core': '^2.0.0', lodash: '^4.0.0' },
      peerDependencies: { '@leyyo/http': '^2.0.0' },
    });
    testMatch.like(JSON.parse(git(root, 'show', 'HEAD:package-lock.json')), {
      packages: { 'workspaces/a': { version: '2.0.0' }, 'workspaces/b': { version: '2.0.0' } },
    });
    assert.equal(
      (testTool.errorOf(() => resetCommit(npmFake(), root, 'two')) as DeveloperError).code,
      'leyyo.cli.version.invalid',
    );
  });

  test('[cli-t218] a reset or a commit that fails midway puts the files and the index back and fails as a DeveloperError', () => {
    const root = makeRepo('4.1.7');
    const aFile = path.join(root, 'workspaces/a/package.json');
    const lockFile = path.join(root, 'package-lock.json');
    const lockText = fs.readFileSync(lockFile, 'utf8');
    // A git add that fails (another git holds the index) after the versions were written.
    fs.writeFileSync(path.join(root, '.git/index.lock'), '');
    const failed = testTool.errorOf(() => resetCommit(npmFake(), root, '2.0.0')) as DeveloperError;
    assert.equal(failed.code, 'leyyo.cli.reset.failed');
    assert.equal(typeof failed.params['hint'], 'string');
    assert.match(String(failed.params['fix']), /run leyyo reset again/);
    assert.equal(failed.$causes[0]?.name, 'CliCommandError');
    fs.rmSync(path.join(root, '.git/index.lock'));
    assert.equal(read(aFile).version, '4.1.7');
    assert.equal(fs.readFileSync(lockFile, 'utf8'), lockText);
    assert.equal(git(root, 'status', '--porcelain'), '');
    // A lock that is no JSON (a merge left its markers) stops the reset before anything is kept.
    fs.writeFileSync(lockFile, '<<<<<<< HEAD\n{}\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'conflict');
    assert.equal(
      (testTool.errorOf(() => resetCommit(npmFake(), root, '2.0.0')) as DeveloperError).code,
      'leyyo.cli.version.broken-lock',
    );
    assert.equal(read(aFile).version, '4.1.7');
    assert.equal(git(root, 'status', '--porcelain'), '');
    // commit: a change that needs its version raised, and a lock that is no JSON.
    write(path.join(root, 'workspaces/a/x.txt'), 'x');
    git(root, 'add', 'workspaces/a/x.txt');
    assert.equal(
      (testTool.errorOf(() => commit(nodeShell, root, 'mine')) as DeveloperError).code,
      'leyyo.cli.version.broken-lock',
    );
    assert.equal(read(aFile).version, '4.1.7');
    assert.equal(git(root, 'diff', '--cached', '--name-only'), 'workspaces/a/x.txt');
    assert.equal(git(root, 'diff', '--name-only'), '');
    // commit: the hook refuses after the version was raised and staged.
    write(lockFile, { packages: { '': {}, 'workspaces/a': { version: '4.1.7' } } });
    git(root, 'add', 'package-lock.json');
    write(path.join(root, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n');
    fs.chmodSync(path.join(root, '.git/hooks/pre-commit'), 0o755);
    const refused = testTool.errorOf(() => commit(nodeShell, root, 'refused')) as DeveloperError;
    assert.equal(refused.code, 'leyyo.cli.commit.failed');
    assert.match(String(refused.params['fix']), /run leyyo commit again/);
    assert.equal(read(aFile).version, '4.1.7');
    assert.equal(
      git(root, 'diff', '--cached', '--name-only'),
      'package-lock.json\nworkspaces/a/x.txt',
    );
    assert.equal(git(root, 'log', '-1', '--format=%s'), 'conflict');
  });

  test('[cli-t219] a reset refuses a version a registry has at or above; it writes the lock again and commits it', () => {
    const root = makeRepo('4.1.7');
    const registries = { verdaccio: 'http://verdaccio.test', npm: 'http://npm.test' };
    // An old 2.x line on one registry: ^2.0.0 would resolve to it.
    const old = npmFake({ '@leyyo/demo-b': ['1.0.0', '2.0.0-beta.1', '2.3.1', '4.1.7'] });
    const refused = testTool.errorOf(() =>
      resetCommit(old, root, '2.0.0', undefined, registries),
    ) as DeveloperError;
    assert.equal(refused.code, 'leyyo.cli.reset.published');
    testMatch.same(refused.params['found'], [
      '@leyyo/demo-b@2.3.1 (verdaccio)',
      '@leyyo/demo-b@2.3.1 (npm)',
    ]);
    assert.equal(git(root, 'status', '--porcelain'), '');
    assert.ok(old.npm.every((c) => c.startsWith('view ')));
    // Below the target, or in another major, is fine; the lock is written again and committed.
    const lockFile = path.join(root, 'package-lock.json');
    const fine = npmFake({ '@leyyo/demo-a': ['1.9.0', '3.0.0'] }, () => {
      const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as Record<string, unknown>;
      write(lockFile, { ...lock, lockfileVersion: 3 });
    });
    resetCommit(fine, root, '2.0.0', undefined, registries);
    assert.ok(
      fine.npm.includes('install --package-lock-only --ignore-scripts --no-audit --no-fund'),
    );
    testMatch.like(JSON.parse(git(root, 'show', 'HEAD:package-lock.json')), {
      lockfileVersion: 3,
      packages: { 'workspaces/a': { version: '2.0.0' } },
    });
    assert.equal(git(root, 'status', '--porcelain'), '');
    // A lock that cannot follow (the registry lacks the scope at the version) changes nothing.
    const failing: Shell = {
      capture: (command, args, cwd, timeoutMs) => fine.capture(command, args, cwd, timeoutMs),
      run: (command, args, cwd, env, timeoutMs) => {
        if (command === 'npm') {
          throw new RangeError('ETARGET');
        }
        nodeShell.run(command, args, cwd, env, timeoutMs);
      },
    };
    const lockless = testTool.errorOf(() =>
      resetCommit(failing, root, '2.1.0', undefined, registries),
    ) as DeveloperError;
    assert.equal(lockless.code, 'leyyo.cli.reset.lock');
    assert.equal(read(path.join(root, 'workspaces/a/package.json')).version, '2.0.0');
    assert.equal(git(root, 'status', '--porcelain'), '');
  });
  test('[cli-t220] LEYYO_RESET counts only with the token of a running reset, once; one left in the shell is ignored', () => {
    const root = makeRepo('4.1.7');
    const token = resetFileOf(nodeShell, root);
    assert.equal(token, path.join(root, '.git', 'leyyo-reset'));
    const lines = logger.$testCapture();
    // Exported once in the shell: ignored, with a warning.
    assert.equal(takeReset(nodeShell, root, { LEYYO_RESET: '2.0.0' }), undefined);
    assert.ok(lines.some((l) => l.level === 'warn' && l.message.startsWith('LEYYO_RESET is set')));
    reset(root, '2.0.0');
    git(root, 'add', '-A');
    const problemsOf = (): unknown =>
      (
        testTool.errorOf(() => {
          guard(nodeShell, root, takeReset(nodeShell, root, { LEYYO_RESET: '2.0.0' }));
        }) as DeveloperError | undefined
      )?.params['problems'];
    assert.notEqual(problemsOf(), undefined);
    // The token of leyyo reset: taken once, then gone.
    write(token, '2.0.0');
    assert.equal(problemsOf(), undefined);
    assert.equal(fs.existsSync(token), false);
    assert.notEqual(problemsOf(), undefined);
    // Another version than the token's is no reset either.
    write(token, '2.0.1');
    assert.equal(takeReset(nodeShell, root, { LEYYO_RESET: '2.0.0' }), undefined);
    assert.equal(takeReset(nodeShell, root, {}), undefined);
    git(root, 'reset', '-q', '--hard');
    // resetCommit leaves the token for its own commit only: the hook sees it, nothing stays.
    const hook = path.join(root, '.git/hooks/pre-commit');
    write(hook, '#!/bin/sh\ncat .git/leyyo-reset > .git/seen\n');
    fs.chmodSync(hook, 0o755);
    resetCommit(npmFake(), root, '2.0.0');
    assert.equal(fs.readFileSync(path.join(root, '.git/seen'), 'utf8'), '2.0.0');
    assert.equal(fs.existsSync(token), false);
  });

  test('[cli-t221] workspaces given as a glob are expanded; an excluding entry is refused', () => {
    const root = testKit.tempFolder({}).path;
    write(path.join(root, 'package.json'), {
      name: '@leyyo/glob-mono',
      private: true,
      keywords: ['x-monorepo'],
      workspaces: ['packages/*', 'tools/cli/'],
    });
    for (const dir of ['packages/b', 'packages/a', 'tools/cli']) {
      write(path.join(root, dir, 'package.json'), {
        name: `@leyyo/${path.basename(dir)}`,
        version: '1.0.0',
      });
    }
    fs.mkdirSync(path.join(root, 'packages/no-package'));
    testMatch.same(versionFiles(root), [
      'packages/a/package.json',
      'packages/b/package.json',
      'tools/cli/package.json',
    ]);
    testMatch.same(
      reset(root, '2.0.0').moved.map((m) => m.file),
      ['packages/a/package.json', 'packages/b/package.json', 'tools/cli/package.json'],
    );
    write(path.join(root, 'package.json'), {
      name: '@leyyo/glob-mono',
      keywords: ['x-monorepo'],
      workspaces: ['packages/*', '!packages/b'],
    });
    assert.equal(
      testTool.codeOf(() => versionFiles(root)),
      'leyyo.cli.version.workspace-negation',
    );
  });

  test('[cli-t222] a reset refuses a version file it cannot read instead of leaving its package behind', () => {
    const root = makeRepo('4.1.7');
    write(path.join(root, 'workspaces/b/package.json'), '{ "name": "@leyyo/demo-b", <<<<<<< HEAD');
    assert.equal(
      testTool.codeOf(() => reset(root, '2.0.0')),
      'leyyo.cli.project.broken-json',
    );
    // Nothing was written.
    assert.equal(read(path.join(root, 'workspaces/a/package.json')).version, '4.1.7');
  });
});

describe('files', () => {
  test('[cli-t223] assets are copied fresh; an empty folder keeps a .gitkeep', () => {
    const root = makeRepo();
    fs.mkdirSync(path.join(root, 'workspaces/a/src'), { recursive: true });
    write(path.join(root, 'workspaces/a/src/assets/mail.html'), '<p/>');
    write(path.join(root, 'workspaces/a/dist/assets/old.html'), 'old');
    fs.mkdirSync(path.join(root, 'workspaces/b/src'), { recursive: true });
    testMatch.same(
      copyAssets(root).map((d) => path.basename(d)),
      ['a', 'b'],
    );
    testMatch.same(fs.readdirSync(path.join(root, 'workspaces/a/dist/assets')), ['mail.html']);
    testMatch.same(fs.readdirSync(path.join(root, 'workspaces/b/src/assets')), ['.gitkeep']);
    testMatch.same(fs.readdirSync(path.join(root, 'workspaces/b/dist/assets')), ['.gitkeep']);
  });

  test('[cli-t224] banners are added once, then kept; long names split at dashes', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/README.md'), '# @leyyo/demo-a\n');
    const changed = writeBanners(root).map((f) => path.relative(root, f));
    testMatch.same(changed, ['README.md', 'workspaces/a/README.md', 'workspaces/b/README.md']);
    const readme = fs.readFileSync(path.join(root, 'workspaces/a/README.md'), 'utf8');
    assert.equal(readme.startsWith('<!-- prettier-ignore-start -->\n<!-- banner:start -->'), true);
    testMatch.same(writeBanners(root), []);
    assert.ok(
      bannerOf({ name: '@leyyo/a-very-long-package-name-for-a-banner' }).split('\n\n').length > 1,
    );
  });

  test('[cli-t1084] the banner takes the font of the npm scope, Colossal by default', () => {
    const colossal = bannerOf({ name: '@leyyo/demo' });
    assert.ok(colossal.includes('888'));
    assert.equal(bannerOf({ name: 'demo' }), colossal);
    const ansiShadow = bannerOf({ name: '@zebu-day/demo' });
    assert.ok(ansiShadow.includes('╚═'));
    assert.equal(ansiShadow.includes('888'), false);
    const banner3 = bannerOf({ name: '@kudu-fly/demo' });
    assert.ok(banner3.includes('########'));
    assert.equal(banner3.includes('888'), false);
  });

  test('[cli-t225] minify keeps class and function names and writes a source map', async () => {
    const root = makeRepo();
    const file = path.join(root, 'workspaces/a/dist/index.js');
    write(
      file,
      'export class OrderService {\n  total(items) {\n    return items.reduce((sum, item) => sum + item.price, 0);\n  }\n}\n',
    );
    write(path.join(root, 'workspaces/a/dist/assets/raw.js'), 'const  keep = 1;');
    const [result] = await minify(root);
    assert.ok((result?.after ?? NaN) < (result?.before ?? NaN));
    const code = fs.readFileSync(file, 'utf8');
    assert.ok(code.includes('class OrderService'));
    assert.ok(code.includes('sourceMappingURL=index.js.map'));
    assert.equal(fs.existsSync(`${file}.map`), true);
    assert.equal(
      fs.readFileSync(path.join(root, 'workspaces/a/dist/assets/raw.js'), 'utf8'),
      'const  keep = 1;',
    );
  });

  test('[cli-t1122] minify keeps the name of a decorated class, which TypeScript compiles to a class without one', async () => {
    const root = makeRepo();
    const file = path.join(root, 'workspaces/a/dist/index.js');
    write(
      file,
      [
        'const names = [];',
        'let OrderController = (() => {',
        '  let _classThis;',
        '  var OrderController = class {',
        '    static { _classThis = this; }',
        '    static { names.push(_classThis.name); OrderController = _classThis; }',
        '  };',
        '  return OrderController = _classThis;',
        '})();',
        'const Named = class { static name() { return "own"; } };',
        'export { names, OrderController, Named };',
        '',
      ].join('\n'),
    );
    await minify(root);
    const built = (await import(pathToFileURL(file).href)) as {
      names: string[];
      OrderController: { name: string };
      Named: { name(): string };
    };
    testMatch.same(built.names, ['OrderController']);
    assert.equal(built.OrderController.name, 'OrderController');
    assert.equal(built.Named.name(), 'own');
  });

  test('[cli-t226] jsonFile reads a missing or broken file as undefined and writes like npm', () => {
    const dir = testKit.tempFolder({}).path;
    const file = path.join(dir, 'package.json');
    assert.equal(jsonFile.read(file), undefined);
    fs.writeFileSync(file, '{ not json');
    assert.equal(jsonFile.read(file), undefined);
    jsonFile.write(file, { name: '@velo/rentals', version: '1.0.0' });
    assert.equal(
      fs.readFileSync(file, 'utf8'),
      '{\n  "name": "@velo/rentals",\n  "version": "1.0.0"\n}\n',
    );
    testMatch.same(jsonFile.read(file), { name: '@velo/rentals', version: '1.0.0' });
  });
});

describe('publish', () => {
  test('[cli-t227] commits with a message, pushes, tests, builds and publishes what is missing', () => {
    const { pwd } = makeCluster({
      'demo-mono': [
        { name: 'demo', version: '2.0.0' },
        { name: 'demo-old', version: '1.0.0' },
      ],
    });
    const root = pwd('demo-mono');
    const shell = new FakeShell();
    shell.published['@leyyo/demo-old@1.0.0'] = '1.0.0';
    shell.dirty['demo-mono'] = 1;
    assert.throws(
      () => publish(shell, root),
      testMatch.error({ code: 'leyyo.cli.publish.changes' }),
    );
    testMatch.same(publish(shell, root, { isDryRun: true }), [
      { label: '@leyyo/demo@2.0.0', dir: path.join(root, 'workspaces/demo') },
    ]);
    const done = publish(shell, root, { message: 'release', registry: 'npm' });
    // Packages version on their own: only demo changed, so only demo is raised and published.
    testMatch.same(
      done.map((p) => p.label),
      ['@leyyo/demo@2.0.1'],
    );
    testMatch.same(shell.runs.slice(-4), [
      'demo-mono: git push',
      'demo-mono: npm test',
      'demo-mono: npm run build',
      'demo-mono: npm publish ./workspaces/demo --registry https://registry.npmjs.org --@leyyo:registry=https://registry.npmjs.org',
    ]);
    shell.published['@leyyo/demo@2.0.1'] = '2.0.1';
    testMatch.same(publish(shell, root), []);
    assert.throws(
      () => publish(shell, root, { registry: 'nowhere' }),
      testMatch.error({
        code: 'leyyo.cli.publish.unknown-registry',
      }),
    );
  });

  test('[cli-t725] tests with coverage and writes the coverage of each package', () => {
    const setup = (isBuildInstalled: boolean): { root: string; bin: string } => {
      const { pwd } = makeCluster({ 'demo-mono': [{ name: 'demo', version: '2.0.0' }] });
      const root = pwd('demo-mono');
      const file = path.join(root, 'package.json');
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(file, JSON.stringify({ ...json, scripts: { test: 'vitest run' } }));
      const bin = path.join(root, 'node_modules', '.bin', 'leyyo-build');
      if (isBuildInstalled) {
        fs.mkdirSync(path.dirname(bin), { recursive: true });
        fs.writeFileSync(bin, '');
      }
      fs.mkdirSync(path.join(root, 'coverage'));
      fs.writeFileSync(path.join(root, 'coverage', 'coverage-summary.json'), '{}');
      return { root, bin };
    };
    const first = setup(true);
    const shell = new FakeShell();
    publish(shell, first.root, { message: 'release' });
    testMatch.same(shell.runs.slice(-4), [
      'demo-mono: npm test -- --coverage --coverage.reporter=json-summary --coverage.reporter=text-summary --coverage.thresholds.lines=0 --coverage.thresholds.functions=0 --coverage.thresholds.branches=0 --coverage.thresholds.statements=0',
      'demo-mono: npm run build',
      `demo: ${first.bin} coverage`,
      'demo-mono: npm publish ./workspaces/demo --registry http://localhost:4873 --@leyyo:registry=http://localhost:4873',
    ]);
    // A failed write leaves the package without the file; it is published all the same.
    const second = setup(true);
    class NoSummary extends FakeShell {
      override run(command: string, args: readonly string[], cwd: string): void {
        super.run(command, args, cwd);
        if (command === second.bin) {
          throw new RangeError('coverage not written: no file of the package');
        }
      }
    }
    const done = publish(new NoSummary(), second.root, { message: 'release' });
    testMatch.same(
      done.map((p) => p.label),
      ['@leyyo/demo@2.0.0'],
    );
    // Without @leyyo/build nothing is written; the test still runs with coverage.
    const third = setup(false);
    const plain = new FakeShell();
    publish(plain, third.root, { message: 'release' });
    assert.equal(plain.runs.filter((r) => r.endsWith(' coverage')).length, 0);
    assert.ok(plain.runs.some((r) => r.includes('npm test -- --coverage')));
  });

  test('[cli-t774] writes the coverage of every package, also of one published earlier', () => {
    const { pwd } = makeCluster({
      'demo-mono': [
        { name: 'demo', version: '2.0.0' },
        { name: 'demo-two', version: '1.0.0' },
      ],
    });
    const root = pwd('demo-mono');
    const file = path.join(root, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(file, JSON.stringify({ ...json, scripts: { test: 'vitest run' } }));
    const bin = path.join(root, 'node_modules', '.bin', 'leyyo-build');
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, '');
    fs.mkdirSync(path.join(root, 'coverage'));
    fs.writeFileSync(path.join(root, 'coverage', 'coverage-summary.json'), '{}');
    const shell = new FakeShell();
    shell.published['@leyyo/demo-two@1.0.0'] = '1.0.0';
    const done = publish(shell, root, { message: 'release' });
    testMatch.same(
      done.map((p) => p.label),
      ['@leyyo/demo@2.0.0'],
    );
    testMatch.same(
      shell.runs.filter((r) => r.endsWith(' coverage')),
      [`demo: ${bin} coverage`, `demo-two: ${bin} coverage`],
    );
  });

  test('[cli-t473] a registry that gives no clear answer stops the publish; a refused version the registry has is skipped', () => {
    const { pwd } = makeCluster({
      'demo-mono': [
        { name: 'demo', version: '2.0.0' },
        { name: 'demo-two', version: '1.0.0' },
      ],
    });
    const root = pwd('demo-mono');
    // A lookup that times out is no missing version: nothing is published.
    class Slow extends FakeShell {
      override capture(command: string, args: readonly string[], cwd: string): string {
        if (command === 'npm' && args[0] === 'view') {
          throw new RangeError('npm error code ETIMEDOUT');
        }
        return super.capture(command, args, cwd);
      }
    }
    const slow = new Slow();
    assert.throws(() => publish(slow, root), RangeError);
    assert.equal(slow.runs.filter((r) => r.includes('npm publish')).length, 0);
    // npm refuses demo, which another run published meanwhile: skipped, demo-two still goes out.
    class Racing extends FakeShell {
      override run(command: string, args: readonly string[], cwd: string): void {
        if (command === 'npm' && args[0] === 'publish' && args[1] === './workspaces/demo') {
          this.published['@leyyo/demo@2.0.0'] = '2.0.0';
          throw new RangeError('npm error code EPUBLISHCONFLICT');
        }
        super.run(command, args, cwd);
      }
    }
    const racing = new Racing();
    publish(racing, root);
    assert.ok(
      racing.runs.includes(
        'demo-mono: npm publish ./workspaces/demo-two --registry http://localhost:4873 --@leyyo:registry=http://localhost:4873',
      ),
    );
  });

  test('[cli-t228] the local commands run through leyyo', async () => {
    const root = makeRepo();
    const lines = logger.$testCapture();
    await assert.rejects(
      cli.one(['bump'], root),
      testMatch.error({
        code: 'leyyo.cli.version.unchanged',
      }),
    );
    await cli.one(['bump', 'patch', '-w', 'b'], root);
    testMatch.like(lines.at(-1)?.fields, { package: '@leyyo/demo-b', to: '1.2.4' });
    git(root, 'checkout', '--', 'workspaces/b/package.json', 'package-lock.json');
    write(path.join(root, 'workspaces/a/x.txt'), 'x');
    git(root, 'add', 'workspaces/a/x.txt');
    await cli.one(['bump', 'minor'], root);
    testMatch.like(lines.at(-1)?.fields, {
      package: '@leyyo/demo-a',
      from: '1.2.3',
      to: '1.3.0',
    });
    await cli.one(['commit', '-m', 'minor step'], root);
    assert.equal(git(root, 'log', '-1', '--format=%s'), 'minor step');
    fs.mkdirSync(path.join(root, 'workspaces/a/src'), { recursive: true });
    await cli.one(['assets'], path.join(root, 'workspaces/a'));
    await cli.one(['banner'], root);
    await cli.one(['minify'], root);
    write(path.join(root, '.git/leyyo-staged'), 'from stage\n');
    git(root, 'add', '-A');
    await cli.one(['commit'], root);
    assert.equal(git(root, 'log', '-1', '--format=%s'), 'from stage');
    write(path.join(root, 'workspaces/a/y.txt'), 'y');
    bump(root, 'build', ['workspaces/a/package.json']);
    git(root, 'add', '-A');
    await cli.one(['guard'], root);
    git(root, 'commit', '-q', '-m', 'guarded');
    await cli.one(['guard', 'install'], root);
    git(root, 'config', '--unset', 'core.hooksPath');
    await assert.rejects(
      cli.one(['clean-check'], root),
      testMatch.error({
        code: 'leyyo.cli.clean.changes',
      }),
    );
    bump(root);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'hook');
    await assert.rejects(
      cli.one(['clean-check'], root),
      testMatch.error({
        code: 'leyyo.cli.clean.no-upstream',
      }),
    );
    // A dry run builds and loads every package too: a build that writes the main of each one.
    const rootPackage = JSON.parse(
      fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
    ) as object;
    write(
      path.join(root, 'package.json'),
      JSON.stringify({
        ...rootPackage,
        scripts: {
          build:
            "node -e \"for (const w of ['a', 'b']) require('fs').writeFileSync('workspaces/' + w + '/index.js', 'module.exports = {};')\"",
        },
      }),
    );
    // The registry has nothing; the test needs none.
    const noRegistry: Shell = {
      run: (...args) => {
        nodeShell.run(...args);
      },
      capture: (command, args, ...rest) =>
        args[0] === 'view' ? '' : nodeShell.capture(command, args, ...rest),
    };
    await cli.one(['publish', '--dry-run'], root, noRegistry);
    testMatch.like(lines.at(-1), { message: 'would publish' });
    assert.equal(lines.filter((l) => l.message === 'loads').length, 2);
  });

  test('[cli-t953] a package whose built manifest has no summary beside it, or a stale one, stops the publish; one that is not built is not judged', () => {
    const { pwd } = makeCluster({
      'store-mono': [
        { name: 'plain', version: '1.0.0' },
        { name: 'store', version: '1.0.0' },
      ],
    });
    const root = pwd('store-mono');
    const dir = path.join(root, 'workspaces/store');
    const manifest: Manifest = {
      version: 1,
      package: { name: '@leyyo/store', version: '1.0.0' },
      project: 'store',
      fqnPrefix: 'leyyo.store',
      namespace: { prefix: 'leyyo.store' },
      entries: [],
      classes: {},
    };
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(manifest));
    const shell = new FakeShell();
    const stale = (problem: string): ReturnType<typeof testMatch.error> =>
      testMatch.error({
        code: 'leyyo.cli.publish.summary-stale',
        params: { packages: [`@leyyo/store@1.0.0: ${SUMMARY_FILE} ${problem}`] },
      });
    assert.throws(() => publish(shell, root, { isDryRun: true }), stale('missing'));
    manifestSummaries.write(dir, { ...manifest, project: 'shop' });
    assert.throws(() => publish(shell, root, { isDryRun: true }), stale('differs'));
    testMatch.same(
      shell.runs.filter((r) => r.includes('npm publish')),
      [],
    );
    // The summary of that manifest: both packages would go out, `plain` without either file.
    manifestSummaries.write(dir, manifest);
    testMatch.same(
      publish(shell, root, { isDryRun: true }).map((p) => p.label),
      ['@leyyo/plain@1.0.0', '@leyyo/store@1.0.0'],
    );
  });

  test('[cli-t229] a build that does not load in Node.js stops the publish before anything goes out', () => {
    const { pwd } = makeCluster({
      'store-mono': [
        { name: 'good', version: '1.0.0' },
        { name: 'store', version: '1.0.0' },
      ],
    });
    const root = pwd('store-mono');
    const module = (name: string, dist: string): void => {
      const dir = path.join(root, 'workspaces', name);
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as object;
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({ ...pkg, type: 'module', exports: { '.': './dist/index.js' } }),
      );
      fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'dist/index.js'), dist);
    };
    module('good', "import path from 'node:path';\nexport const sep = path.sep;\n");
    // Like @google-cloud/firestore: a CommonJS module whose export Node.js cannot see statically.
    const lib = path.join(root, 'node_modules/cjs-lib');
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(
      path.join(lib, 'package.json'),
      JSON.stringify({ name: 'cjs-lib', main: 'index.js' }),
    );
    fs.writeFileSync(path.join(lib, 'index.js'), "module.exports = { ['Grpc' + 'Status']: {} };\n");
    module('store', "import { GrpcStatus } from 'cjs-lib';\nexport const status = GrpcStatus;\n");
    // The fake shell answers git and npm; `node` runs for real.
    class LoadingShell extends FakeShell {
      override capture(command: string, args: readonly string[], cwd: string): string {
        return command === 'node'
          ? execFileSync(command, args, { cwd, stdio: 'pipe' }).toString().trim()
          : super.capture(command, args, cwd);
      }
    }
    const shell = new LoadingShell();
    const failure = {
      code: 'leyyo.cli.publish.load-failed',
      params: { package: '@leyyo/store@1.0.0' },
    };
    assert.throws(() => publish(shell, root, { isDryRun: true }), testMatch.error(failure));
    assert.throws(
      () => publish(shell, root, { message: 'release' }),
      testMatch.error({
        code: 'leyyo.cli.publish.load-failed',
        params: { package: '@leyyo/store@1.0.1' },
      }),
    );
    const error = testTool.errorOf(() => publish(shell, root, { message: 'release' }));
    assert.ok((error as DeveloperError).message.includes("Named export 'GrpcStatus' not found"));
    testMatch.same(
      shell.runs.filter((r) => r.includes('npm publish')),
      [],
    );
    assert.ok(shell.runs.includes('store-mono: npm run build'));
  });

  /** A project of two packages whose root has the given scripts, with a build output to minify. */
  const distProject = (scripts: Record<string, string>): string => {
    const { pwd } = makeCluster({
      'demo-mono': [
        { name: 'demo', version: '2.0.0' },
        { name: 'demo-two', version: '1.0.0' },
      ],
    });
    const root = pwd('demo-mono');
    const file = path.join(root, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(file, JSON.stringify({ ...json, scripts }));
    write(
      path.join(root, 'workspaces/demo/dist/index.js'),
      'export class OrderService {\n  total(items) {\n    return items.reduce((sum, item) => sum + item.price, 0);\n  }\n}\n',
    );
    return root;
  };

  test('[cli-t931] a root test:dist script runs after the build, before the first publish', () => {
    const root = distProject({ test: 'vitest run', 'test:dist': 'vitest run --mode dist' });
    const shell = new FakeShell();
    const done = publish(shell, root, { message: 'release' });
    assert.equal(done.length, 2);
    const at = (line: string): number => shell.runs.findIndex((r) => r.startsWith(line));
    const distTest = at('demo-mono: npm run test:dist');
    assert.ok(distTest > at('demo-mono: npm run build'));
    assert.ok(at('demo-mono: npm run build') > at('demo-mono: npm test'));
    assert.ok(distTest < at('demo-mono: npm publish'));
    assert.equal(shell.runs.filter((r) => r === 'demo-mono: npm run test:dist').length, 1);
    assert.equal(shell.runs.filter((r) => r.startsWith('demo-mono: npm publish')).length, 2);
  });

  test('[cli-t932] a project without a test:dist script, or with an empty one, publishes without running it', () => {
    for (const scripts of [{ test: 'vitest run' }, { test: 'vitest run', 'test:dist': ' ' }]) {
      const root = distProject(scripts);
      const shell = new FakeShell();
      const done = publish(shell, root, { message: 'release' });
      assert.equal(done.length, 2);
      testMatch.same(
        shell.runs.filter((r) => r.includes('test:dist')),
        [],
      );
      assert.equal(shell.runs.filter((r) => r.startsWith('demo-mono: npm publish')).length, 2);
    }
  });

  test('[cli-t933] a failing test:dist stops the publish before anything is published, with the error of a failing npm test', () => {
    class Failing extends FakeShell {
      constructor(private readonly _script: string) {
        super();
      }

      override run(command: string, args: readonly string[], cwd: string): void {
        super.run(command, args, cwd);
        if (command === 'npm' && (args[0] === this._script || args[1] === this._script)) {
          throw new RangeError(`npm ${this._script} failed`);
        }
      }
    }
    const scripts = { test: 'vitest run', 'test:dist': 'vitest run --mode dist' };
    const red = new Failing('test:dist');
    const error = testTool.errorOf(() =>
      publish(red, distProject(scripts), { message: 'release' }),
    );
    assert.ok(error instanceof RangeError);
    assert.equal(error.message, 'npm test:dist failed');
    assert.ok(red.runs.includes('demo-mono: npm run build'));
    assert.equal(red.runs.at(-1), 'demo-mono: npm run test:dist');
    testMatch.same(
      red.runs.filter((r) => r.includes('npm publish') || r.endsWith(' coverage')),
      [],
    );
    // A failing npm test leaves the same kind of error: the shell's, as it came.
    const redTest = new Failing('test');
    const testError = testTool.errorOf(() =>
      publish(redTest, distProject(scripts), { message: 'release' }),
    );
    assert.ok(testError instanceof RangeError);
    assert.equal(testError.message, 'npm test failed');
    assert.equal(
      redTest.runs.some((r) => r.includes('test:dist')),
      false,
    );
  });

  test('[cli-t934] a dry run says it would run test:dist and does not run it', () => {
    const lines = logger.$testCapture();
    const shell = new FakeShell();
    const root = distProject({ test: 'vitest run', 'test:dist': 'vitest run --mode dist' });
    const pending = publish(shell, root, { isDryRun: true });
    assert.equal(pending.length, 2);
    const said = lines.filter((l) => l.message === 'would run');
    assert.equal(said.length, 1);
    testMatch.like(said[0]?.fields, { script: 'test:dist' });
    // It is said where it would run: before the packages it would publish.
    const at = (message: string): number => lines.findIndex((l) => l.message === message);
    assert.ok(at('would run') < at('would publish'));
    assert.ok(shell.runs.includes('demo-mono: npm run build'));
    testMatch.same(
      shell.runs.filter((r) => r.includes('test:dist')),
      [],
    );
    // Without the script the dry run says nothing about it.
    const before = lines.length;
    publish(new FakeShell(), distProject({ test: 'vitest run' }), { isDryRun: true });
    assert.equal(lines.slice(before).filter((l) => l.message === 'would run').length, 0);
  });

  test('[cli-t230] a linked worktree keeps the staged message in its own git folder', async () => {
    const root = makeRepo();
    const tree = path.join(testKit.tempFolder({}).path, 'tree');
    git(root, 'worktree', 'add', '-q', '-b', 'side', tree);
    const gitDir = gitDirOf(tree);
    assert.ok(gitDir !== undefined && fs.statSync(gitDir).isDirectory());
    assert.equal(stagedFileOf(root), path.join(root, '.git', 'leyyo-staged'));
    assert.equal(stagedFileOf(path.join(root, 'workspaces')), undefined);
    const project = new Project(tree);
    project.stage('from the worktree');
    assert.equal(project.staged, 'from the worktree');
    assert.equal(new Project(root).staged, undefined);
    write(path.join(tree, 'workspaces/a/x.txt'), 'x');
    git(tree, 'add', '-A');
    await cli.one(['commit'], tree);
    assert.equal(git(tree, 'log', '-1', '--format=%s'), 'from the worktree');
    assert.equal(project.staged, undefined);
  });
});

describe('changelog', () => {
  test('[cli-t555] a new section goes on top, the old ones and the text above stay as written', () => {
    const dir = testKit.tempFolder({}).path;
    const file = path.join(dir, CHANGELOG_FILE);
    const day = new Date(2026, 10, 28, 15, 0);
    assert.equal(changelog.add(dir, '1.0.0', 'the first release\n', day), true);
    assert.equal(
      fs.readFileSync(file, 'utf8'),
      '# Changelog\n\n## 1.0.0 (2026-11-28)\n\nthe first release\n',
    );
    // A person edits the old section and the title; the tools never rewrite them.
    write(
      file,
      '# Changelog of a\n\nNotes kept by hand.\n\n## 1.0.0 (2026-11-28)\n\nthe first release, edited\n',
    );
    assert.equal(
      changelog.add(
        dir,
        '1.0.1',
        'fix the retry delay\n\nthe delay doubles   \n',
        new Date(2026, 11, 2),
      ),
      true,
    );
    assert.equal(
      fs.readFileSync(file, 'utf8'),
      '# Changelog of a\n\nNotes kept by hand.\n\n## 1.0.1 (2026-12-02)\n\nfix the retry delay\n\nthe delay doubles\n\n## 1.0.0 (2026-11-28)\n\nthe first release, edited\n',
    );
    // The same version again adds nothing.
    assert.equal(changelog.add(dir, '1.0.1', 'again', day), false);
    // `files` gets the changelog only when the package lists its files.
    write(path.join(dir, 'package.json'), { name: 'a', version: '1.0.1', files: ['dist'] });
    assert.equal(changelog.addToFiles(dir), true);
    testMatch.same(jsonFile.read(path.join(dir, 'package.json'))?.['files'], [
      'dist',
      CHANGELOG_FILE,
    ]);
    assert.equal(changelog.addToFiles(dir), false);
    write(path.join(dir, 'package.json'), { name: 'a', version: '1.0.1' });
    assert.equal(changelog.addToFiles(dir), false);
  });

  test('[cli-t721] leyyo commit writes and stages the since ledger of a raised package whose build writes a manifest', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/package.json'), {
      name: '@leyyo/demo-a',
      version: '2.1.3',
      keywords: ['x-be-component', 'x-mr-child'],
      files: ['dist'],
      scripts: { build: 'tsc && leyyo-build manifest' },
    });
    write(
      path.join(root, 'workspaces/a/src/leyyo/namespace.ts'),
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('demo.a');\n",
    );
    write(
      path.join(root, 'workspaces/a/src/order.ts'),
      "import { Fqn } from '@leyyo/core';\nimport { FQN } from './leyyo/namespace.ts';\n@Fqn(FQN)\nexport class Order {}\n",
    );
    write(path.join(root, 'workspaces/b/new.txt'), 'b');
    git(root, 'add', 'workspaces');
    // demo-a moved to 2.1.3 by hand, demo-b is raised by its build number.
    testMatch.same(commit(nodeShell, root, 'add an order').raised, ['@leyyo/demo-b@1.2.4']);
    assert.equal(
      git(root, 'show', `HEAD:workspaces/a/${SINCE_FILE}`),
      JSON.stringify({ 'demo.a.Order': '2.1.0' }, null, 2),
    );
    // A package whose build writes no manifest gets no ledger; nothing is left behind.
    assert.equal(fs.existsSync(path.join(root, 'workspaces/b', SINCE_FILE)), false);
    assert.equal(git(root, 'status', '--porcelain'), '');
  });

  test('[cli-t556] leyyo commit writes the changelog of every published package it raises', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/package.json'), {
      name: '@leyyo/demo-a',
      version: '1.2.3',
      keywords: ['x-be-component', 'x-mr-child'],
      files: ['dist'],
    });
    write(path.join(root, 'workspaces/a/new.txt'), 'hello');
    git(root, 'add', 'workspaces/a');
    testMatch.same(commit(nodeShell, root, 'add a file'), {
      raised: ['@leyyo/demo-a@1.2.4'],
      left: [],
    });
    const now = new Date();
    const day = `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    assert.equal(
      git(root, 'show', 'HEAD:workspaces/a/CHANGELOG.md'),
      `# Changelog\n\n## 1.2.4 (${day})\n\nadd a file`,
    );
    assert.ok(git(root, 'show', 'HEAD:workspaces/a/package.json').includes('"CHANGELOG.md"'));
    assert.equal(fs.existsSync(path.join(root, 'workspaces/b', CHANGELOG_FILE)), false);
    assert.equal(git(root, 'status', '--porcelain'), '');
    // A version raised by hand gets its section too, on top of the old one.
    write(path.join(root, 'workspaces/a/more.txt'), 'more');
    git(root, 'add', 'workspaces/a/more.txt');
    bump(root, 'minor', ['workspaces/a/package.json']);
    testMatch.same(commit(nodeShell, root, 'a minor step'), { raised: [], left: [] });
    assert.ok(
      git(root, 'show', 'HEAD:workspaces/a/CHANGELOG.md').startsWith(
        `# Changelog\n\n## 1.3.0 (${day})\n\na minor step\n\n## 1.2.4 (${day})`,
      ),
    );
    // An unstaged edit of the changelog stops the commit; nothing is written or committed.
    const notes = path.join(root, 'workspaces/a', CHANGELOG_FILE);
    const edited = `${fs.readFileSync(notes, 'utf8')}\nmine, not staged\n`;
    fs.writeFileSync(notes, edited);
    write(path.join(root, 'workspaces/a/last.txt'), 'last');
    git(root, 'add', 'workspaces/a/last.txt');
    assert.equal(
      (testTool.errorOf(() => commit(nodeShell, root, 'blocked')) as DeveloperError).code,
      'leyyo.cli.commit.unstaged',
    );
    assert.equal(fs.readFileSync(notes, 'utf8'), edited);
    assert.equal(read(path.join(root, 'workspaces/a/package.json')).version, '1.3.0');
    // A refused commit removes a changelog it made, from the index too.
    git(root, 'checkout', '--', 'workspaces/a/CHANGELOG.md');
    write(path.join(root, 'workspaces/b/x.txt'), 'x');
    git(root, 'add', 'workspaces/b/x.txt');
    write(path.join(root, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n');
    fs.chmodSync(path.join(root, '.git/hooks/pre-commit'), 0o755);
    assert.throws(() => commit(nodeShell, root, 'refused'));
    testMatch.same(git(root, 'diff', '--cached', '--name-only').split('\n').sort(), [
      'workspaces/a/last.txt',
      'workspaces/b/x.txt',
    ]);
    assert.equal(fs.existsSync(path.join(root, 'workspaces/b', CHANGELOG_FILE)), false);
    fs.rmSync(path.join(root, '.git/hooks/pre-commit'));
    // A private package (an application) gets none.
    write(path.join(root, 'workspaces/b/package.json'), {
      name: '@leyyo/demo-b',
      version: '1.2.3',
      private: true,
      keywords: ['x-bare-app', 'x-mr-child'],
    });
    git(root, 'add', 'workspaces/b/package.json');
    commit(nodeShell, root, 'b becomes an application');
    assert.equal(fs.existsSync(path.join(root, 'workspaces/b', CHANGELOG_FILE)), false);
    assert.ok(
      git(root, 'show', 'HEAD:workspaces/a/CHANGELOG.md').includes('b becomes an application'),
    );
  });
});
