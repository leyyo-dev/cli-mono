import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BaseError, DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import {
  bannerOf,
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
  PRE_COMMIT,
  Project,
  publish,
  satisfies,
  versionFiles,
  writeBanners,
} from '@leyyo/cli';
import { FakeShell, makeCluster } from './fixture.ts';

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

describe('[3.1] versions', () => {
  it('[3.1.1] the next version by step', () => {
    expect(nextVersion('1.2.3')).toBe('1.2.4');
    expect(nextVersion('1.2.0-beta.1')).toBe('1.2.0-beta.2');
    expect(nextVersion('1.2.0-beta')).toBe('1.2.0-beta.1');
    expect(nextVersion('1.2.3', 'patch')).toBe('1.2.4');
    expect(nextVersion('1.2.3-rc.1', 'patch')).toBe('1.2.3');
    expect(nextVersion('1.2.3', 'minor')).toBe('1.3.0');
    expect(nextVersion('1.2.3', 'major')).toBe('2.0.0');
    expect(nextVersion('1.2.3', 'beta')).toBe('1.2.4-beta.1');
    expect(nextVersion('1.2.4-beta.1', 'beta')).toBe('1.2.4-beta.2');
    expect(nextVersion('1.2.3', '4.0.0')).toBe('4.0.0');
    expect((testTool.errorOf(() => nextVersion('1.2', 'build')) as DeveloperError).code).toBe(
      'leyyo.cli.version.invalid',
    );
    expect((testTool.errorOf(() => nextVersion('1.2.3', 'huge')) as DeveloperError).code).toBe(
      'leyyo.cli.version.invalid',
    );
  });

  it('[3.1.2] bump raises each package from its own version; the lock follows', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/b/package.json'), {
      name: '@leyyo/demo-b',
      version: '1.2.9',
    });
    expect(versionFiles(root)).toEqual(['workspaces/a/package.json', 'workspaces/b/package.json']);
    expect(bump(root)).toEqual({
      raised: [
        { file: 'workspaces/a/package.json', name: '@leyyo/demo-a', from: '1.2.3', to: '1.2.4' },
        { file: 'workspaces/b/package.json', name: '@leyyo/demo-b', from: '1.2.9', to: '1.2.10' },
      ],
      files: [...versionFiles(root), 'package-lock.json'],
    });
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string }>;
    };
    expect(lock.packages['workspaces/b']?.version).toBe('1.2.10');
    expect(bump(root, 'minor', ['workspaces/a/package.json']).raised.map((r) => r.to)).toEqual([
      '1.3.0',
    ]);
    expect(read(path.join(root, 'workspaces/b/package.json')).version).toBe('1.2.10');
    const single = testKit.tempFolder({}).path;
    write(path.join(single, 'package.json'), { name: '@leyyo/x', version: '0.1.0' });
    expect(bump(single).raised[0]?.to).toBe('0.1.1');
    const none = testKit.tempFolder({}).path;
    write(path.join(none, 'package.json'), { name: 'x' });
    expect((testTool.errorOf(() => bump(none)) as DeveloperError).code).toBe(
      'leyyo.cli.version.none',
    );
  });

  it('[3.1.3] a range holds a version as npm reads it', () => {
    expect(satisfies('4.1.9', '^4.1.2')).toBe(true);
    expect(satisfies('5.0.0', '^4.1.2')).toBe(false);
    expect(satisfies('4.1.1', '^4.1.2')).toBe(false);
    expect(satisfies('0.2.5', '^0.2.1')).toBe(true);
    expect(satisfies('0.3.0', '^0.2.1')).toBe(false);
    expect(satisfies('0.0.4', '^0.0.3')).toBe(false);
    expect(satisfies('1.2.9', '~1.2.0')).toBe(true);
    expect(satisfies('1.3.0', '~1.2.0')).toBe(false);
    expect(satisfies('9.0.0', '>=1.0.0')).toBe(true);
    expect(satisfies('1.2.3', '1.2.3')).toBe(true);
    expect(satisfies('1.2.4', '1.2.3')).toBe(false);
    expect(satisfies('1.2.4', '*')).toBe(true);
    expect(satisfies('1.3.0-beta.1', '^1.2.0')).toBe(false);
    expect(satisfies('1.3.0-beta.2', '^1.3.0-beta.1')).toBe(true);
    expect(satisfies('1.2.3', 'latest')).toBe(false);
  });

  it('[3.1.4] the packages a change touches; a range left moves and raises its package', () => {
    const files = [
      'workspaces/a/package.json',
      'workspaces/ng/projects/x/package.json',
      'workspaces/ng/projects/y/package.json',
    ];
    const versionOnly = (f: string): boolean => f === 'workspaces/a/package.json';
    const changed = (list: string[]): string[] => changedPackages('/', list, versionOnly, files);
    expect(changed(['workspaces/a/src/x.ts'])).toEqual(['workspaces/a/package.json']);
    expect(changed(['workspaces/a/package.json', 'package-lock.json', 'README.md'])).toEqual([]);
    expect(changed(['workspaces/ng/projects/x/src/x.ts'])).toEqual([
      'workspaces/ng/projects/x/package.json',
    ]);
    expect(changed(['workspaces/ng/angular.json'])).toEqual(files.slice(1));
    expect(changedPackages('/', ['src/x.ts'], () => false, ['package.json'])).toEqual([
      'package.json',
    ]);
    const root = makeRepo('0.1.0');
    write(path.join(root, 'workspaces/b/package.json'), {
      name: '@leyyo/demo-b',
      version: '0.1.0',
      peerDependencies: { '@leyyo/demo-a': '^0.1.0' },
      devDependencies: { '@leyyo/demo-a': '*' },
    });
    // A build number stays in ^0.1.0: b keeps its version.
    expect(bump(root, 'build', ['workspaces/a/package.json']).raised).toHaveLength(1);
    // A minor on 0.x leaves it: b gets ^0.2.0 and its build number.
    expect(bump(root, 'minor', ['workspaces/a/package.json']).raised).toEqual([
      { file: 'workspaces/a/package.json', name: '@leyyo/demo-a', from: '0.1.1', to: '0.2.0' },
      { file: 'workspaces/b/package.json', name: '@leyyo/demo-b', from: '0.1.0', to: '0.1.1' },
    ]);
    const b = JSON.parse(fs.readFileSync(path.join(root, 'workspaces/b/package.json'), 'utf8')) as {
      peerDependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(b.peerDependencies['@leyyo/demo-a']).toBe('^0.2.0');
    expect(b.devDependencies['@leyyo/demo-a']).toBe('*');
  });
  it('[3.1.5] a pre-release is released or moved on as npm raises it', () => {
    // A step whose pre-release this is releases it; npm version gives the same.
    expect(nextVersion('2.0.0-beta.3', 'major')).toBe('2.0.0');
    expect(nextVersion('2.1.0-beta.3', 'major')).toBe('3.0.0');
    expect(nextVersion('1.3.0-beta.1', 'minor')).toBe('1.3.0');
    expect(nextVersion('1.3.1-beta.1', 'minor')).toBe('1.4.0');
    expect(nextVersion('1.3.0-beta.1', 'patch')).toBe('1.3.0');
    // beta to rc of the same version; back to beta only above it.
    expect(nextVersion('1.3.0-beta.2', 'rc')).toBe('1.3.0-rc.1');
    expect(nextVersion('1.3.0-rc.1', 'rc')).toBe('1.3.0-rc.2');
    expect(nextVersion('1.3.0-rc.2', 'beta')).toBe('1.3.1-beta.1');
    expect(nextVersion('1.3.0', 'rc')).toBe('1.3.1-rc.1');
  });

  it('[3.1.6] partial versions, x-ranges, comparator sets, hyphens and || are ranges', () => {
    expect(satisfies('4.3.0', '^4.1')).toBe(true);
    expect(satisfies('5.0.0', '^4.1')).toBe(false);
    expect(satisfies('4.0.9', '^4.1')).toBe(false);
    expect(satisfies('0.3.1', '^0.3')).toBe(true);
    expect(satisfies('0.4.0', '^0.3')).toBe(false);
    expect(satisfies('1.9.0', '1.x')).toBe(true);
    expect(satisfies('2.0.0', '1.x')).toBe(false);
    expect(satisfies('1.2.7', '1.2')).toBe(true);
    expect(satisfies('1.3.0', '~1.2')).toBe(false);
    expect(satisfies('1.5.0', '>=1 <2')).toBe(true);
    expect(satisfies('2.0.0', '>=1 <2')).toBe(false);
    expect(satisfies('1.5.0', '>= 1.2.0 < 2')).toBe(true);
    expect(satisfies('2.3.9', '1.2 - 2.3')).toBe(true);
    expect(satisfies('2.4.0', '1.2 - 2.3')).toBe(false);
    expect(satisfies('3.1.0', '^1.0.0 || ^3.0.0')).toBe(true);
    expect(satisfies('2.1.0', '^1.0.0 || ^3.0.0')).toBe(false);
    expect(satisfies('2.0.0', '>1')).toBe(true);
    expect(satisfies('1.9.9', '>1')).toBe(false);
    expect(satisfies('1.9.9', '<=1')).toBe(true);
    expect(satisfies('2.0.0-beta.1', '<2')).toBe(false);
    expect(satisfies('2.0.0', 'v2.0.0')).toBe(true);
    for (const range of ['^4.1', '1.x', '>=1 <2', '*', '~1', '1.2 - 2', '<2 || >3']) {
      expect(isVersionRange(range), range).toBe(true);
    }
    for (const range of ['workspace:*', 'file:../core', 'link:../x', 'latest', 'npm:x@^1']) {
      expect(isVersionRange(range), range).toBe(false);
    }
  });

  it('[3.1.7] only version ranges are left; links, paths and tags stay', () => {
    expect(leaves('5.0.0', '^4.1')).toBe(true);
    expect(leaves('4.3.0', '^4.1')).toBe(false);
    expect(leaves('2.0.0', '>=1 <2')).toBe(true);
    for (const range of ['*', 'workspace:*', 'workspace:^1.0.0', 'file:../core-1.0.0.tgz']) {
      expect(leaves('5.0.0', range), range).toBe(false);
    }
    for (const range of ['link:../core', 'git+https://github.com/x/y.git', 'latest']) {
      expect(leaves('5.0.0', range), range).toBe(false);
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
    expect(project.leftBy(versions)).toEqual(['@leyyo/f@5.0.0']);
    project.useVersions(versions);
    const after = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      peerDependencies: Record<string, string>;
    };
    expect(after.peerDependencies).toEqual({ ...ranges, '@leyyo/f': '^5.0.0' });
  });
});

describe('[3.2] commit and guard', () => {
  it('[3.2.1] the guard wants the changed packages raised and the others untouched', () => {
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
    expect(() => {
      guard(nodeShell, root);
    }).not.toThrow();
    write(path.join(root, 'workspaces/a/src.txt'), 'x');
    git(root, 'add', '-A');
    expect(problemsOf()).toEqual([
      expect.stringContaining('workspaces/a/package.json: its package changed'),
    ]);
    bump(root, 'build', ['workspaces/a/package.json']);
    git(root, 'add', '-A');
    expect(() => {
      guard(nodeShell, root);
    }).not.toThrow();
    // b did not change, so its version stays.
    write(path.join(root, 'workspaces/b/package.json'), {
      name: '@leyyo/demo-b',
      version: '9.0.0',
      keywords: ['x-be-component', 'x-mr-child'],
    });
    git(root, 'add', '-A');
    expect(problemsOf()).toEqual([
      expect.stringContaining('workspaces/b/package.json: nothing of its package changed'),
    ]);
    expect(guardProblems(nodeShell, root, true).map((p) => p.kind)).toEqual(['stray']);
  });

  it('[3.2.2] commit commits what is staged, raises the build number and leaves the rest', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/new.txt'), 'hello');
    write(path.join(root, 'other.txt'), 'not mine');
    git(root, 'add', 'workspaces/a/new.txt');
    const result = commit(nodeShell, root, 'add a file');
    expect(result).toEqual({ raised: ['@leyyo/demo-a@1.2.4'], left: ['other.txt'] });
    expect(git(root, 'log', '-1', '--format=%s')).toBe('add a file');
    expect(git(root, 'status', '--porcelain')).toBe('?? other.txt');
    expect(git(root, 'show', 'HEAD:workspaces/a/package.json')).toContain('1.2.4');
    // Packages version on their own: b did not change.
    expect(git(root, 'show', 'HEAD:workspaces/b/package.json')).toContain('1.2.3');
    expect(git(root, 'show', 'HEAD:package-lock.json')).toContain('1.2.4');
    expect((testTool.errorOf(() => commit(nodeShell, root, 'again')) as DeveloperError).code).toBe(
      'leyyo.cli.commit.nothing',
    );
    expect((testTool.errorOf(() => commit(nodeShell, root, ' ')) as DeveloperError).code).toBe(
      'leyyo.cli.commit.no-message',
    );
    // A version raised by leyyo bump (not staged) is staged with the commit, and kept.
    write(path.join(root, 'workspaces/a/more.txt'), 'more');
    git(root, 'add', 'workspaces/a/more.txt');
    bump(root, 'minor', ['workspaces/a/package.json']);
    expect(commit(nodeShell, root, 'minor step')).toEqual({ raised: [], left: ['other.txt'] });
    expect(git(root, 'show', 'HEAD:workspaces/a/package.json')).toContain('1.3.0');
    // Raising a package that did not change is refused.
    write(path.join(root, 'workspaces/a/last.txt'), 'last');
    git(root, 'add', 'workspaces/a/last.txt');
    bump(root, 'build', ['workspaces/b/package.json']);
    expect((testTool.errorOf(() => commit(nodeShell, root, 'stray')) as DeveloperError).code).toBe(
      'leyyo.cli.commit.versions',
    );
  });

  it('[3.2.3] the hook is installed; a tree that is not pushed is not clean', () => {
    const root = makeRepo();
    expect(installGuard(nodeShell, root)).toBe(true);
    expect(fs.readFileSync(path.join(root, '.githooks/pre-commit'), 'utf8')).toBe(PRE_COMMIT);
    expect(git(root, 'config', 'core.hooksPath')).toBe('.githooks');
    expect(installGuard(nodeShell, root)).toBe(false);
    expect(installGuard(nodeShell, os.tmpdir())).toBe(false);
    // The hook runs the global leyyo, which tests do not have.
    git(root, 'config', '--unset', 'core.hooksPath');
    expect(
      (
        testTool.errorOf(() => {
          cleanCheck(nodeShell, root);
        }) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.clean.changes');
    git(root, 'add', '-A');
    bump(root);
    git(root, 'commit', '-q', '-am', 'hook');
    expect(
      (
        testTool.errorOf(() => {
          cleanCheck(nodeShell, root);
        }) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.clean.no-upstream');
    const remote = testKit.tempFolder({}).path;
    git(remote, 'init', '-q', '--bare');
    git(root, 'remote', 'add', 'origin', remote);
    git(root, 'push', '-q', '-u', 'origin', 'main');
    expect(() => {
      cleanCheck(nodeShell, root);
    }).not.toThrow();
    write(path.join(root, 'c.txt'), 'c');
    git(root, 'add', '-A');
    bump(root);
    git(root, 'commit', '-q', '-am', 'later');
    expect(
      (
        testTool.errorOf(() => {
          cleanCheck(nodeShell, root);
        }) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.clean.not-pushed');
  });

  it('[3.2.4] a version file with a change nobody staged stops the commit; a failed commit restores', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/x.txt'), 'x');
    git(root, 'add', 'workspaces/a/x.txt');
    // Another session added a dependency to workspace b and did not stage it.
    const theirsFile = path.join(root, 'workspaces/b/package.json');
    const theirs = { name: '@leyyo/demo-b', version: '1.2.3', dependencies: { lodash: '^4' } };
    write(theirsFile, theirs);
    expect((testTool.errorOf(() => commit(nodeShell, root, 'mine')) as DeveloperError).code).toBe(
      'leyyo.cli.commit.unstaged',
    );
    expect(read(theirsFile)).toEqual(theirs);
    expect(git(root, 'log', '-1', '--format=%s')).toBe('first');
    git(root, 'checkout', '--', 'workspaces/b/package.json');
    const file = path.join(root, 'workspaces/a/package.json');
    // A hook that refuses the commit: the versions and the index are as they were.
    write(path.join(root, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n');
    fs.chmodSync(path.join(root, '.git/hooks/pre-commit'), 0o755);
    expect(() => commit(nodeShell, root, 'refused')).toThrow();
    expect(read(file).version).toBe('1.2.3');
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('workspaces/a/x.txt');
  });
  it('[3.2.5] a moved file changes both packages; paths with other letters are read as they are', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/moved.txt'), 'moved');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'add');
    git(root, 'mv', 'workspaces/a/moved.txt', 'workspaces/b/moved.txt');
    expect(changedVersionFiles(nodeShell, root, true).sort()).toEqual([
      'workspaces/a/package.json',
      'workspaces/b/package.json',
    ]);
    expect(changedVersionFiles(nodeShell, root, false).sort()).toEqual([
      'workspaces/a/package.json',
      'workspaces/b/package.json',
    ]);
    git(root, 'commit', '-q', '-m', 'move');
    write(path.join(root, 'workspaces/b/çiçek ağacı.txt'), 'flower');
    expect(changedVersionFiles(nodeShell, root, false)).toEqual(['workspaces/b/package.json']);
    git(root, 'add', '-A');
    expect(changedVersionFiles(nodeShell, root, true)).toEqual(['workspaces/b/package.json']);
    expect(guardProblems(nodeShell, root, true).map((p) => p.file)).toEqual([
      'workspaces/b/package.json',
    ]);
  });

  it('[3.2.6] a captured output above 1 MiB is read; above the limit it fails with its cause', () => {
    const root = testKit.tempFolder({}).path;
    const print = (bytes: number): string => `process.stdout.write('x'.repeat(${String(bytes)}))`;
    expect(nodeShell.capture(process.execPath, ['-e', print(3 * 1024 * 1024)], root)).toHaveLength(
      3 * 1024 * 1024,
    );
    const error = testTool.errorOf(() =>
      nodeShell.capture(process.execPath, ['-e', print(CAPTURE_MAX_BYTES + 1024)], root),
    ) as BaseError;
    expect(error.name).toBe('CliCommandError');
    expect(error.message).toContain('MiB of output');
    expect(error.params).toMatchObject({ maxBytes: CAPTURE_MAX_BYTES });
  });
});

describe('[3.3] files', () => {
  it('[3.3.1] assets are copied fresh; an empty folder keeps a .gitkeep', () => {
    const root = makeRepo();
    fs.mkdirSync(path.join(root, 'workspaces/a/src'), { recursive: true });
    write(path.join(root, 'workspaces/a/src/assets/mail.html'), '<p/>');
    write(path.join(root, 'workspaces/a/dist/assets/old.html'), 'old');
    fs.mkdirSync(path.join(root, 'workspaces/b/src'), { recursive: true });
    expect(copyAssets(root).map((d) => path.basename(d))).toEqual(['a', 'b']);
    expect(fs.readdirSync(path.join(root, 'workspaces/a/dist/assets'))).toEqual(['mail.html']);
    expect(fs.readdirSync(path.join(root, 'workspaces/b/src/assets'))).toEqual(['.gitkeep']);
    expect(fs.readdirSync(path.join(root, 'workspaces/b/dist/assets'))).toEqual(['.gitkeep']);
  });

  it('[3.3.2] banners are added once, then kept; long names split at dashes', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/a/README.md'), '# @leyyo/demo-a\n');
    const changed = writeBanners(root).map((f) => path.relative(root, f));
    expect(changed).toEqual(['README.md', 'workspaces/a/README.md', 'workspaces/b/README.md']);
    const readme = fs.readFileSync(path.join(root, 'workspaces/a/README.md'), 'utf8');
    expect(readme.startsWith('<!-- prettier-ignore-start -->\n<!-- banner:start -->')).toBe(true);
    expect(writeBanners(root)).toEqual([]);
    expect(
      bannerOf({ name: '@leyyo/a-very-long-package-name-for-a-banner' }).split('\n\n').length,
    ).toBeGreaterThan(1);
  });

  it('[3.3.3] minify keeps class and function names and writes a source map', async () => {
    const root = makeRepo();
    const file = path.join(root, 'workspaces/a/dist/index.js');
    write(
      file,
      'export class OrderService {\n  total(items) {\n    return items.reduce((sum, item) => sum + item.price, 0);\n  }\n}\n',
    );
    write(path.join(root, 'workspaces/a/dist/assets/raw.js'), 'const  keep = 1;');
    const [result] = await minify(root);
    expect(result?.after).toBeLessThan(result?.before ?? 0);
    const code = fs.readFileSync(file, 'utf8');
    expect(code).toContain('class OrderService');
    expect(code).toContain('sourceMappingURL=index.js.map');
    expect(fs.existsSync(`${file}.map`)).toBe(true);
    expect(fs.readFileSync(path.join(root, 'workspaces/a/dist/assets/raw.js'), 'utf8')).toBe(
      'const  keep = 1;',
    );
  });
});

describe('[3.4] publish', () => {
  it('[3.4.1] commits with a message, pushes, tests, builds and publishes what is missing', async () => {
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
    await expect(publish(shell, root)).rejects.toMatchObject({ code: 'leyyo.cli.publish.changes' });
    expect(await publish(shell, root, { isDryRun: true })).toEqual([
      { label: '@leyyo/demo@2.0.0', dir: path.join(root, 'workspaces/demo') },
    ]);
    const done = await publish(shell, root, { message: 'release', registry: 'npm' });
    // Packages version on their own: only demo changed, so only demo is raised and published.
    expect(done.map((p) => p.label)).toEqual(['@leyyo/demo@2.0.1']);
    expect(shell.runs.slice(-4)).toEqual([
      'demo-mono: git push',
      'demo-mono: npm test',
      'demo-mono: npm run build',
      'demo-mono: npm publish ./workspaces/demo --registry https://registry.npmjs.org',
    ]);
    shell.published['@leyyo/demo@2.0.1'] = '2.0.1';
    expect(await publish(shell, root)).toEqual([]);
    await expect(publish(shell, root, { registry: 'nowhere' })).rejects.toMatchObject({
      code: 'leyyo.cli.publish.unknown-registry',
    });
  });

  it('[3.4.2] the local commands run through leyyo', async () => {
    const root = makeRepo();
    const lines = logger.$testCapture();
    await expect(cli.one(['bump'], root)).rejects.toMatchObject({
      code: 'leyyo.cli.version.unchanged',
    });
    await cli.one(['bump', 'patch', '-w', 'b'], root);
    expect(lines.at(-1)?.fields).toMatchObject({ package: '@leyyo/demo-b', to: '1.2.4' });
    git(root, 'checkout', '--', 'workspaces/b/package.json', 'package-lock.json');
    write(path.join(root, 'workspaces/a/x.txt'), 'x');
    git(root, 'add', 'workspaces/a/x.txt');
    await cli.one(['bump', 'minor'], root);
    expect(lines.at(-1)?.fields).toMatchObject({
      package: '@leyyo/demo-a',
      from: '1.2.3',
      to: '1.3.0',
    });
    await cli.one(['commit', '-m', 'minor step'], root);
    expect(git(root, 'log', '-1', '--format=%s')).toBe('minor step');
    fs.mkdirSync(path.join(root, 'workspaces/a/src'), { recursive: true });
    await cli.one(['assets'], path.join(root, 'workspaces/a'));
    await cli.one(['banner'], root);
    await cli.one(['minify'], root);
    write(path.join(root, '.git/leyyo-staged'), 'from stage\n');
    git(root, 'add', '-A');
    await cli.one(['commit'], root);
    expect(git(root, 'log', '-1', '--format=%s')).toBe('from stage');
    write(path.join(root, 'workspaces/a/y.txt'), 'y');
    bump(root, 'build', ['workspaces/a/package.json']);
    git(root, 'add', '-A');
    await cli.one(['guard'], root);
    git(root, 'commit', '-q', '-m', 'guarded');
    await cli.one(['guard', 'install'], root);
    git(root, 'config', '--unset', 'core.hooksPath');
    await expect(cli.one(['clean-check'], root)).rejects.toMatchObject({
      code: 'leyyo.cli.clean.changes',
    });
    bump(root);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'hook');
    await expect(cli.one(['clean-check'], root)).rejects.toMatchObject({
      code: 'leyyo.cli.clean.no-upstream',
    });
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
    await cli.one(['publish', '--dry-run'], root);
    expect(lines.at(-1)).toMatchObject({ message: 'would publish' });
    expect(lines.filter((l) => l.message === 'loads')).toHaveLength(2);
  });

  it('[3.4.3] a build that does not load in Node.js stops the publish before anything goes out', async () => {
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
    await expect(publish(shell, root, { isDryRun: true })).rejects.toMatchObject(failure);
    await expect(publish(shell, root, { message: 'release' })).rejects.toMatchObject({
      code: 'leyyo.cli.publish.load-failed',
      params: { package: '@leyyo/store@1.0.1' },
    });
    const error = await testTool.rejectionOf(publish(shell, root, { message: 'release' }));
    expect((error as DeveloperError).message).toContain("Named export 'GrpcStatus' not found");
    expect(shell.runs.filter((r) => r.includes('npm publish'))).toEqual([]);
    expect(shell.runs).toContain('store-mono: npm run build');
  });
});
