import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import {
  bannerOf,
  bump,
  cleanCheck,
  cli,
  commit,
  copyAssets,
  guard,
  installGuard,
  minify,
  nextVersion,
  nodeShell,
  PRE_COMMIT,
  publish,
  versionFiles,
  writeBanners,
} from '@leyyo/cli';
import { FakeShell, makeCluster } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
});

const errorOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
};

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-cli-repo-'));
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
    expect((errorOf(() => nextVersion('1.2', 'build')) as DeveloperError).code).toBe(
      'leyyo.cli.version.invalid',
    );
    expect((errorOf(() => nextVersion('1.2.3', 'huge')) as DeveloperError).code).toBe(
      'leyyo.cli.version.invalid',
    );
  });

  it('[3.1.2] bump aligns every version file and the lock file on the highest one raised', () => {
    const root = makeRepo();
    write(path.join(root, 'workspaces/b/package.json'), {
      name: '@leyyo/demo-b',
      version: '1.2.9',
    });
    expect(versionFiles(root)).toEqual(['workspaces/a/package.json', 'workspaces/b/package.json']);
    expect(bump(root)).toEqual({ from: '1.2.9', to: '1.2.10', files: versionFiles(root) });
    expect(read(path.join(root, 'workspaces/a/package.json')).version).toBe('1.2.10');
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string }>;
    };
    expect(lock.packages['workspaces/b']?.version).toBe('1.2.10');
    expect(bump(root, 'minor').to).toBe('1.3.0');
    const single = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-cli-one-'));
    write(path.join(single, 'package.json'), { name: '@leyyo/x', version: '0.1.0' });
    expect(bump(single).to).toBe('0.1.1');
    const none = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-cli-none-'));
    write(path.join(none, 'package.json'), { name: 'x' });
    expect((errorOf(() => bump(none)) as DeveloperError).code).toBe('leyyo.cli.version.none');
  });
});

describe('[3.2] commit and guard', () => {
  it('[3.2.1] the guard stops a commit whose version is not raised', () => {
    const root = makeRepo();
    write(path.join(root, 'src.txt'), 'x');
    git(root, 'add', '-A');
    expect(
      (
        errorOf(() => {
          guard(nodeShell, root);
        }) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.guard.version');
    bump(root);
    git(root, 'add', '-A');
    expect(() => {
      guard(nodeShell, root);
    }).not.toThrow();
    write(path.join(root, 'workspaces/a/package.json'), {
      name: '@leyyo/demo-a',
      version: '9.0.0',
    });
    git(root, 'add', '-A');
    expect(
      (
        errorOf(() => {
          guard(nodeShell, root);
        }) as DeveloperError
      ).params['problems'],
    ).toEqual([expect.stringContaining('the workspaces must share one version')]);
  });

  it('[3.2.2] commit commits what is staged, raises the build number and leaves the rest', () => {
    const root = makeRepo();
    write(path.join(root, 'new.txt'), 'hello');
    write(path.join(root, 'other.txt'), 'not mine');
    git(root, 'add', 'new.txt');
    const result = commit(nodeShell, root, 'add a file');
    expect(result).toEqual({ bumped: '1.2.4', left: ['other.txt'] });
    expect(git(root, 'log', '-1', '--format=%s')).toBe('add a file');
    expect(git(root, 'status', '--porcelain')).toBe('?? other.txt');
    expect(git(root, 'show', 'HEAD:workspaces/b/package.json')).toContain('1.2.4');
    expect(git(root, 'show', 'HEAD:package-lock.json')).toContain('1.2.4');
    expect((errorOf(() => commit(nodeShell, root, 'again')) as DeveloperError).code).toBe(
      'leyyo.cli.commit.nothing',
    );
    expect((errorOf(() => commit(nodeShell, root, ' ')) as DeveloperError).code).toBe(
      'leyyo.cli.commit.no-message',
    );
    // A version raised by leyyo bump (not staged) is staged with the commit, and kept.
    bump(root, 'minor');
    expect(commit(nodeShell, root, 'minor step')).toEqual({
      bumped: undefined,
      left: ['other.txt'],
    });
    expect(git(root, 'show', 'HEAD:workspaces/a/package.json')).toContain('1.3.0');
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
        errorOf(() => {
          cleanCheck(nodeShell, root);
        }) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.clean.changes');
    git(root, 'add', '-A');
    bump(root);
    git(root, 'commit', '-q', '-am', 'hook');
    expect(
      (
        errorOf(() => {
          cleanCheck(nodeShell, root);
        }) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.clean.no-upstream');
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-cli-remote-'));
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
        errorOf(() => {
          cleanCheck(nodeShell, root);
        }) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.clean.not-pushed');
  });

  it('[3.2.4] a version file with a change nobody staged stops the commit; a failed commit restores', () => {
    const root = makeRepo();
    write(path.join(root, 'x.txt'), 'x');
    git(root, 'add', 'x.txt');
    // Another session added a dependency to workspace a and did not stage it.
    const file = path.join(root, 'workspaces/a/package.json');
    const theirs = { name: '@leyyo/demo-a', version: '1.2.3', dependencies: { lodash: '^4' } };
    write(file, theirs);
    expect((errorOf(() => commit(nodeShell, root, 'mine')) as DeveloperError).code).toBe(
      'leyyo.cli.commit.unstaged',
    );
    expect(read(file)).toEqual(theirs);
    expect(git(root, 'log', '-1', '--format=%s')).toBe('first');
    git(root, 'checkout', '--', 'workspaces/a/package.json');
    // A hook that refuses the commit: the versions and the index are as they were.
    write(path.join(root, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n');
    fs.chmodSync(path.join(root, '.git/hooks/pre-commit'), 0o755);
    expect(() => commit(nodeShell, root, 'refused')).toThrow();
    expect(read(file).version).toBe('1.2.3');
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('x.txt');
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
    // A monorepo shares one version: both workspaces end up on 2.0.1.
    expect(done.map((p) => p.label)).toEqual(['@leyyo/demo@2.0.1', '@leyyo/demo-old@2.0.1']);
    expect(shell.runs.slice(-5)).toEqual([
      'demo-mono: git push',
      'demo-mono: npm test',
      'demo-mono: npm run build',
      'demo-mono: npm publish ./workspaces/demo --registry https://registry.npmjs.org',
      'demo-mono: npm publish ./workspaces/demo-old --registry https://registry.npmjs.org',
    ]);
    shell.published['@leyyo/demo@2.0.1'] = '2.0.1';
    shell.published['@leyyo/demo-old@2.0.1'] = '2.0.1';
    expect(await publish(shell, root)).toEqual([]);
    await expect(publish(shell, root, { registry: 'nowhere' })).rejects.toMatchObject({
      code: 'leyyo.cli.publish.unknown-registry',
    });
  });

  it('[3.4.2] the local commands run through leyyo', async () => {
    const root = makeRepo();
    const lines = logger.$testCapture();
    await cli.one(['bump', 'minor'], root);
    expect(lines.at(-1)?.fields).toMatchObject({ from: '1.2.3', to: '1.3.0' });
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
    bump(root);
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
    const error = await publish(shell, root, { message: 'release' }).catch((e: unknown) => e);
    expect((error as DeveloperError).message).toContain("Named export 'GrpcStatus' not found");
    expect(shell.runs.filter((r) => r.includes('npm publish'))).toEqual([]);
    expect(shell.runs).toContain('store-mono: npm run build');
  });
});
