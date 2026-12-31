import fs from 'node:fs';
import path from 'node:path';
import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { packageExtract, readManifest } from '@leyyo/cli-manifest';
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
        cli.one(['list', 'dto', '-w', 'nope'], pwd, new FakeShell()),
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
    for (const args of [['list', 'dto'], ['bump'], ['info'], ['extract', '--check']]) {
      await assert.rejects(
        cli.one(args, root, new FakeShell()),
        testMatch.error({ code: 'leyyo.cli.project.broken-json' }),
        args.join(' '),
      );
    }
  });
});

/** A monorepo of a library leyyo builds and two Angular workspaces. */
function withAngular(): string {
  const angular = (type: string): Record<string, unknown> => ({ keywords: [type, 'angular'] });
  // An interface: extract asks for the FQN prefix of the package, which an Angular one has not.
  const source = 'export interface Row {\n  id: string;\n}\n';
  const root = testKit.tempFolder({
    'package.json': pkg('@acme/shop-mono', { workspaces: ['packages/*'] }),
    'packages/base/package.json': pkg('@acme/shop'),
    'packages/base/src/order.ts': 'export const order = 1;\n',
    'packages/base/src/assets/i18n/en.json': '{ "acme.shop.Order": { "title": "Order" } }\n',
    'packages/ui/package.json': pkg('@acme/shop-ui', angular('x-ng-app')),
    'packages/ui/src/row.ts': source,
    'packages/ng/package.json': pkg('@acme/shop-ng', angular('x-ng-component')),
    'packages/ng/src/row.ts': source,
  }).path;
  const base = path.join(root, 'packages/base');
  fs.mkdirSync(path.join(base, 'dist'));
  fs.writeFileSync(path.join(base, 'dist/leyyo.manifest.json'), JSON.stringify(readManifest(base)));
  fs.cpSync(path.join(base, 'src/assets'), path.join(base, 'dist/assets'), { recursive: true });
  return root;
}

describe('a monorepo with Angular workspaces', () => {
  test('[cli-t1217] extract at the root writes nothing into them, and --check passes afterwards', async () => {
    const root = withAngular();
    await cli.one(['extract'], root, new FakeShell());
    assert.ok(fs.existsSync(path.join(root, 'packages/base/src/assets/leyyo/types.json')));
    for (const name of ['ui', 'ng']) {
      testMatch.same(fs.readdirSync(path.join(root, 'packages', name, 'src')), ['row.ts']);
    }
    await cli.one(['extract', '--check'], root, new FakeShell());
  });

  test('[cli-t1218] sync at the root takes the packages leyyo builds', async () => {
    const root = withAngular();
    await cli.one(['sync', 'i18n', '--out', 'texts'], root, new FakeShell());
    assert.ok(fs.readdirSync(path.join(root, 'texts')).length > 0);
  });

  test('[cli-t1219] asked for by name one is an error that says why, and a types.json left in it is no generated file', async () => {
    const root = withAngular();
    const ui = path.join(root, 'packages/ui');
    for (const args of [
      ['extract'],
      ['extract', '--check'],
      ['build'],
      ['sync', 'i18n', '--check'],
    ]) {
      await assert.rejects(
        cli.one([...args, '-w', 'ui'], root, new FakeShell()),
        testMatch.error({ code: 'leyyo.cli.project.angular' }),
        args.join(' '),
      );
    }
    // The other commands still read its sources.
    testMatch.same(selectedPackages.dirs(root, 'ui'), [ui]);
    fs.mkdirSync(path.join(ui, 'src/assets/leyyo'), { recursive: true });
    fs.writeFileSync(path.join(ui, 'src/assets/leyyo/types.json'), '{}');
    assert.equal(packageExtract.isKept(ui), false);
    await cli.one(['extract', '--check'], root, new FakeShell());
  });
});
