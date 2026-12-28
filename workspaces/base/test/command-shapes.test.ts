import fs from 'node:fs';
import path from 'node:path';
import { strict as assert } from 'node:assert';
import { afterEach, describe, test, vi } from 'vitest';
import { logger } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli, doctor, newProject } from '@leyyo/cli';
import { registryView } from '../src/local/registry-view.ts';
import { FakeShell } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
  vi.restoreAllMocks();
});

/** Runs a command and answers what it printed to stdout. */
async function printed(args: readonly string[], pwd: string): Promise<string> {
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    await cli.one(args, pwd, new FakeShell());
    return spy.mock.calls.map((c) => String(c[0])).join('');
  } finally {
    spy.mockRestore();
  }
}

/** Every file of a folder with its content. */
function contentsOf(dir: string): Record<string, string> {
  return Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => fs.statSync(path.join(dir, f)).isFile())
      .map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]),
  );
}

const INTERNAL = ['id', 'banner', 'guard', 'clean-check', 'hub', 'assets', 'minify'];

describe('the help of the command line', () => {
  test('[cli-t1116] the screen has a line per command below its group; the internal ones stand only in help --internal', async () => {
    const pwd = testKit.tempFolder({}).path;
    const screen = await printed(['help'], pwd);
    assert.equal(await printed(['--help'], pwd), screen);
    assert.equal(await printed(['-h'], pwd), screen);
    const headings = screen.split('\n').filter((l) => /^[A-Z]/.test(l));
    testMatch.same(headings, [
      'Create',
      'Develop',
      'Inspect',
      'Packages',
      'Commit and publish',
      'Tools',
    ]);
    const names = (JSON.parse(await printed(['help', '--json'], pwd)) as { name: string }[]).map(
      (c) => c.name,
    );
    testMatch.same(
      INTERNAL.filter((n) => names.includes(n)),
      [],
    );
    const internal = JSON.parse(await printed(['help', '--internal', '--json'], pwd)) as {
      name: string;
    }[];
    testMatch.same(internal.map((c) => c.name).sort(), [...INTERNAL].sort());
    for (const line of screen.split('\n')) {
      assert.ok(line.length <= 130, line);
    }
  });

  test('[cli-t1117] the short names are g, x, e, v, b and d; a page is the same by either name, and gen is gone', async () => {
    const pwd = testKit.tempFolder({}).path;
    const all = JSON.parse(await printed(['help', '--json'], pwd)) as {
      name: string;
      short?: string;
    }[];
    testMatch.same(
      Object.fromEntries(all.flatMap((c) => (c.short === undefined ? [] : [[c.short, c.name]]))),
      { g: 'generate', x: 'extract', e: 'explain', v: 'version', b: 'build', d: 'dev' },
    );
    const page = await printed(['help', 'build'], pwd);
    assert.ok(page.includes('--minify'));
    assert.equal(await printed(['b', '--help'], pwd), page);
    assert.equal(await printed(['build', '--help'], pwd), page);
    for (const old of ['gen', 'routes', 'config', 'clear-dist', 'clear-nm']) {
      await assert.rejects(
        cli.one([old], pwd, new FakeShell()),
        testMatch.error({ code: 'leyyo.cli.unknown-command' }),
        old,
      );
    }
  });
});

describe('the shape of a command', () => {
  test('[cli-t1118] --dry-run of bump, add, clean and editor changes no file', async () => {
    const root = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/shop',
        version: '1.0.0',
        type: 'module',
        keywords: ['x-be-component', 'typescript'],
        exports: { '.': './dist/index.js' },
      }),
      'src/index.ts': 'export const size = 1;\n',
      'dist/index.js': '',
    }).path;
    const before = contentsOf(root);
    const shell = new FakeShell();
    shell.published['@leyyo/cache'] = '3.0.1';
    for (const args of [
      ['bump', 'minor', '-w', '@acme/shop'],
      ['add', '@leyyo/cache'],
      ['clean'],
      ['editor'],
    ]) {
      await cli.one([...args, '--dry-run'], root, shell);
      testMatch.same(contentsOf(root), before, args.join(' '));
    }
  });

  test('[cli-t1119] doctor asks a banner only of a package of leyyo', () => {
    const shell = { capture: (): string => '', run: (): void => undefined };
    const make = (scope: string): string =>
      newProject(testKit.tempFolder({}).path, 'sales', {
        shell,
        isMono: true,
        scope,
        isBanner: false,
        isGitInit: false,
        core: '^4.1.44',
      }).dir;
    const asked = (root: string): number =>
      doctor(root).problems.filter((p) => p.rule === 'g:ban.1.1').length;
    assert.equal(asked(make('@acme')), 0);
    assert.ok(asked(make('@leyyo')) > 0);
  });

  test('[cli-t1120] a registry that does not answer is no "not published"', () => {
    const answers = (
      text: string | RangeError,
    ): { shell: FakeShell; root: string; url: string } => {
      const shell = new FakeShell();
      shell.capture = (): string => {
        if (typeof text === 'string') {
          return text;
        }
        throw text;
      };
      return { shell, root: '/', url: 'http://r' };
    };
    const silent = answers(new RangeError('ETIMEDOUT'));
    const unknown = answers(new RangeError('npm error code E404'));
    assert.throws(() => registryView.has(silent, '@acme/a@1.0.0'), /ETIMEDOUT/);
    assert.throws(() => registryView.versions(silent, '@acme/a'), /ETIMEDOUT/);
    assert.equal(registryView.latest(silent, '@acme/a'), undefined);
    assert.equal(registryView.has(unknown, '@acme/a@1.0.0'), false);
    testMatch.same(registryView.versions(unknown, '@acme/a'), []);
    testMatch.same(registryView.versions(answers('["1.10.0","1.9.0"]'), '@acme/a'), [
      '1.9.0',
      '1.10.0',
    ]);
    testMatch.same(registryView.versions(answers('"1.0.0"'), '@acme/a'), ['1.0.0']);
  });
});
