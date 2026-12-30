import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { packageSbom, runBuild, SBOM_FILE, type SbomDocument } from '@leyyo/build';

/** A writable that keeps what is written. */
function sink(): { readonly out: Writable; readonly text: () => string } {
  let text = '';
  const out = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString();
      done();
    },
  });
  return { out, text: () => text };
}

const read = (file: string): SbomDocument =>
  JSON.parse(fs.readFileSync(file, 'utf8')) as SbomDocument;

describe('sbom', () => {
  test('[cli-t557] the production dependencies of a package as CycloneDX, from the lockfile or the installed tree', () => {
    const integrity = `sha512-${Buffer.from('abc').toString('base64')}`;
    // A monorepo: the lock at its root, the package a workspace that links another one.
    const root = fs.realpathSync(
      testKit.tempFolder({
        'package-lock.json': JSON.stringify({
          lockfileVersion: 3,
          packages: {
            '': { name: 'acme-mono', workspaces: ['workspaces/*'] },
            'workspaces/a': {
              name: '@acme/a',
              version: '1.2.0',
              dependencies: { left: '^1.0.0', '@acme/b': '*' },
            },
            'workspaces/b': { name: '@acme/b', version: '0.3.0', dependencies: { left: '^2.0.0' } },
            'node_modules/@acme/a': { resolved: 'workspaces/a', link: true },
            'node_modules/@acme/b': { resolved: 'workspaces/b', link: true },
            'node_modules/left': {
              version: '1.0.4',
              resolved: 'https://registry.npmjs.org/left/-/left-1.0.4.tgz',
              integrity,
              license: 'MIT',
              dependencies: { pad: '^3.0.0' },
              peerDependencies: { gone: '^1.0.0' },
              peerDependenciesMeta: { gone: { optional: true } },
            },
            'node_modules/pad': { version: '3.1.0', license: '(MIT OR Apache-2.0)' },
            'workspaces/b/node_modules/left': { version: '2.0.0', license: 'UNLICENSED' },
            'node_modules/dev-only': { version: '9.0.0', dev: true },
          },
        }),
        'workspaces/a/package.json': JSON.stringify({
          name: '@acme/a',
          version: '1.2.0',
          dependencies: { left: '^1.0.0', '@acme/b': '*' },
          peerDependencies: { '@acme/core': '^1.0.0' },
          devDependencies: { 'dev-only': '^9.0.0' },
        }),
        'workspaces/b/package.json': JSON.stringify({ name: '@acme/b', version: '0.3.0' }),
      }).path,
    );
    const a = path.join(root, 'workspaces/a');
    const { out, text } = sink();
    assert.equal(runBuild(['sbom', 'workspaces/a'], root, out), 0);
    assert.equal(
      text(),
      'sbom written: workspaces/a/dist/leyyo.sbom.json (4 components, from package-lock.json)\n',
    );
    const sbom = read(path.join(a, SBOM_FILE));
    testMatch.like(sbom, {
      bomFormat: 'CycloneDX',
      specVersion: '1.6',
      version: 1,
      metadata: {
        tools: { components: [{ type: 'application', group: '@leyyo', name: 'build' }] },
        component: { 'bom-ref': 'pkg:npm/%40acme/a@1.2.0', group: '@acme', name: 'a' },
      },
    });
    testMatch.same(
      sbom.components.map((c) => c['bom-ref']),
      ['pkg:npm/%40acme/b@0.3.0', 'pkg:npm/left@1.0.4', 'pkg:npm/left@2.0.0', 'pkg:npm/pad@3.1.0'],
    );
    testMatch.same(sbom.components[1], {
      type: 'library',
      'bom-ref': 'pkg:npm/left@1.0.4',
      name: 'left',
      version: '1.0.4',
      purl: 'pkg:npm/left@1.0.4',
      licenses: [{ license: { id: 'MIT' } }],
      hashes: [{ alg: 'SHA-512', content: Buffer.from('abc').toString('hex') }],
      externalReferences: [
        { type: 'distribution', url: 'https://registry.npmjs.org/left/-/left-1.0.4.tgz' },
      ],
    });
    testMatch.same(sbom.components[2]?.licenses, [{ license: { name: 'UNLICENSED' } }]);
    testMatch.same(sbom.components[3]?.licenses, [{ expression: '(MIT OR Apache-2.0)' }]);
    testMatch.same(sbom.dependencies, [
      {
        ref: 'pkg:npm/%40acme/a@1.2.0',
        dependsOn: ['pkg:npm/%40acme/b@0.3.0', 'pkg:npm/left@1.0.4'],
      },
      { ref: 'pkg:npm/%40acme/b@0.3.0', dependsOn: ['pkg:npm/left@2.0.0'] },
      { ref: 'pkg:npm/left@1.0.4', dependsOn: ['pkg:npm/pad@3.1.0'] },
      { ref: 'pkg:npm/left@2.0.0', dependsOn: [] },
      { ref: 'pkg:npm/pad@3.1.0', dependsOn: [] },
    ]);
    // The same run writes the same file: no date in it.
    const first = fs.readFileSync(path.join(a, SBOM_FILE), 'utf8');
    assert.equal(packageSbom.write(a).isWritten, true);
    assert.equal(fs.readFileSync(path.join(a, SBOM_FILE), 'utf8'), first);

    // Without a lockfile: the installed tree, resolved upwards as Node.js does.
    const single = fs.realpathSync(
      testKit.tempFolder({
        'package.json': JSON.stringify({
          name: 'solo',
          version: '0.1.0',
          dependencies: { up: '^1.0.0' },
          optionalDependencies: { never: '^1.0.0' },
        }),
        'node_modules/up/package.json': JSON.stringify({
          name: 'up',
          version: '1.1.0',
          license: { type: 'ISC' },
          dependencies: { deep: '^1.0.0' },
        }),
        'node_modules/deep/package.json': JSON.stringify({ name: 'deep', version: '1.0.0' }),
      }).path,
    );
    const solo = packageSbom.write(single);
    testMatch.like(solo, { isWritten: true, components: 2, source: 'node_modules' });
    testMatch.same(
      read(path.join(single, SBOM_FILE)).components.map((c) => [c.purl, c.licenses ?? []]),
      [
        ['pkg:npm/deep@1.0.0', []],
        ['pkg:npm/up@1.1.0', [{ license: { id: 'ISC' } }]],
      ],
    );

    // A dependency that is not installed: nothing written.
    fs.rmSync(path.join(single, 'node_modules/deep'), { recursive: true });
    fs.rmSync(path.join(single, 'dist'), { recursive: true });
    const failed = sink();
    assert.equal(runBuild(['sbom'], single, failed.out), 1);
    assert.equal(
      failed.text(),
      'sbom not written: deep, a dependency of up, is not in node_modules (run npm install)\n',
    );
    assert.equal(fs.existsSync(path.join(single, SBOM_FILE)), false);
    testMatch.same(packageSbom.write(path.join(single, 'nothing')), {
      isWritten: false,
      reason: `no package.json with a name and a version in ${path.join(single, 'nothing')}`,
    });
  });

  test('[cli-t1204] an alias is the package it stands for, and the user of a private registry is not told', () => {
    const root = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/a',
        version: '1.0.0',
        dependencies: { 'ms-old': 'npm:ms@2.0.0', ms: '2.1.3' },
      }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: '@acme/a', version: '1.0.0' },
          'node_modules/ms': {
            version: '2.1.3',
            resolved: 'https://bot:pw-of-the-url@npm.example.com/ms/-/ms-2.1.3.tgz',
          },
          'node_modules/ms-old': { name: 'ms', version: '2.0.0' },
        },
      }),
    }).path;
    const { document } = packageSbom.of(root);
    testMatch.same(document?.dependencies[0]?.dependsOn, ['pkg:npm/ms@2.0.0', 'pkg:npm/ms@2.1.3']);
    testMatch.same(
      document?.components.flatMap((c) => c.externalReferences ?? []).map((r) => r.url),
      ['https://npm.example.com/ms/-/ms-2.1.3.tgz'],
    );
    // Reading it writes nothing.
    assert.equal(fs.existsSync(path.join(root, SBOM_FILE)), false);
  });
});
