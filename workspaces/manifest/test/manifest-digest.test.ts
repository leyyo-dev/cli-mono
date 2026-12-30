import fs from 'node:fs';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { type Manifest, manifestDigest } from '@leyyo/cli-manifest';

/** A value, its canonical JSON and its digest; made by another implementation (Python). */
interface Vector {
  readonly name: string;
  readonly kind: 'manifest' | 'sbom';
  readonly value: Readonly<Record<string, unknown>>;
  readonly canonical: string;
  readonly digest: string;
}

const VECTORS = JSON.parse(
  fs.readFileSync(new URL('./fixtures/digest-vectors.json', import.meta.url), 'utf8'),
) as Vector[];

describe('the digest of a manifest', () => {
  test('[cli-t1205] it gives the digests of the shared vectors, which every server has to give too', () => {
    assert.equal(VECTORS.length, 3);
    for (const { name, kind, value, digest } of VECTORS) {
      const own =
        kind === 'sbom'
          ? manifestDigest.ofSbom(value)
          : manifestDigest.of(value as unknown as Manifest);
      assert.equal(own, digest, name);
    }
  });
});
