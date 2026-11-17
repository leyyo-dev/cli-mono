import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { generateTypes, TYPES_FILE, typesText } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `com.acme.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'fqn.ts':
      "import { defineFqnScope } from '@leyyo/core';\nexport const FQN = defineFqnScope('com.acme.sales');\n",
    ...files,
  };
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
    ...Object.fromEntries(Object.entries(all).map(([f, c]) => [`src/${f}`, c])),
  }).path;
}

const ORDER = `import { Fqn, Infer } from '@leyyo/core';
import type { Format } from '@leyyo/rule-types';
import { FQN } from './fqn.ts';

type TaxNumber = Format<'com.acme.IsTaxNumber'>;

@Infer()
@Fqn(FQN.of('OrderLine'))
export class OrderLine {
  sku!: string;
  quantity = 1;
}

@Infer()
@Fqn(FQN.of('Order'))
export class Order<T> {
  tax!: TaxNumber;
  note?: string;
  lines!: OrderLine[];
  meta!: T;
  private secret = 'x';
  static count = 0;
}
`;

describe('[14.1] leyyo gen', () => {
  test('[14.1.1] writes a record per @Infer class, under its FQN, with the type of each field', () => {
    const dir = makePackage({ 'order.ts': ORDER });
    const result = generateTypes(dir, [], { isWrite: true });
    testMatch.same(result.problems, []);
    assert.equal(result.isWritten, true);
    const written = JSON.parse(fs.readFileSync(path.join(dir, TYPES_FILE), 'utf8')) as unknown;
    testMatch.same(written, {
      version: 1,
      package: { name: '@acme/sales', version: '1.2.3' },
      packages: {},
      types: {
        'com.acme.sales.Order': {
          params: ['T'],
          fields: {
            tax: { type: 'com.acme.IsTaxNumber' },
            note: { type: 'string | undefined' },
            lines: { type: 'com.acme.sales.OrderLine[]' },
            meta: { type: 'T' },
          },
        },
        'com.acme.sales.OrderLine': {
          fields: { sku: { type: 'string' }, quantity: { type: 'number' } },
        },
      },
    });
  });

  test('[14.1.2] a second run finds the file up to date; a change makes it stale', () => {
    const dir = makePackage({ 'order.ts': ORDER });
    generateTypes(dir, [], { isWrite: true });
    assert.equal(generateTypes(dir, []).isStale, false);
    fs.writeFileSync(
      path.join(dir, 'src', 'order.ts'),
      ORDER.replace('sku!: string;', 'sku!: string;\n  label!: string;'),
    );
    const check = generateTypes(dir, []);
    assert.equal(check.isStale, true);
    assert.equal(check.isWritten, false);
  });

  test('[14.1.3] an @Infer class without an FQN is a problem and is left out', () => {
    const dir = makePackage({
      'a.ts': `import { Infer } from '@leyyo/core';
@Infer()
export class Loose {
  name!: string;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => p.class),
      ['Loose'],
    );
    testMatch.same(result.file.types, {});
  });

  test('[14.1.4] the text is two-space JSON with a final line break', () => {
    const dir = makePackage({});
    const result = generateTypes(dir, []);
    assert.ok(typesText(result.file).endsWith('}\n'));
    assert.ok(typesText(result.file).includes('\n  "version": 1'));
  });
});
