import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import {
  MANIFEST_FILE,
  manifestDigest,
  manifestSummaries,
  SUMMARY_FILE,
  type Manifest,
} from '@leyyo/cli-manifest';
import { runBuild } from '@leyyo/build';

/** A package `@acme/orders` 1.2.3 of the project `shop` with the namespace `acme.orders`. */
function makePackage(json: Readonly<Record<string, unknown>> = {}): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({
      name: '@acme/orders',
      version: '1.2.3',
      keywords: ['x-be-component'],
      files: ['dist'],
      leyyo: { project: 'shop' },
      ...json,
    }),
    'src/leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.orders');\n",
    'src/order.error.ts':
      "import { FQN } from './leyyo/namespace.ts';\n@ErrorDef(FQN, { message: 'x' })\nexport class OrderError extends BaseError {}\n",
  }).path;
}

/** Builds the manifest of `dir`; answers what the build printed. */
function build(dir: string): string {
  let text = '';
  const out = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString();
      done();
    },
  });
  assert.equal(runBuild(['manifest'], dir, out), 0, text);
  return text;
}

const jsonOf = (dir: string, file: string): Record<string, unknown> =>
  JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Record<string, unknown>;

describe('the summary of the manifest', () => {
  test('[cli-t950] the build writes dist/leyyo.summary.json beside the manifest: version, package, namespace and project, each as the manifest has it', () => {
    const dir = makePackage();
    const printed = build(dir);
    assert.ok(printed.includes(`summary written: ${SUMMARY_FILE}`), printed);
    const manifest = jsonOf(dir, MANIFEST_FILE);
    const summary = jsonOf(dir, SUMMARY_FILE);
    testMatch.same(Object.keys(summary), [
      'version',
      'package',
      'namespace',
      'project',
      'manifest',
    ]);
    testMatch.same(summary, {
      version: 1,
      package: { name: '@acme/orders', version: '1.2.3' },
      namespace: { prefix: 'acme.orders' },
      project: 'shop',
      manifest: { digest: manifestDigest.of(manifest as unknown as Manifest) },
    });
    for (const key of ['package', 'namespace', 'project']) {
      testMatch.same(summary[key], manifest[key]);
    }
    // The manifest keeps everything, the entries too; the summary has none of it.
    assert.ok(Array.isArray(manifest['entries']) && manifest['entries'].length > 0);
    testMatch.same(manifestSummaries.read(dir), summary);
    assert.equal(manifestSummaries.problemOf(dir), undefined);
    // What the manifest does not carry is not in the summary either.
    const bare = testKit.tempFolder({
      'package.json': JSON.stringify({ name: 'bare', version: '0.1.0', leyyo: { project: '' } }),
      'src/a.ts': 'export class A {}\n',
    }).path;
    build(bare);
    const bareManifest = jsonOf(bare, MANIFEST_FILE);
    const expected = {
      version: 1,
      package: { name: 'bare', version: '0.1.0' },
      ...(bareManifest['namespace'] === undefined ? {} : { namespace: bareManifest['namespace'] }),
      ...(bareManifest['project'] === undefined ? {} : { project: bareManifest['project'] }),
      manifest: { digest: manifestDigest.of(bareManifest as unknown as Manifest) },
    };
    testMatch.same(jsonOf(bare, SUMMARY_FILE), expected);
  });

  test('[cli-t951] a later build rewrites the summary with the manifest: a new version, another project', () => {
    const dir = makePackage();
    build(dir);
    const pkg = path.join(dir, 'package.json');
    const json = JSON.parse(fs.readFileSync(pkg, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(
      pkg,
      JSON.stringify({ ...json, version: '1.3.0', leyyo: { project: 'store' } }),
    );
    build(dir);
    testMatch.like(jsonOf(dir, SUMMARY_FILE), {
      package: { name: '@acme/orders', version: '1.3.0' },
      project: 'store',
    });
    testMatch.same(jsonOf(dir, SUMMARY_FILE)['package'], jsonOf(dir, MANIFEST_FILE)['package']);
    assert.equal(manifestSummaries.problemOf(dir), undefined);
  });

  test('[cli-t952] a written summary is checked against the written manifest: missing, differing, right; a package that is not built is not judged', () => {
    const dir = makePackage();
    assert.equal(manifestSummaries.problemOf(dir), undefined);
    assert.equal(manifestSummaries.read(dir), undefined);
    build(dir);
    const file = path.join(dir, SUMMARY_FILE);
    const right = fs.readFileSync(file, 'utf8');
    fs.rmSync(file);
    assert.equal(manifestSummaries.problemOf(dir), 'missing');
    // The summary of an older build: another version.
    fs.writeFileSync(file, right.replace('1.2.3', '1.2.2'));
    assert.equal(manifestSummaries.problemOf(dir), 'differs');
    // A key the manifest does not give it, and a file that is no JSON.
    fs.writeFileSync(file, JSON.stringify({ ...(JSON.parse(right) as object), entries: [] }));
    assert.equal(manifestSummaries.problemOf(dir), 'differs');
    fs.writeFileSync(file, '{');
    assert.equal(manifestSummaries.problemOf(dir), 'differs');
    // The indentation does not matter, the values do.
    fs.writeFileSync(file, JSON.stringify(JSON.parse(right)));
    assert.equal(manifestSummaries.problemOf(dir), undefined);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_FILE), 'utf8')) as Manifest;
    assert.equal(manifestSummaries.textOf(manifest), right);
  });

  test('[cli-t955] the package npm packs carries the summary beside the manifest', () => {
    const dir = makePackage();
    build(dir);
    const packed = JSON.parse(
      execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
        cwd: dir,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).toString(),
    ) as { files: { path: string }[] }[];
    const files = (packed[0]?.files ?? []).map((f) => f.path);
    assert.ok(files.includes('dist/leyyo.summary.json'), files.join(', '));
    assert.ok(files.includes('dist/leyyo.manifest.json'), files.join(', '));
  });

  test('[cli-t1197] the digest is of the content: the same after a second build and in any order of keys, another for another content', () => {
    const dir = makePackage();
    const digestOf = (): string => {
      build(dir);
      return (jsonOf(dir, SUMMARY_FILE)['manifest'] as { digest: string }).digest;
    };
    const first = digestOf();
    assert.match(first, /^sha256:[0-9a-f]{64}$/);
    assert.equal(digestOf(), first);
    const manifest = jsonOf(dir, MANIFEST_FILE) as unknown as Manifest;
    const turned = Object.fromEntries(Object.entries(manifest).reverse()) as unknown as Manifest;
    assert.equal(manifestDigest.of(turned), first);
    fs.appendFileSync(
      path.join(dir, 'src/order.error.ts'),
      "@ErrorDef(FQN, { message: 'y' })\nexport class OtherError extends BaseError {}\n",
    );
    assert.notEqual(digestOf(), first);
  });

  test('[cli-t1198] it is the SHA-256 of the canonical JSON of RFC 8785, which a server in another language finds too', () => {
    // Keys by their UTF-16 units, no space, no key without a value.
    const given = { b: [1, 'é"\n'], a: { z: true, B: null, y: undefined } };
    const canonical = '{"a":{"B":null,"z":true},"b":[1,"é\\"\\n"]}';
    assert.equal(
      manifestDigest.of(given as unknown as Manifest),
      `sha256:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`,
    );
  });
});
