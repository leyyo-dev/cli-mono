import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@leyyo/core';
import { cacheTool, cli, nodeShell } from '@leyyo/cli';
import { testTemp } from '../../../vitest.temp.ts';

afterEach(() => {
  logger.$testReset();
  vi.unstubAllEnvs();
});

const TWO_DAYS_AGO = Date.now() / 1000 - 2 * 24 * 60 * 60;

/** Makes `folder` with a file of `bytes` bytes; `isOld` dates it two days back. */
function folderOf(folder: string, bytes: number, isOld: boolean): string {
  fs.mkdirSync(path.join(folder, 'inner'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'inner', 'data'), Buffer.alloc(bytes));
  if (isOld) {
    fs.utimesSync(folder, TWO_DAYS_AGO, TWO_DAYS_AGO);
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
  it('[13.1.1] each test file runs in a temp folder of its own, named after this repository', () => {
    expect(testTemp.prefix).toBe('leyyo-test-cli-mono-');
    expect(path.basename(os.tmpdir()).startsWith(testTemp.prefix)).toBe(true);
  });

  it('[13.1.2] a run sweeps the folders of this repository left a day ago; the rest stay', () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'outer-'));
    const old = folderOf(path.join(outer, `${testTemp.prefix}old`), 1, true);
    const fresh = folderOf(path.join(outer, `${testTemp.prefix}new`), 1, false);
    const other = folderOf(path.join(outer, 'leyyo-test-other-mono-old'), 1, true);
    const file = path.join(outer, `${testTemp.prefix}file`);
    fs.writeFileSync(file, '');
    fs.utimesSync(file, TWO_DAYS_AGO, TWO_DAYS_AGO);
    expect(testTemp.sweep(outer)).toEqual([old]);
    expect([old, fresh, other, file].map((p) => fs.existsSync(p))).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect(testTemp.sweep(path.join(outer, 'missing'))).toEqual([]);
    expect(path.basename(testTemp.create(outer)).startsWith(testTemp.prefix)).toBe(true);
  });
});

describe('[13.2] compile cache of the processes the CLI starts', () => {
  it('[13.2.1] NODE_COMPILE_CACHE is one folder of the cache home; a value the developer set stays', () => {
    expect(cacheTool.compileCacheDir({ XDG_CACHE_HOME: '/c' })).toBe(
      path.join('/c', 'leyyo', 'node-compile-cache'),
    );
    expect(cacheTool.compileCacheDir({ XDG_CACHE_HOME: '' })).toBe(
      path.join(os.homedir(), '.cache', 'leyyo', 'node-compile-cache'),
    );
    expect(cacheTool.envOf({ XDG_CACHE_HOME: '/c', PATH: '/bin' })).toEqual({
      XDG_CACHE_HOME: '/c',
      PATH: '/bin',
      NODE_COMPILE_CACHE: path.join('/c', 'leyyo', 'node-compile-cache'),
    });
    expect(cacheTool.envOf({ NODE_COMPILE_CACHE: '/mine' })).toEqual({
      NODE_COMPILE_CACHE: '/mine',
    });
    expect(cacheTool.envOf({ NODE_COMPILE_CACHE: '', XDG_CACHE_HOME: '/c' })).toMatchObject({
      NODE_COMPILE_CACHE: path.join('/c', 'leyyo', 'node-compile-cache'),
    });
  });

  it('[13.2.2] capture and run hand it to the command, also with an env of their own', () => {
    const { home } = machine();
    vi.stubEnv('XDG_CACHE_HOME', home);
    vi.stubEnv('NODE_COMPILE_CACHE', '');
    const expected = path.join(home, 'leyyo', 'node-compile-cache');
    const print = ['-p', 'process.env.NODE_COMPILE_CACHE'];
    expect(nodeShell.capture(process.execPath, print, os.tmpdir())).toBe(expected);
    const out = path.join(home, 'out.txt');
    const write = [
      '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(out)}, process.env.NODE_COMPILE_CACHE + ' ' + process.env.ONLY)`,
    ];
    nodeShell.run(process.execPath, write, os.tmpdir(), { XDG_CACHE_HOME: home, ONLY: 'yes' });
    expect(fs.readFileSync(out, 'utf8')).toBe(`${expected} yes`);
    const mine = path.join(home, 'mine');
    vi.stubEnv('NODE_COMPILE_CACHE', mine);
    expect(nodeShell.capture(process.execPath, print, os.tmpdir())).toBe(mine);
  });
});

describe('[13.3] leyyo caches', () => {
  it('[13.3.1] finds the compile caches and the leyyo-* temp folders; only old ones of other versions or leyyo are stale', () => {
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
    expect(entries.map(view).sort()).toEqual(
      [
        `compile-cache ${rel(current)} 10 false`,
        `compile-cache ${rel(otherOld)} 20 true`,
        `compile-cache ${rel(otherNew)} 5 false`,
        `temp ${rel(leftOld)} 30 true`,
        `temp ${rel(leftNew)} 1 false`,
      ].sort(),
    );
    expect(
      cacheTool
        .clear(entries)
        .map((e) => e.path)
        .sort(),
    ).toEqual([otherOld, leftOld].sort());
    expect([current, otherOld, otherNew, leftOld, leftNew].map((p) => fs.existsSync(p))).toEqual([
      true,
      false,
      true,
      false,
      true,
    ]);
    expect(
      cacheTool.scan({
        tmp: path.join(tmp, 'missing'),
        env: { XDG_CACHE_HOME: path.join(home, 'none') },
      }),
    ).toEqual([]);
  });

  it('[13.3.2] shows the sizes and removes nothing; --apply removes only the stale folders', async () => {
    const { home } = machine();
    vi.stubEnv('XDG_CACHE_HOME', home);
    vi.stubEnv('NODE_COMPILE_CACHE', '');
    // The temp folder of the machine is this test file's own (vitest.setup.ts).
    const tmp = os.tmpdir();
    const stale = folderOf(path.join(tmp, 'leyyo-cli-stale'), 2048, true);
    const fresh = folderOf(path.join(tmp, 'leyyo-cli-fresh'), 1, false);
    const lines = logger.$testCapture();
    await cli.one(['caches'], tmp);
    expect(fs.existsSync(stale)).toBe(true);
    expect(lines.find((l) => l.message === 'leyyo temp folders')?.fields).toMatchObject({
      stale: 1,
      staleSize: '2.0 KB',
    });
    expect(lines.find((l) => l.message === 'next')).toBeDefined();
    await cli.one(['caches', '--apply'], tmp);
    expect([stale, fresh].map((p) => fs.existsSync(p))).toEqual([false, true]);
    expect(lines.find((l) => l.message === 'removed')?.fields).toMatchObject({
      count: 1,
      size: '2.0 KB',
    });
  });

  it('[13.3.3] sizes for people', () => {
    expect(
      [0, 512, 1024, 3.4 * 1024 * 1024, 1.6 * 1024 ** 3, 2 * 1024 ** 5].map((b) =>
        cacheTool.formatSize(b),
      ),
    ).toEqual(['0 B', '512 B', '1.0 KB', '3.4 MB', '1.6 GB', '2048.0 TB']);
  });
});
