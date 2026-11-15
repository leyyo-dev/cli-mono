import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { cacheTool, cli, nodeShell } from '@leyyo/cli';
import { testKit } from '@leyyo/test';

/** The temp folders of this repository's tests (`vitestKit.useTempRoot` in `vitest.setup.ts`). */
const testTemp = testKit.tempRoot('cli-mono');

afterEach(() => {
  logger.$testReset();
  vi.unstubAllEnvs();
});

const TWO_DAYS_AGO = Date.now() / 1000 - 2 * 24 * 60 * 60;

/** Makes `folder` with a file of `bytes` bytes; `isOld` dates it and all in it two days back. */
function folderOf(folder: string, bytes: number, isOld: boolean): string {
  fs.mkdirSync(path.join(folder, 'inner'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'inner', 'data'), Buffer.alloc(bytes));
  if (isOld) {
    for (const item of [path.join(folder, 'inner', 'data'), path.join(folder, 'inner'), folder]) {
      fs.utimesSync(item, TWO_DAYS_AGO, TWO_DAYS_AGO);
    }
  }
  return folder;
}

/** A fake machine in the test's own temp folder: its temp folder and its cache home. */
function machine(): { tmp: string; home: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-'));
  const tmp = path.join(root, 'tmp');
  const home = path.join(root, 'cache-home');
  fs.mkdirSync(tmp);
  fs.mkdirSync(home);
  return { tmp, home };
}

describe('[13.1] test temp folders', () => {
  test('[13.1.1] each test file runs in a temp folder of its own, named after this repository', () => {
    assert.equal(testTemp.prefix, 'leyyo-test-cli-mono-');
    assert.equal(path.basename(os.tmpdir()).startsWith(testTemp.prefix), true);
  });

  test('[13.1.2] a run sweeps the folders of this repository left a day ago; the rest stay', () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'outer-'));
    const old = folderOf(path.join(outer, `${testTemp.prefix}old`), 1, true);
    const fresh = folderOf(path.join(outer, `${testTemp.prefix}new`), 1, false);
    const other = folderOf(path.join(outer, 'leyyo-test-other-mono-old'), 1, true);
    const file = path.join(outer, `${testTemp.prefix}file`);
    fs.writeFileSync(file, '');
    fs.utimesSync(file, TWO_DAYS_AGO, TWO_DAYS_AGO);
    testMatch.same(testTemp.sweep(outer), [old]);
    testMatch.same(
      [old, fresh, other, file].map((p) => fs.existsSync(p)),
      [false, true, true, true],
    );
    testMatch.same(testTemp.sweep(path.join(outer, 'missing')), []);
    assert.equal(path.basename(testTemp.create(outer)).startsWith(testTemp.prefix), true);
  });
});

describe('[13.2] compile cache of the processes the CLI starts', () => {
  test('[13.2.1] NODE_COMPILE_CACHE is one folder of the cache home; a value the developer set stays', () => {
    assert.equal(
      cacheTool.compileCacheDir({ XDG_CACHE_HOME: '/c' }),
      path.join('/c', 'leyyo', 'node-compile-cache'),
    );
    assert.equal(
      cacheTool.compileCacheDir({ XDG_CACHE_HOME: '' }),
      path.join(os.homedir(), '.cache', 'leyyo', 'node-compile-cache'),
    );
    testMatch.same(cacheTool.envOf({ XDG_CACHE_HOME: '/c', PATH: '/bin' }), {
      XDG_CACHE_HOME: '/c',
      PATH: '/bin',
      NODE_COMPILE_CACHE: path.join('/c', 'leyyo', 'node-compile-cache'),
    });
    testMatch.same(cacheTool.envOf({ NODE_COMPILE_CACHE: '/mine' }), {
      NODE_COMPILE_CACHE: '/mine',
    });
    testMatch.like(cacheTool.envOf({ NODE_COMPILE_CACHE: '', XDG_CACHE_HOME: '/c' }), {
      NODE_COMPILE_CACHE: path.join('/c', 'leyyo', 'node-compile-cache'),
    });
  });

  test('[13.2.2] capture and run hand it to the command, also with an env of their own', () => {
    const { home } = machine();
    vi.stubEnv('XDG_CACHE_HOME', home);
    vi.stubEnv('NODE_COMPILE_CACHE', '');
    const expected = path.join(home, 'leyyo', 'node-compile-cache');
    const print = ['-p', 'process.env.NODE_COMPILE_CACHE'];
    assert.equal(nodeShell.capture(process.execPath, print, os.tmpdir()), expected);
    const out = path.join(home, 'out.txt');
    const write = [
      '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(out)}, process.env.NODE_COMPILE_CACHE + ' ' + process.env.ONLY)`,
    ];
    nodeShell.run(process.execPath, write, os.tmpdir(), { XDG_CACHE_HOME: home, ONLY: 'yes' });
    assert.equal(fs.readFileSync(out, 'utf8'), `${expected} yes`);
    const mine = path.join(home, 'mine');
    vi.stubEnv('NODE_COMPILE_CACHE', mine);
    assert.equal(nodeShell.capture(process.execPath, print, os.tmpdir()), mine);
  });
});

describe('[13.3] leyyo caches', () => {
  test('[13.3.1] finds the compile caches and the leyyo-* temp folders; only old ones of other versions or leyyo are stale', () => {
    const { tmp, home } = machine();
    const own = path.join(home, 'leyyo', 'node-compile-cache');
    const current = folderOf(path.join(own, 'v26.1.0-arm64-aa-501'), 10, true);
    const otherOld = folderOf(
      path.join(tmp, 'node-compile-cache', 'v24.1.0-arm64-bb-501'),
      20,
      true,
    );
    const otherNew = folderOf(
      path.join(tmp, 'node-compile-cache', 'v24.1.0-arm64-cc-501'),
      5,
      false,
    );
    const leftOld = folderOf(path.join(tmp, 'leyyo-doctor-abc'), 30, true);
    const leftNew = folderOf(path.join(tmp, 'leyyo-test-x-mono-def'), 1, false);
    folderOf(path.join(tmp, 'other-tool'), 1, true);
    fs.writeFileSync(path.join(tmp, 'leyyo-file'), 'x');
    const entries = cacheTool.scan({
      tmp,
      env: { XDG_CACHE_HOME: home },
      nodeVersion: 'v26.1.0',
    });
    const view = (e: (typeof entries)[number]): string =>
      `${e.kind} ${path.relative(path.dirname(tmp), e.path)} ${String(e.bytes)} ${String(e.isStale)}`;
    const rel = (p: string): string => path.relative(path.dirname(tmp), p);
    testMatch.same(
      entries.map(view).sort(),
      [
        `compile-cache ${rel(current)} 10 false`,
        `compile-cache ${rel(otherOld)} 20 true`,
        `compile-cache ${rel(otherNew)} 5 false`,
        `temp ${rel(leftOld)} 30 true`,
        `temp ${rel(leftNew)} 1 false`,
      ].sort(),
    );
    testMatch.same(
      cacheTool
        .clear(entries)
        .map((e) => e.path)
        .sort(),
      [otherOld, leftOld].sort(),
    );
    testMatch.same(
      [current, otherOld, otherNew, leftOld, leftNew].map((p) => fs.existsSync(p)),
      [true, false, true, false, true],
    );
    testMatch.same(
      cacheTool.scan({
        tmp: path.join(tmp, 'missing'),
        env: { XDG_CACHE_HOME: path.join(home, 'none') },
      }),
      [],
    );
  });

  test('[13.3.2] shows the sizes and removes nothing; --apply removes only the stale folders', async () => {
    const { home } = machine();
    vi.stubEnv('XDG_CACHE_HOME', home);
    vi.stubEnv('NODE_COMPILE_CACHE', '');
    // The temp folder of the machine is this test file's own (vitest.setup.ts).
    const tmp = os.tmpdir();
    const stale = folderOf(path.join(tmp, 'leyyo-cli-stale'), 2048, true);
    const fresh = folderOf(path.join(tmp, 'leyyo-cli-fresh'), 1, false);
    const lines = logger.$testCapture();
    await cli.one(['caches'], tmp);
    assert.equal(fs.existsSync(stale), true);
    testMatch.like(lines.find((l) => l.message === 'leyyo temp folders')?.fields, {
      stale: 1,
      staleSize: '2.0 KB',
    });
    assert.notEqual(
      lines.find((l) => l.message === 'next'),
      undefined,
    );
    await cli.one(['caches', '--apply'], tmp);
    testMatch.same(
      [stale, fresh].map((p) => fs.existsSync(p)),
      [false, true],
    );
    testMatch.like(lines.find((l) => l.message === 'removed')?.fields, {
      count: 1,
      size: '2.0 KB',
    });
  });

  test('[13.3.3] sizes for people', () => {
    testMatch.same(
      [0, 512, 1024, 3.4 * 1024 * 1024, 1.6 * 1024 ** 3, 2 * 1024 ** 5].map((b) =>
        cacheTool.formatSize(b),
      ),
      ['0 B', '512 B', '1.0 KB', '3.4 MB', '1.6 GB', '2048.0 TB'],
    );
  });
  test('[13.3.4] a shared NODE_COMPILE_CACHE loses only the folders Node named; a temp folder written into stays', () => {
    const { tmp, home } = machine();
    // The developer points the compile cache at a folder other tools use too.
    const shared = path.join(home, 'shared');
    const nodeOld = folderOf(path.join(shared, 'v24.1.0-x64-0f1e2d3c-1000'), 4, true);
    const otherTools = ['pip', 'yarn', 'v24-notes', 'v24.1.0-x64-zz-1000'].map((name) =>
      folderOf(path.join(shared, name), 1, true),
    );
    // Its folder is two days old, but a running process wrote into it a moment ago.
    const busy = folderOf(path.join(tmp, 'leyyo-busy'), 1, true);
    fs.writeFileSync(path.join(busy, 'inner', 'now'), 'x');
    const entries = cacheTool.scan({
      tmp,
      env: { XDG_CACHE_HOME: home, NODE_COMPILE_CACHE: shared },
      nodeVersion: 'v26.1.0',
    });
    testMatch.same(
      entries.map((e) => [e.path, e.isStale]),
      [
        [nodeOld, true],
        [busy, false],
      ],
    );
    cacheTool.clear(entries);
    testMatch.same(
      [nodeOld, busy, ...otherTools].map((p) => fs.existsSync(p)),
      [false, true, true, true, true, true],
    );
  });
});
