import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import {
  crossProblems,
  dependencyFile,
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
    ERROR('LockedError', 'velo.lib.LockedError') + ERROR('OwnError', 'velo.app.OwnError'),
  );
  write(path.join(lib, 'package.json'), { name: '@acme/lib' });
  write(path.join(lib, 'src/errors.ts'), ERROR('LockedError', 'velo.lib.LockedError'));
  fs.mkdirSync(path.join(root, 'node_modules/@acme'), { recursive: true });
  fs.symlinkSync(lib, path.join(root, 'node_modules/@acme/lib'));
  const remote: Manifest = {
    version: 1,
    package: { name: '@acme/remote', version: '1.0.0' },
    fqnPrefix: 'velo.remote',
    entries: [
      {
        kind: 'error',
        name: 'GoneError',
        fqn: 'velo.remote.GoneError',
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

describe('dependencies', () => {
  test('[cli-t284] a link is read from its sources, an installed package from its manifest', () => {
    const { app } = makeRepo();
    const deps = dependencyManifests(app);
    testMatch.same(
      deps.map((d) => d.package.name),
      ['@acme/lib', '@acme/remote'],
    );
    testMatch.same(
      deps[0]?.entries.map((e) => e.fqn),
      ['velo.lib.LockedError'],
    );
  });

  test('[cli-t285] an FQN defined twice, here or by a dependency, is a problem', () => {
    const { app } = makeRepo();
    const manifest = readManifest(app);
    testMatch.same(crossProblems(manifest, dependencyManifests(app)), [
      {
        rule: 'leyyo.core.fqn.duplicated',
        file: 'src/errors.ts',
        message: 'LockedError has the FQN velo.lib.LockedError, which @acme/lib defines too',
      },
    ]);
    const [, own] = manifest.entries;
    assert.ok(own);
    const twice: Manifest = {
      ...manifest,
      entries: [...manifest.entries, { ...own, name: 'Other' }],
    };
    testMatch.same(
      crossProblems(twice, []).map((p) => p.message),
      [
        `Other (${own.file}:${String(own.line)}) and OwnError (${own.file}:${String(own.line)}) have the same FQN velo.app.OwnError; the start fails once both are loaded. Give one of them another FQN`,
      ],
    );
  });

  test('[cli-t982] a manifest or a package.json of a dependency that is no JSON is left out and told with its position, the other dependencies are read', () => {
    const { root, app } = makeRepo();
    const modules = path.join(root, 'node_modules');
    const manifestFile = path.join(modules, '@acme/remote/dist/leyyo.manifest.json');
    const read = (): { names: string[]; told: unknown[] } => {
      const unreadable = dependencyFile.collect();
      const names = dependencyManifests(app).map((d) => d.package.name);
      return {
        names,
        told: unreadable.close().map((f) => [f.package, path.basename(f.file), f.line, f.column]),
      };
    };
    testMatch.same(read(), { names: ['@acme/lib', '@acme/remote'], told: [] });
    // A mistake inside, an unexpected token (Node.js names no position), a cut file, a file that
    // is JSON and no manifest.
    for (const [text, position] of [
      ['{\n  "version": 1,\n  "package" { }\n}', [3, 13]],
      ['{\n  "entries": [\n    <<<<<<< HEAD, and more text of a file that is long\n  ]\n}', [3, 5]],
      ['{\n  "entries": [\n', [2, 15]],
      ['{ "package": { "name": "@acme/remote" } }', [undefined, undefined]],
      ['[]', [undefined, undefined]],
    ] as const) {
      write(manifestFile, text);
      testMatch.same(read(), {
        names: ['@acme/lib'],
        told: [['@acme/remote', 'leyyo.manifest.json', ...position]],
      });
    }
    fs.rmSync(manifestFile);
    write(path.join(modules, 'plain/package.json'), '{ "name": "plain", }');
    write(path.join(root, 'workspaces/lib/package.json'), '{\n');
    testMatch.same(read(), {
      names: [],
      told: [
        ['plain', 'package.json', 1, 20],
        ['lib', 'package.json', 2, 1],
      ],
    });
    // The package itself is no dependency: its own broken package.json is an error.
    write(path.join(app, 'package.json'), '{');
    assert.throws(
      () => dependencyManifests(app),
      testMatch.error({ code: 'leyyo.cli.project.broken-json' }),
    );
  });
});
