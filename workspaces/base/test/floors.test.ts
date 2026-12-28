import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
// Everything from the sources: floorCheck and dryShellOf are not exported, and a second copy of
// the package (its build, under `--mode dist`) would define the FQNs of its errors twice.
import { cli } from '../src/index.ts';
import { CliCommandError } from '../src/cli-command.error.ts';
import { floorCheck } from '../src/local/floors.ts';
import { registryView } from '../src/local/registry-view.ts';
import { dryShellOf, publish } from '../src/local/release.ts';
import { FakeShell, makeCluster } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
});

/** Writes files under a folder. */
function writeAll(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
}

/** The `@leyyo/core` of a version as its tarball holds it: `.` and `./testing`. */
function coreFiles(version: string, names: readonly string[]): Record<string, string> {
  return {
    'package.json': JSON.stringify({
      name: '@leyyo/core',
      version,
      exports: {
        '.': { '@leyyo/source': './src/index.ts', types: './dist/index.d.ts', default: './x.js' },
        './testing': { types: './dist/testing/index.d.ts', default: './t.js' },
      },
    }),
    'dist/index.d.ts': [
      "export * from './errors.ts';",
      ...names.map((n) => `export declare const ${n}: number;`),
      '',
    ].join('\n'),
    'dist/errors.d.ts': 'export declare class DeveloperError {}\n',
    'dist/testing/index.d.ts': 'export interface Tool { readonly x: number }\n',
  };
}

/**
 * A FakeShell with a registry of `@leyyo/core` tarballs: `npm view <name> versions --json` lists
 * them, `npm pack` writes the tarball of one (with the real tar), `tar` runs; `packed` counts the
 * tarballs it was asked for.
 */
class RegistryTarShell extends FakeShell {
  readonly packed: string[] = [];

  constructor(private readonly _versions: Readonly<Record<string, Record<string, string>>>) {
    super();
  }

  override capture(command: string, args: readonly string[], cwd: string): string {
    const [first, label = ''] = args;
    if (command === 'npm' && first === 'view' && args.includes('versions')) {
      if (label !== '@leyyo/core') {
        // As the shell of the process throws it: npm's answer is in the cause, not the message.
        const npm = Object.assign(new RangeError('Command failed'), {
          stderr: Buffer.from('npm error code E404\nnpm error 404 Not Found'),
        });
        throw CliCommandError.from(npm, { command: `npm view ${label}`, project: cwd });
      }
      return JSON.stringify(Object.keys(this._versions));
    }
    if (command === 'npm' && first === 'pack') {
      this.packed.push(label);
      const version = label.slice(label.lastIndexOf('@') + 1);
      const into = args[args.indexOf('--pack-destination') + 1] ?? '';
      const source = testKit.tempFolder({}).path;
      writeAll(path.join(source, 'package'), this._versions[version] ?? {});
      const file = `leyyo-core-${version}.tgz`;
      execFileSync('tar', ['-czf', path.join(into, file), '-C', source, 'package']);
      return JSON.stringify([{ filename: file }]);
    }
    if (command === 'tar') {
      return execFileSync('tar', args, { cwd, encoding: 'utf8' });
    }
    return super.capture(command, args, cwd);
  }
}

/** The cache monorepo: `@leyyo/cache` importing `lookup` of `@leyyo/core` at `range`. */
function makeCache(range: string): string {
  const { pwd } = makeCluster({
    'cache-mono': [{ name: 'cache', version: '1.0.0', peers: { '@leyyo/core': range } }],
  });
  const root = pwd('cache-mono');
  writeAll(root, {
    'workspaces/cache/src/index.ts': [
      "import { DeveloperError, lookup } from '@leyyo/core';",
      "import type { Tool } from '@leyyo/core/testing';",
      'export const x: [unknown, number, Tool | undefined] = [DeveloperError, lookup, undefined];',
      '',
    ].join('\n'),
    // Tests are no part of the package: what they import never counts.
    'workspaces/cache/src/index.test.ts': "import { onlyInTests } from '@leyyo/core';\n",
    'node_modules/@leyyo/core/package.json': JSON.stringify({
      name: '@leyyo/core',
      version: '2.0.5',
    }),
  });
  return root;
}

const REGISTRY = {
  '2.0.0': coreFiles('2.0.0', ['pair']),
  '2.0.3': coreFiles('2.0.3', ['lookup']),
  '2.0.5': coreFiles('2.0.5', ['lookup']),
};

describe('floors of the ranges (common-1595)', () => {
  test('[cli-t618] a name the lowest version of a range lacks stops the publish before anything is committed', () => {
    const root = makeCache('^2.0.0');
    const shell = new RegistryTarShell(REGISTRY);
    shell.dirty['cache-mono'] = 1;
    const cacheDir = testKit.tempFolder({}).path;
    process.env['XDG_CACHE_HOME'] = cacheDir;
    try {
      for (const run of [
        () => publish(shell, root, { message: 'release' }),
        () => publish(shell, root, { isDryRun: true }),
      ]) {
        assert.throws(
          run,
          testMatch.error({
            code: 'leyyo.cli.publish.floor',
            params: {
              problems: [
                {
                  package: '@leyyo/cache',
                  file: 'workspaces/cache/package.json',
                  dependency: '@leyyo/core',
                  kind: 'peerDependencies',
                  range: '^2.0.0',
                  floor: '2.0.0',
                  entry: '.',
                  missing: ['lookup'],
                  raiseTo: '^2.0.5',
                },
              ],
            },
          }),
        );
      }
      testMatch.same(shell.runs, []);
      // A published version never changes: its export list is read once, then cached.
      testMatch.same(shell.packed, ['@leyyo/core@2.0.0']);
      assert.ok(fs.existsSync(path.join(cacheDir, 'leyyo', 'exports', '@leyyo+core@2.0.0.json')));
    } finally {
      delete process.env['XDG_CACHE_HOME'];
    }
  });

  test('[cli-t619] the export list of a version follows export * and its entries; imports are read from src', () => {
    const dir = testKit.tempFolder({}).path;
    writeAll(dir, {
      ...coreFiles('2.0.0', ['pair']),
      'dist/index.d.ts': [
        "export * from './errors.ts';",
        "export type * as rules from './errors.ts';",
        "export * from '@leyyo/rule-types';",
        'export declare function pair(): void;',
        '',
      ].join('\n'),
    });
    testMatch.same(floorCheck.exportsOfDir(dir), {
      '.': { names: ['DeveloperError', 'pair', 'rules'], open: ['@leyyo/rule-types'] },
      './testing': { names: ['Tool'], open: [] },
    });
    const src = testKit.tempFolder({
      'index.ts': [
        "import core, { a as b, type C } from '@leyyo/core';",
        "import * as whole from '@leyyo/core';",
        "export { d } from '@leyyo/core/testing';",
        "import { e } from 'other';",
        "import { f } from './local.ts';",
        '',
      ].join('\n'),
      'deep/x.ts': "export type { G } from '@leyyo/core';\n",
      'x.spec.ts': "import { h } from '@leyyo/core';\n",
      'assets/y.ts': "import { i } from '@leyyo/core';\n",
    }).path;
    const imports = floorCheck.importsOf(src, (name) => name === '@leyyo/core');
    testMatch.same(Object.fromEntries([...imports].map(([k, v]) => [k, [...v].sort()])), {
      '@leyyo/core': ['C', 'G', 'a', 'default'],
      '@leyyo/core/testing': ['d'],
    });
  });

  test('[cli-t723] the 404 of npm counts as no versions also when the shell wraps it in a CliCommandError', () => {
    const npm = Object.assign(new RangeError('Command failed'), {
      stderr: Buffer.from('npm error code E404\nnpm error 404 Not Found - GET /@leyyo%2frecord'),
    });
    const wrapped = CliCommandError.from(npm, { command: 'npm view @leyyo/record', project: '.' });
    assert.equal(registryView.isNotFound(wrapped), true);
    assert.equal(
      registryView.isNotFound(
        CliCommandError.from(new RangeError('ETIMEDOUT'), { command: 'npm view x', project: '.' }),
      ),
      false,
    );
  });

  test('[cli-t620] a raised floor passes; a package released in the same run is not read', () => {
    const root = makeCache('^2.0.3');
    const shell = new RegistryTarShell(REGISTRY);
    const cacheDir = testKit.tempFolder({}).path;
    const targets = [{ dir: path.join(root, 'workspaces/cache') }];
    testMatch.same(floorCheck.check(shell, root, targets, { url: 'x', cacheDir }), []);
    testMatch.same(shell.packed, ['@leyyo/core@2.0.3']);
    // A sibling the registry does not have yet, installed in its range: it goes out together.
    writeAll(root, {
      'workspaces/cache/package.json': JSON.stringify({
        name: '@leyyo/cache',
        version: '1.0.0',
        dependencies: { '@leyyo/cache-types': '^1.0.0' },
      }),
      'workspaces/cache/src/types.ts': "export type { Entry } from '@leyyo/cache-types';\n",
      'node_modules/@leyyo/cache-types/package.json': JSON.stringify({ version: '1.0.0' }),
    });
    testMatch.same(floorCheck.check(shell, root, targets, { url: 'x', cacheDir }), []);
    // Not installed and not on the registry: no version accepts the range.
    fs.rmSync(path.join(root, 'node_modules/@leyyo/cache-types'), { recursive: true });
    testMatch.like(floorCheck.check(shell, root, targets, { url: 'x', cacheDir }), [
      { dependency: '@leyyo/cache-types', floor: undefined, missing: ['Entry'] },
    ]);
  });

  test('[cli-t621] a dry run never publishes, commits or pushes, also with --dry-run=true (03b-01)', async () => {
    const { pwd } = makeCluster({ 'demo-mono': [{ name: 'demo', version: '2.0.0' }] });
    const root = pwd('demo-mono');
    const shell = new FakeShell();
    shell.dirty['demo-mono'] = 1;
    const lines = logger.$testCapture();
    for (const flag of ['--dry-run', '--dry-run=true']) {
      await cli.one(['publish', flag, '-m', 'release'], root, shell);
      testMatch.like(lines.at(-1), { message: 'would publish' });
    }
    const written = shell.runs.filter((r) => /npm publish|git commit|git push/.test(r));
    testMatch.same(written, []);
    testMatch.same(shell.runs, ['demo-mono: npm run build', 'demo-mono: npm run build']);
    // Whatever runs inside a dry run, the shell refuses what would release.
    const dry = dryShellOf(shell);
    for (const args of [
      ['publish', '.'],
      ['unpublish', 'x'],
    ]) {
      assert.throws(
        () => {
          dry.run('npm', args, root);
        },
        testMatch.error({ code: 'leyyo.cli.publish.dry-run-write' }),
      );
    }
    for (const verb of ['commit', 'push', 'tag']) {
      assert.throws(
        () => dry.capture('git', [verb], root),
        testMatch.error({ code: 'leyyo.cli.publish.dry-run-write' }),
      );
    }
    dry.run('npm', ['publish', '.', '--dry-run'], root);
    assert.ok(shell.runs.includes('demo-mono: npm publish . --dry-run'));
  });
});
