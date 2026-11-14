import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { runBuild, writeManifest } from '@leyyo/build';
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-deps-'));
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
  it('[3.2.1] writes dist/leyyo.manifest.json', () => {
    const { app } = makeRepo();
    const file = writeManifest(app);
    expect(path.relative(app, file)).toBe(path.join('dist', 'leyyo.manifest.json'));
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest).package.name).toBe('@acme/app');
    let text = '';
    const out = new Writable({
      write(chunk: Buffer, _encoding, done) {
        text += chunk.toString();
        done();
      },
    });
    expect(runBuild(['manifest'], app, out)).toBe(0);
    expect(text).toBe(`manifest written: ${path.join('dist', 'leyyo.manifest.json')}\n`);
    expect(runBuild([], app, out)).toBe(0);
    expect(runBuild(['other'], app, out)).toBe(1);
  });
});
