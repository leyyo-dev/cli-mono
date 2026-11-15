import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import {
  crossProblems,
  dependencyManifests,
  readManifest,
  type Manifest,
} from '@leyyo/cli-manifest';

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

describe('[3.1] dependencies', () => {
  test('[3.1.1] a link is read from its sources, an installed package from its manifest', () => {
    const { app } = makeRepo();
    const deps = dependencyManifests(app);
    testMatch.same(
      deps.map((d) => d.package.name),
      ['@acme/lib', '@acme/remote'],
    );
    testMatch.same(
      deps[0]?.entries.map((e) => e.fqn),
      ['acme.lib.LockedError'],
    );
  });

  test('[3.1.2] an FQN defined twice, here or by a dependency, is a problem', () => {
    const { app } = makeRepo();
    const manifest = readManifest(app);
    testMatch.same(crossProblems(manifest, dependencyManifests(app)), [
      {
        rule: 'leyyo.core.fqn.duplicated',
        file: 'src/errors.ts',
        message: 'LockedError has the FQN acme.lib.LockedError, which @acme/lib defines too',
      },
    ]);
    const twice: Manifest = {
      ...manifest,
      entries: [
        ...manifest.entries,
        { ...manifest.entries[1], name: 'Other' } as Manifest['entries'][number],
      ],
    };
    testMatch.same(
      crossProblems(twice, []).map((p) => p.message),
      ['Other and OwnError have the same FQN acme.app.OwnError'],
    );
  });
});
