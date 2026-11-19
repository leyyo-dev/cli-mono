import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { runBuild } from '@leyyo/build';
import { unfilledFields } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `com.acme.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('com.acme.sales');\n",
    ...files,
  };
  const sources = Object.entries(all).map(([file, content]): [string, string] => [
    `src/${file}`,
    content,
  ]);
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales' }),
    ...Object.fromEntries(sources),
  }).path;
}

describe('[9.3] leyyo-build', () => {
  test('[9.3.1] the manifest is not written while a @Field() is empty', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
export class A {
  @Field() name!: string;
}
`,
    });
    testMatch.same(
      unfilledFields(dir).map((p) => p.member),
      ['name'],
    );
    let out = '';
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        out += chunk.toString();
        done();
      },
    });
    assert.equal(runBuild(['manifest'], dir, sink), 1);
    assert.ok(out.includes('src/a.ts:3 @Field() of A.name has no type; run leyyo fill'));
    assert.equal(fs.existsSync(path.join(dir, 'dist')), false);
  });
});
