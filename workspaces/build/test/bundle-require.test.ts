import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { buildSync } from 'esbuild';
import { testKit } from '@leyyo/test';
import { bundleAssets, runBuild } from '@leyyo/build';

const BANNER =
  "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);";

/**
 * An application whose entry imports a CommonJS package that requires `node:path`, bundled by
 * esbuild into `dist-bundle/main.js` as an ES module, with the banner or without it; `optional`
 * puts the require of the package in a `try`.
 */
function makeBundle(options: { isBanner: boolean; isOptional?: boolean }): string {
  const app = testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/app', dependencies: {} }),
    'node_modules/legacy/package.json': JSON.stringify({ name: 'legacy', main: 'index.js' }),
    'node_modules/legacy/index.js':
      options.isOptional === true
        ? "let pretty; try { pretty = require('pretty-missing'); } catch { pretty = undefined; }\nmodule.exports = { pretty };\n"
        : "const path = require('node:path');\nmodule.exports = { join: path.join };\n",
    'src/main.js': "import legacy from 'legacy';\nconsole.log(typeof legacy);\n",
  }).path;
  buildSync({
    entryPoints: [path.join(app, 'src/main.js')],
    outfile: path.join(app, 'dist-bundle/main.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    external: ['pretty-missing'],
    logLevel: 'silent',
    ...(options.isBanner ? { banner: { js: BANNER } } : {}),
  });
  return app;
}

const sink = (): { out: Writable; text: () => string } => {
  let text = '';
  const out = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString();
      done();
    },
  });
  return { out, text: () => text };
};

describe('a bundle without a require of its own (nvl-1054) or with renamed classes (nvl-1055)', () => {
  test('[cli-t1079] an ES module bundle of a CommonJS package without the createRequire banner fails the assets step, naming the file, the banner and the opt-out; with the banner it passes', () => {
    const bare = makeBundle({ isBanner: false });
    assert.ok(
      fs
        .readFileSync(path.join(bare, 'dist-bundle/main.js'), 'utf8')
        .includes('Dynamic require of "'),
    );
    assert.deepEqual(bundleAssets.findDynamicRequires(path.join(bare, 'dist-bundle')), ['main.js']);
    const failed = sink();
    assert.equal(runBuild(['assets', 'dist-bundle'], bare, failed.out), 1);
    assert.match(
      failed.text(),
      /^assets not copied: main\.js of dist-bundle calls require of CommonJS packages/,
    );
    assert.match(
      failed.text(),
      /fix: give esbuild the banner \{ js: "import \{ createRequire \} from 'node:module'; const require = createRequire\(import\.meta\.url\);" \}/,
    );
    assert.match(failed.text(), /--allow-dynamic-require "<the reason>"/);
    assert.equal(fs.existsSync(path.join(bare, 'dist-bundle/assets')), false);

    const banner = makeBundle({ isBanner: true });
    assert.deepEqual(bundleAssets.findDynamicRequires(path.join(banner, 'dist-bundle')), []);
    const passed = sink();
    assert.equal(runBuild(['assets', 'dist-bundle'], banner, passed.out), 0);
    assert.match(passed.text(), /^assets copied: /);
  }, 60_000);

  test('[cli-t1080] an optional require in a try passes with --allow-dynamic-require and its reason, which the step prints; without a reason the flag is refused', () => {
    const app = makeBundle({ isBanner: false, isOptional: true });
    assert.deepEqual(bundleAssets.findDynamicRequires(path.join(app, 'dist-bundle')), ['main.js']);
    const reason = 'the only require is an optional pretty printer in a try';
    const passed = sink();
    assert.equal(
      runBuild(['assets', 'dist-bundle', '--allow-dynamic-require', reason], app, passed.out),
      0,
    );
    assert.match(
      passed.text(),
      new RegExp(`^assets: main\\.js kept without a require of its own: ${reason}\\n`),
    );
    const refused = sink();
    assert.equal(
      runBuild(['assets', 'dist-bundle', '--allow-dynamic-require', ''], app, refused.out),
      1,
    );
    assert.match(refused.text(), /^assets not copied: --allow-dynamic-require needs its reason/);
  }, 60_000);

  test('[cli-t1081] only the .js and .mjs files at the top of the folder are read; createRequire under another name or a require declared before the shim counts as its own, a createRequire of a package below it does not; a folder that does not exist has none', () => {
    const app = testKit.tempFolder({
      'out/main.mjs': "throw Error('Dynamic require of \"' + x + '\" is not supported');",
      'out/notes.txt': 'Dynamic require of "x"',
      'out/chunks/a.js': 'Dynamic require of "x"',
      'out/ok.js': "const require = createRequire(import.meta.url); 'Dynamic require of \"';",
      'out/aliased.js':
        "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); 'Dynamic require of \"';",
      'out/declared.js': "var require = globalThis.require; 'Dynamic require of \"';",
      'out/late.js':
        "'Dynamic require of \"'; import { createRequire } from 'node:module'; const own = createRequire(import.meta.url);",
    }).path;
    assert.deepEqual(bundleAssets.findDynamicRequires(path.join(app, 'out')), [
      'late.js',
      'main.mjs',
    ]);
    assert.deepEqual(bundleAssets.findDynamicRequires(path.join(app, 'missing')), []);
  });

  /**
   * An application whose class `BikeService` (named in its `types.json`) meets a function of the
   * same name in another module, bundled by esbuild into `dist-bundle/main.js`: esbuild renames the
   * class unless `keepNames` names it again.
   */
  function makeNamedBundle(options: { isKeepNames: boolean; isMinified?: boolean }): string {
    const app = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/app', dependencies: {} }),
      'dist/assets/leyyo/types.json': JSON.stringify({
        handlers: { 'acme.shop.BikeController.list': { output: 'string' } },
        injects: {
          'acme.shop.BikeController': ['acme.shop.BikeService'],
          'acme.shop.BikeService': ['acme.shop.Clock'],
          '#Nightly': [],
        },
        // An interface: no name at runtime, never counted.
        types: { 'acme.shop.BikeRecord': { fields: { id: { type: 'string' } } } },
      }),
      'src/legacy.js': 'export function BikeService() { return 1; }\n',
      'src/main.js': [
        "import { BikeService as Old } from './legacy.js';",
        'var BikeService = class { list() { return [Old()]; } };',
        'var BikeController = class { constructor() { this.bikes = new BikeService(); } };',
        'console.log(new BikeController().bikes.list());',
        '',
      ].join('\n'),
    }).path;
    buildSync({
      entryPoints: [path.join(app, 'src/main.js')],
      outfile: path.join(app, 'dist-bundle/main.js'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
      keepNames: options.isKeepNames,
      minify: options.isMinified === true,
    });
    return app;
  }

  test('[cli-t1082] a bundle that renamed a class of the application fails the assets step, naming the class and keepNames, minified or not; with keepNames, and as tsc wrote it, it passes', () => {
    for (const isMinified of [false, true]) {
      const renamed = makeNamedBundle({ isKeepNames: false, isMinified });
      const out = path.join(renamed, 'dist-bundle');
      assert.ok(
        isMinified || fs.readFileSync(path.join(out, 'main.js'), 'utf8').includes('BikeService2'),
      );
      assert.deepEqual(
        bundleAssets.findRenamedClasses(renamed, out),
        isMinified ? ['BikeController', 'BikeService'] : ['BikeService'],
      );
      const failed = sink();
      assert.equal(runBuild(['assets', 'dist-bundle'], renamed, failed.out), 1);
      assert.match(
        failed.text(),
        /^assets not copied: the bundle in dist-bundle renamed \d classe?s? of the application \(.*BikeService\); Leyyo finds a class by its name/,
      );
      assert.match(failed.text(), /fix: give esbuild keepNames: true \(terser: keep_classnames\)/);
      assert.match(failed.text(), /--allow-renamed-classes "<the reason>"/);

      const kept = makeNamedBundle({ isKeepNames: true, isMinified });
      assert.deepEqual(bundleAssets.findRenamedClasses(kept, path.join(kept, 'dist-bundle')), []);
      assert.equal(runBuild(['assets', 'dist-bundle'], kept, sink().out), 0);
    }
    // The application's own src as tsc would write it: every name as declared.
    const plain = makeNamedBundle({ isKeepNames: false });
    assert.deepEqual(bundleAssets.findRenamedClasses(plain, path.join(plain, 'src')), []);
  }, 60_000);

  test('[cli-t1083] renamed classes pass with --allow-renamed-classes and its reason, which the step prints; without a reason the flag is refused; an application without types.json is not checked', () => {
    const app = makeNamedBundle({ isKeepNames: false });
    const reason = 'the renamed class is never looked up by its name';
    const passed = sink();
    assert.equal(
      runBuild(['assets', 'dist-bundle', '--allow-renamed-classes', reason], app, passed.out),
      0,
    );
    assert.match(passed.text(), new RegExp(`^assets: 1 renamed class kept: ${reason}\\n`));
    const refused = sink();
    assert.equal(
      runBuild(['assets', 'dist-bundle', '--allow-renamed-classes', ' '], app, refused.out),
      1,
    );
    assert.match(refused.text(), /^assets not copied: --allow-renamed-classes needs its reason/);
    fs.rmSync(path.join(app, 'dist/assets/leyyo/types.json'));
    assert.deepEqual(bundleAssets.findRenamedClasses(app, path.join(app, 'dist-bundle')), []);
  }, 60_000);

  test('[cli-t1163] the classes of an installed package, whose records `leyyo extract` merges into the types.json of the application, are not taken for renamed when the bundle does not hold them; those of a linked workspace are', () => {
    const app = makeNamedBundle({ isKeepNames: true });
    const handlers = { 'velo.tools.UnusedApi.get': { output: 'undefined' } };
    const own = path.join(app, 'dist/assets/leyyo/types.json');
    const records = JSON.parse(fs.readFileSync(own, 'utf8')) as { handlers?: object };
    fs.writeFileSync(
      own,
      JSON.stringify({ ...records, handlers: { ...records.handlers, ...handlers } }),
    );
    const out = path.join(app, 'dist-bundle');
    assert.deepEqual(bundleAssets.findRenamedClasses(app, out), ['UnusedApi']);

    const tools = path.join(app, 'node_modules/@velo/tools');
    fs.mkdirSync(path.join(tools, 'dist/assets/leyyo'), { recursive: true });
    fs.writeFileSync(path.join(tools, 'package.json'), JSON.stringify({ name: '@velo/tools' }));
    fs.writeFileSync(
      path.join(tools, 'dist/assets/leyyo/types.json'),
      JSON.stringify({ version: 1, types: {}, handlers }),
    );
    const manifest = path.join(app, 'package.json');
    const json = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { dependencies?: object };
    fs.writeFileSync(
      manifest,
      JSON.stringify({ ...json, dependencies: { ...json.dependencies, '@velo/tools': '1.0.0' } }),
    );
    assert.deepEqual(bundleAssets.findRenamedClasses(app, out), []);

    // Another workspace of the monorepo, linked into node_modules: code of the application.
    const linked = path.join(app, 'workspaces/tools');
    fs.mkdirSync(path.dirname(linked), { recursive: true });
    fs.renameSync(tools, linked);
    fs.symlinkSync(linked, tools);
    assert.deepEqual(bundleAssets.findRenamedClasses(app, out), ['UnusedApi']);
  }, 60_000);
});
