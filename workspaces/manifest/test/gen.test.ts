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

/** A `@leyyo/rule-types` in the package's `node_modules`, as its declaration files look. */
function addRuleTypes(dir: string): void {
  const root = path.join(dir, 'node_modules', '@leyyo', 'rule-types');
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      name: '@leyyo/rule-types',
      exports: { '.': { types: './dist/index.d.ts' } },
    }),
    'dist/index.d.ts': [
      "export type * as leyyo from './tags.ts';",
      "export type * from './formats.ts';",
      "export type { Secret, ServerSet } from './markers.ts';",
      '',
    ].join('\n'),
    'dist/symbols.d.ts': 'export declare const ruleTag: unique symbol;\n',
    'dist/tags.d.ts': [
      "import type { ruleTag } from './symbols.ts';",
      "export interface Trim { readonly [ruleTag]?: { readonly fqn: 'leyyo.rule.Trim' } }",
      "export interface MaxLength<O extends number> { readonly [ruleTag]?: { readonly fqn: 'leyyo.rule.MaxLength'; readonly options: O } }",
      "export interface Multiply<O extends number> { readonly [ruleTag]?: { readonly fqn: 'leyyo.rule.Multiply'; readonly options: O } }",
      '',
    ].join('\n'),
    'dist/formats.d.ts': [
      'type Format<F extends string, O = undefined> = string & { f?: F; o?: O };',
      "export type Iban<O = undefined> = Format<'leyyo.rule.IsIban', O>;",
      '',
    ].join('\n'),
    'dist/markers.d.ts': [
      'export type ServerSet<T> = T & { s?: true };',
      'export type Secret<T> = T & { x?: true };',
      '',
    ].join('\n'),
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}

describe('[14.2] what a type says beside it', () => {
  test('[14.2.1] tags, format options, marks, utility types and wrappers', () => {
    const dir = makePackage({
      'order.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Iban, Secret, ServerSet, leyyo } from '@leyyo/rule-types';
import { FQN } from './fqn.ts';

@Infer()
@Fqn(FQN.of('Line'))
export class Line {
  sku!: string;
}

@Infer()
@Fqn(FQN.of('Order'))
export class Order {
  id!: ServerSet<string>;
  name!: string & leyyo.Trim & leyyo.MaxLength<200>;
  iban!: Iban<{ countries: ['TR'] }>;
  token?: Secret<string>;
  patch!: Partial<Line>;
  picked!: Pick<Line, 'sku'>;
  later!: Promise<string>;
}
`,
    });
    addRuleTypes(dir);
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['com.acme.sales.Order']?.fields, {
      id: { type: 'string', serverSet: true },
      name: {
        type: 'string',
        rules: [{ fqn: 'leyyo.rule.Trim' }, { fqn: 'leyyo.rule.MaxLength', options: 200 }],
      },
      iban: { type: 'leyyo.rule.IsIban', options: { countries: ['TR'] } },
      token: { type: 'string | undefined', secret: true },
      patch: { type: 'Partial<com.acme.sales.Line>' },
      picked: { type: "Pick<com.acme.sales.Line, 'sku'>" },
      later: { type: 'string' },
    });
  });

  test('[14.2.2] a pipe that is not idempotent and a tag inside another type give notes', () => {
    const dir = makePackage({
      'price.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { leyyo } from '@leyyo/rule-types';
import { FQN } from './fqn.ts';

@Infer()
@Fqn(FQN.of('Price'))
export class Price {
  cents!: number & leyyo.Multiply<100>;
  names!: (string & leyyo.Trim)[];
}
`,
    });
    addRuleTypes(dir);
    const result = generateTypes(dir, []);
    testMatch.same(
      result.warnings.map((w) => w.member),
      ['cents'],
    );
    testMatch.same(
      result.problems.map((p) => p.member),
      ['names'],
    );
    testMatch.same(result.file.types['com.acme.sales.Price']?.fields['cents'], {
      type: 'number',
      rules: [{ fqn: 'leyyo.rule.Multiply', options: 100 }],
    });
  });
});
