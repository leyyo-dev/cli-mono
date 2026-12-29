import fs from 'node:fs';
import path from 'node:path';
import { strict as assert } from 'node:assert';
import { afterEach, describe, test, vi } from 'vitest';
import { logger } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli, doctor } from '@leyyo/cli';
import { buildScript } from '../src/local/build-script.ts';
import { FakeShell } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
  vi.unstubAllEnvs();
});

const TYPESCRIPT = fs.realpathSync(
  path.join(import.meta.dirname, '../../../node_modules/typescript'),
);
const TSCONFIG = {
  compilerOptions: {
    rootDir: 'src',
    outDir: 'dist',
    module: 'nodenext',
    declaration: true,
    types: [],
  },
  include: ['src'],
};

/** A package without a dependency but TypeScript, which its build finds in its own folder. */
function makePackage(files: Readonly<Record<string, string>>, json: object = {}): string {
  const dir = testKit.tempFolder({
    'package.json': JSON.stringify({
      name: '@acme/shop',
      version: '1.0.0',
      type: 'module',
      keywords: ['x-be-component', 'typescript'],
      exports: { '.': './dist/index.js' },
      leyyo: { fqn: 'acme.shop' },
      scripts: { build: 'leyyo build' },
      ...json,
    }),
    'tsconfig.build.json': JSON.stringify(TSCONFIG),
    ...files,
  }).path;
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  fs.symlinkSync(TYPESCRIPT, path.join(dir, 'node_modules/typescript'));
  return dir;
}

const run = (args: readonly string[], dir: string): Promise<void> =>
  cli.one(args, dir, new FakeShell());
const has = (dir: string, file: string): boolean => fs.existsSync(path.join(dir, file));
const ORDER = 'export interface Order {\n  id: string;\n}\n';

describe('leyyo build', () => {
  test('[cli-t1109] compiles into an empty dist, copies the assets, writes the manifest and source maps; --minify keeps the class names', async () => {
    vi.stubEnv('CI', undefined);
    const dir = makePackage({
      'src/index.ts':
        'export class OrderPrinter {\n  print(orderNumber: number): string {\n    return `order ${orderNumber}`;\n  }\n}\n',
      'src/assets/mail/hello.txt': 'hello',
      'dist/old.js': '',
    });
    await run(['build'], dir);
    testMatch.same(
      ['index.js', 'index.d.ts', 'index.js.map', 'assets/mail/hello.txt', 'old.js'].map((f) =>
        has(dir, `dist/${f}`),
      ),
      [true, true, true, true, false],
    );
    assert.ok(has(dir, 'dist/leyyo.manifest.json'));
    // A library that keeps no generated file gets none from its build.
    assert.equal(has(dir, 'src/assets/leyyo/types.json'), false);
    const js = path.join(dir, 'dist/index.js');
    const before = fs.readFileSync(js, 'utf8');
    await run(['b', '--minify'], dir);
    const after = fs.readFileSync(js, 'utf8');
    assert.ok(after.length < before.length);
    assert.ok(after.includes('class OrderPrinter'));
    assert.ok(has(dir, 'dist/index.js.map'));
  });

  test('[cli-t1110] what refuses a build leaves the last dist; a type error names the file', async () => {
    vi.stubEnv('CI', undefined);
    const dir = makePackage({
      'src/index.ts': `${ORDER}export interface Bad {\n  at: Missing.Thing;\n}\n`,
      'src/assets/leyyo/types.json': '{}',
      'dist/index.js': 'last',
    });
    await assert.rejects(run(['build'], dir), testMatch.error({ code: 'leyyo.build.refused' }));
    assert.equal(fs.readFileSync(path.join(dir, 'dist/index.js'), 'utf8'), 'last');
    const wrong = makePackage({
      'src/index.ts': "export const size: number = 'x';\n",
      'dist/index.js': 'last',
    });
    await assert.rejects(run(['build'], wrong), {
      message: /does not compile[^]*src\/index\.ts\(1,14\)/,
    });
    assert.equal(fs.readFileSync(path.join(wrong, 'dist/index.js'), 'utf8'), 'last');
    assert.equal(has(wrong, 'node_modules/.cache'), false);
    const bare = testKit.tempFolder({ 'package.json': '{ "name": "a" }', 'src/a.ts': '' }).path;
    await assert.rejects(run(['build'], bare), testMatch.error({ code: 'leyyo.build.no-config' }));
  });

  test('[cli-t1174] while a build runs the last dist waits below node_modules, which no check reads; a build that was killed gives it back to the next one that fails', async () => {
    const aside = 'node_modules/.cache/leyyo/last-dist/index.js';
    const wrong = makePackage({
      'src/index.ts': "export const size: number = 'x';\n",
      'dist/index.js': 'half',
      [aside]: 'last',
    });
    const names = new Set<string>();
    const look = setInterval(() => {
      for (const name of fs.readdirSync(wrong)) {
        names.add(name);
      }
    }, 5);
    try {
      await assert.rejects(run(['build'], wrong), { message: /does not compile/ });
    } finally {
      clearInterval(look);
    }
    assert.equal(fs.readFileSync(path.join(wrong, 'dist/index.js'), 'utf8'), 'last');
    assert.equal(has(wrong, 'node_modules/.cache'), false);
    testMatch.same(
      [...names].filter((n) => !['dist', 'node_modules', 'package.json', 'src'].includes(n)),
      ['tsconfig.build.json'],
    );
  });

  test('[cli-t1111] in CI a build changes no committed file and fails on an old one', async () => {
    const dir = makePackage({
      'src/index.ts': ORDER,
      'src/assets/leyyo/types.json': '{}',
    });
    const file = path.join(dir, 'src/assets/leyyo/types.json');
    vi.stubEnv('CI', 'true');
    await assert.rejects(run(['build'], dir), testMatch.error({ code: 'leyyo.build.stale' }));
    assert.equal(fs.readFileSync(file, 'utf8'), '{}');
    vi.stubEnv('CI', undefined);
    await assert.rejects(
      run(['build', '--check'], dir),
      testMatch.error({ code: 'leyyo.build.stale' }),
    );
    await run(['build'], dir);
    const written = fs.readFileSync(file, 'utf8');
    assert.ok(written.includes('acme.shop.Order'));
    vi.stubEnv('CI', 'true');
    await run(['build'], dir);
    assert.equal(fs.readFileSync(file, 'utf8'), written);
  });

  test('[cli-t1112] doctor --fix writes leyyo build for the chain of single steps and keeps the steps of the package', () => {
    const chain =
      "rimraf dist && tsc -p tsconfig.build.json && node -e \"const fs=require('node:fs');fs.existsSync('src/assets')&&fs.cpSync('src/assets','dist/assets',{recursive:true})\" && leyyo-build manifest";
    assert.equal(buildScript.convert(chain), 'leyyo build');
    assert.equal(
      buildScript.convert(`leyyo gen && ${chain} && leyyo-build schema`),
      'leyyo build && leyyo-build schema',
    );
    for (const other of [
      'tsc --noEmit',
      'vite build',
      'leyyo build --minify',
      // Its own compile step: dropped or run after the manifest, it would build something else.
      chain.replace('tsc -p tsconfig.build.json', 'npm run x:build'),
      chain.replace('build.json', 'build.json --customConditions null'),
    ]) {
      assert.equal(buildScript.convert(other), other);
    }
    const dir = makePackage({ 'src/index.ts': ORDER }, { scripts: { build: chain } });
    const ofBuild = (isFix: boolean): number =>
      doctor(dir, { isFix }).problems.filter((p) => p.message.includes('leyyo build')).length;
    assert.ok(ofBuild(false) > 0);
    doctor(dir, { isFix: true });
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(json.scripts['build'], 'leyyo build');
  });
});

/** Each sample with whether its generated files fit the sources (cli-1087, step 7). */
const SAMPLES: Readonly<Record<string, () => Promise<string> | string>> = {
  'a library without generated files': () => makePackage({ 'src/index.ts': ORDER }),
  'a library whose types.json is current': async () => {
    const dir = makePackage({ 'src/index.ts': ORDER });
    await run(['extract'], dir);
    return dir;
  },
  'a library whose types.json is old': async () => {
    const dir = makePackage({ 'src/index.ts': ORDER });
    await run(['extract'], dir);
    fs.appendFileSync(
      path.join(dir, 'src/index.ts'),
      'export interface Line {\n  sku: string;\n}\n',
    );
    return dir;
  },
  'an application without a type keyword and without types.json': () =>
    makePackage({ 'src/main.ts': ORDER }, { keywords: [], exports: undefined, private: true }),
  'an application with a type keyword, without types.json': () =>
    makePackage(
      { 'src/main.ts': ORDER },
      { keywords: ['x-bare-app'], exports: undefined, private: true },
    ),
  'a type that cannot be written': () =>
    makePackage({
      'src/index.ts': 'export interface Bad {\n  at: Missing.Thing;\n}\n',
      'src/assets/leyyo/types.json': '{}',
    }),
};

describe('extract --check, doctor and build --check agree', () => {
  test('[cli-t1113] each sample passes in all three or in none', async () => {
    vi.stubEnv('CI', undefined);
    const passes = async (command: Promise<void>): Promise<boolean> =>
      command.then(
        () => true,
        (e: unknown) => {
          // The compiler is not asked here: only what the extraction says.
          const code = (e as { params: Record<string, unknown> }).params['$code'];
          return code === 'leyyo.build.compile';
        },
      );
    const answers: Record<string, unknown> = {};
    for (const [name, make] of Object.entries(SAMPLES)) {
      const dir = await make();
      answers[name] = [
        await passes(run(['extract', '--check'], dir)),
        !doctor(dir).problems.some((p) => p.rule === 'leyyo.cli.extract'),
        await passes(run(['build', '--check'], dir)),
      ];
    }
    const all = [true, true, true];
    const none = [false, false, false];
    testMatch.same(answers, {
      'a library without generated files': all,
      'a library whose types.json is current': all,
      'a library whose types.json is old': none,
      'an application without a type keyword and without types.json': none,
      'an application with a type keyword, without types.json': none,
      'a type that cannot be written': none,
    });
  });
});
