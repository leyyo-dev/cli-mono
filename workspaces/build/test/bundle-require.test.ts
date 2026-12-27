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

describe('a bundle without a require of its own (nvl-1054)', () => {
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
});
