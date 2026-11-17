import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { bundleAssets, runBuild, writeManifest } from '@leyyo/build';
import type { Manifest } from '@leyyo/cli-manifest';

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
};

const ERROR = (name: string, fqn: string): string =>
  `@ErrorDef({ message: 'x', fqn: '${fqn}' })\nexport class ${name} extends BaseError {}\n`;

/**
 * A monorepo with `app` (depends on `@acme/lib`, a link, and `@acme/remote`, installed with a
 * manifest) and the `lib` workspace.
 */
function makeRepo(): { readonly root: string; readonly app: string } {
  const root = testKit.tempFolder({}).path;
  const app = path.join(root, 'workspaces/app');
  const lib = path.join(root, 'workspaces/lib');
  write(path.join(app, 'package.json'), {
    name: '@acme/app',
    dependencies: { '@acme/lib': '*', '@acme/remote': '^1.0.0', plain: '^1.0.0' },
  });
  write(
    path.join(app, 'src/errors.ts'),
    ERROR('LockedError', 'acme.lib.LockedError') + ERROR('OwnError', 'acme.app.OwnError'),
  );
  write(path.join(lib, 'package.json'), { name: '@acme/lib' });
  write(path.join(lib, 'src/errors.ts'), ERROR('LockedError', 'acme.lib.LockedError'));
  fs.mkdirSync(path.join(root, 'node_modules/@acme'), { recursive: true });
  fs.symlinkSync(lib, path.join(root, 'node_modules/@acme/lib'));
  const remote: Manifest = {
    version: 1,
    package: { name: '@acme/remote', version: '1.0.0' },
    fqnPrefix: 'acme.remote',
    entries: [
      {
        kind: 'error',
        name: 'GoneError',
        fqn: 'acme.remote.GoneError',
        file: 'src/a.ts',
        line: 1,
        isExported: true,
      },
    ],
    classes: {},
  };
  write(path.join(root, 'node_modules/@acme/remote/package.json'), { name: '@acme/remote' });
  write(path.join(root, 'node_modules/@acme/remote/dist/leyyo.manifest.json'), remote);
  write(path.join(root, 'node_modules/plain/package.json'), { name: 'plain' });
  return { root, app };
}

describe('[3.2] leyyo-build', () => {
  test('[3.2.1] writes dist/leyyo.manifest.json', () => {
    const { app } = makeRepo();
    const file = writeManifest(app);
    assert.equal(path.relative(app, file), path.join('dist', 'leyyo.manifest.json'));
    assert.equal((JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest).package.name, '@acme/app');
    let text = '';
    const out = new Writable({
      write(chunk: Buffer, _encoding, done) {
        text += chunk.toString();
        done();
      },
    });
    assert.equal(runBuild(['manifest'], app, out), 0);
    assert.equal(text, `manifest written: ${path.join('dist', 'leyyo.manifest.json')}\n`);
    assert.equal(runBuild([], app, out), 0);
    assert.equal(runBuild(['other'], app, out), 1);
  });
});

describe('[3.3] assets next to a bundle', () => {
  test('[3.3.1] every package gets a folder of its own; the application fills assets itself', () => {
    const app = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/app', dependencies: { '@acme/a': '^1.0.0' } }),
      'dist/assets/i18n/en.json': '{"app":true}',
      'dist/assets/leyyo/types.json': '{"merged":true}',
      'node_modules/@acme/a/package.json': JSON.stringify({
        name: '@acme/a',
        dependencies: { '@acme/b': '^1.0.0', plain: '^1.0.0' },
      }),
      'node_modules/@acme/a/dist/assets/i18n/en.json': '{"a":true}',
      'node_modules/@acme/b/package.json': JSON.stringify({ name: '@acme/b' }),
      'node_modules/@acme/b/dist/assets/settings/default.json': '{"b":true}',
      'node_modules/plain/package.json': JSON.stringify({ name: 'plain' }),
    }).path;
    const out = path.join(app, 'bundle');
    const result = bundleAssets.copy(app, out);
    assert.deepEqual(result, { packages: ['@acme/a', '@acme/b'], isAppCopied: true });
    const read = (file: string): unknown =>
      JSON.parse(fs.readFileSync(path.join(out, 'assets', file), 'utf8'));
    assert.deepEqual(read('@acme/a/i18n/en.json'), { a: true });
    assert.deepEqual(read('@acme/b/settings/default.json'), { b: true });
    assert.deepEqual(read('i18n/en.json'), { app: true });
    assert.deepEqual(read('leyyo/types.json'), { merged: true });
  });
});
