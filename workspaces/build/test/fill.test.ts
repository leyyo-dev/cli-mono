import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { runBuild } from '@leyyo/build';
import { unfilledFields } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `velo.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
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

describe('leyyo-build', () => {
  test('[cli-t262] the manifest is not written while a @Field() is empty', () => {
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

  test('[cli-t944] a package with two classes of one name builds without a word, and llms.md says how each is imported', () => {
    const dir = makePackage({
      'orders/order.ts': "@Dto() @Fqn('velo.a.Order')\nexport class Order {}\n",
      'billing/order.ts': "@Dto() @Fqn('velo.b.Order')\nexport class Order {}\n",
      'index.ts': "export { Order } from './orders/order';\n",
    });
    const file = path.join(dir, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(
      file,
      JSON.stringify({ ...json, keywords: ['x-be-component'], main: 'dist/index.js' }),
    );
    let out = '';
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        out += chunk.toString();
        done();
      },
    });
    assert.equal(runBuild(['manifest'], dir, sink), 0, out);
    assert.equal(out.includes('Order'), false, out);
    const llms = fs.readFileSync(path.join(dir, 'dist/llms.md'), 'utf8');
    assert.match(llms, /`Order` \(velo\.a\.Order\), `import \{ Order \} from '[^']+'`/);
    assert.match(llms, /`Order` \(velo\.b\.Order\), in `src\/billing\/order\.ts`, exported by no/);
  });
});
