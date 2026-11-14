import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { testKit } from '@leyyo/test';
import { runBuild } from '@leyyo/build';
import { unfilledFields } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `com.acme.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'fqn.ts':
      "import { defineFqnScope } from '@leyyo/core';\nexport const FQN = defineFqnScope('com.acme.sales');\n",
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
  it('[9.3.1] the manifest is not written while a @Field() is empty', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
export class A {
  @Field() name!: string;
}
`,
    });
    expect(unfilledFields(dir).map((p) => p.member)).toEqual(['name']);
    let out = '';
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        out += chunk.toString();
        done();
      },
    });
    expect(runBuild(['manifest'], dir, sink)).toBe(1);
    expect(out).toContain('src/a.ts:3 @Field() of A.name has no type; run leyyo fill');
    expect(fs.existsSync(path.join(dir, 'dist'))).toBe(false);
  });
});
