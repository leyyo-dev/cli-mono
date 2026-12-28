import fs from 'node:fs';
import path from 'node:path';
import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli, updateDependencies, versionFiles } from '@leyyo/cli';
import { selectedPackages } from '../src/local/selected-packages.ts';
import { FakeShell } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
});

const pkg = (name: string, more: Record<string, unknown> = {}): string =>
  `${JSON.stringify({ name, version: '1.0.0', type: 'module', keywords: ['x-be-component', 'typescript'], ...more }, null, 4)}\n`;

/** The same monorepo, its workspaces listed or given as a glob. */
function monorepo(workspaces: readonly string[]): string {
  return testKit.tempFolder({
    'package.json': pkg('@acme/shop-mono', { workspaces }),
    'packages/base/package.json': pkg('@acme/shop'),
    'packages/base/src/order.ts': 'export const order = 1;\n',
    'packages/base/dist/order.js': '',
    'packages/types/package.json': pkg('@acme/shop-types'),
    'packages/types/src/index.ts': 'export {};\n',
    'packages/types/dist/index.js': '',
  }).path;
}

/** Every command that covers the project finds its packages here (cli-1087). */
describe('one answer for the same project', () => {
  for (const [form, workspaces] of [
    ['a list', ['packages/base', 'packages/types']],
    ['a glob', ['packages/*']],
  ] as const) {
    test(`[cli-t${form === 'a list' ? '1098' : '1099'}] the workspaces as ${form}: sources, versions and clean cover the same packages`, async () => {
      const root = monorepo(workspaces);
      const folders = ['packages/base', 'packages/types'];
      const relative = (dirs: readonly string[]): string[] =>
        dirs.map((d) => path.relative(root, d)).sort();
      testMatch.same(relative(selectedPackages.dirs(root, undefined)), folders);
      testMatch.same(
        versionFiles(root)
          .map((f) => path.dirname(f))
          .sort(),
        folders,
      );
      await cli.one(['clean', '--dry-run'], root, new FakeShell());
      assert.ok(fs.existsSync(path.join(root, 'packages/base/dist')));
      await cli.one(['clean'], root, new FakeShell());
      testMatch.same(
        folders.filter((f) => fs.existsSync(path.join(root, f, 'dist'))),
        [],
      );
    });
  }

  test('[cli-t1100] -w takes the path, the folder and the package name, at the root and inside another workspace', async () => {
    const root = monorepo(['packages/*']);
    const types = path.join(root, 'packages/types');
    for (const pwd of [root, path.join(root, 'packages/base')]) {
      for (const name of ['packages/types', './packages/types/', 'types', '@acme/shop-types']) {
        testMatch.same(selectedPackages.dirs(pwd, name), [types]);
      }
      await assert.rejects(
        cli.one(['list', 'dtos', '-w', 'nope'], pwd, new FakeShell()),
        testMatch.error({ code: 'leyyo.cli.generate.unknown-workspace' }),
      );
    }
    for (const name of ['packages/types', 'types', '@acme/shop-types']) {
      await cli.one(['bump', 'minor', '-w', name], root, new FakeShell());
    }
    const json = JSON.parse(fs.readFileSync(path.join(types, 'package.json'), 'utf8')) as {
      version: string;
    };
    assert.notEqual(json.version, '1.0.0');
  });

  test('[cli-t1101] a project without sources is an error, never an empty answer', () => {
    const root = testKit.tempFolder({
      'package.json': pkg('@acme/empty-mono', { workspaces: ['packages/*'] }),
    }).path;
    assert.equal(
      testTool.codeOf(() => selectedPackages.dirs(root, undefined)),
      'leyyo.cli.project.no-sources',
    );
  });

  test('[cli-t1102] a raised range keeps an exact pin exact and the file its indentation', () => {
    const dir = testKit.tempFolder({
      'package.json': pkg('@acme/shop', {
        dependencies: { '@leyyo/core': '2.0.0', '@leyyo/cache': '^2.0.0' },
      }),
    }).path;
    const shell = new FakeShell();
    shell.published['@leyyo/core'] = '3.0.1';
    shell.published['@leyyo/cache'] = '3.0.1';
    updateDependencies(shell, dir, { isInstall: false });
    const text = fs.readFileSync(path.join(dir, 'package.json'), 'utf8');
    testMatch.same((JSON.parse(text) as { dependencies: unknown }).dependencies, {
      '@leyyo/core': '3.0.1',
      '@leyyo/cache': '^3.0.1',
    });
    assert.ok(text.includes('\n    "name"'));
  });

  test('[cli-t1103] a broken package.json is the same error, with its place, in every command', async () => {
    const root = monorepo(['packages/*']);
    fs.writeFileSync(path.join(root, 'packages/base/package.json'), '{ "name": "@acme/shop",, }');
    for (const args of [['list', 'dtos'], ['bump'], ['info'], ['extract', '--check']]) {
      await assert.rejects(
        cli.one(args, root, new FakeShell()),
        testMatch.error({ code: 'leyyo.cli.project.broken-json' }),
        args.join(' '),
      );
    }
  });
});
