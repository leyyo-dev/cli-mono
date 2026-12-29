import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { packageAssets, parseInput, typeRecords } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { generateTypes, readManifest, TYPES_FILE, typesText } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `velo.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
    ...files,
  };
  return testKit.tempFolder({
    'package.json': JSON.stringify({
      name: '@acme/sales',
      version: '1.2.3',
      keywords: ['x-be-component'],
    }),
    ...Object.fromEntries(Object.entries(all).map(([f, c]) => [`src/${f}`, c])),
  }).path;
}

const ORDER = `import { Fqn, Infer } from '@leyyo/core';
import type { Format } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';

type TaxNumber = Format<'velo.IsTaxNumber'>;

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

describe('leyyo extract', () => {
  test('[cli-t309] writes a record per @Infer class, under its FQN, with the type of each field', () => {
    const dir = makePackage({ 'order.ts': ORDER });
    const result = generateTypes(dir, [], { isWrite: true });
    testMatch.same(result.problems, []);
    assert.equal(result.isWritten, true);
    const written = JSON.parse(fs.readFileSync(path.join(dir, TYPES_FILE), 'utf8')) as unknown;
    testMatch.same(written, {
      version: 1,
      package: { name: '@acme/sales' },
      packages: {},
      versions: {},
      types: {
        'velo.sales.Order': {
          params: ['T'],
          fields: {
            tax: { type: 'velo.IsTaxNumber' },
            note: { type: 'string | undefined' },
            lines: { type: 'velo.sales.OrderLine[]' },
            meta: { type: 'T' },
          },
        },
        'velo.sales.OrderLine': {
          fields: { sku: { type: 'string' }, quantity: { type: 'number' } },
        },
      },
      handlers: {},
    });
  });

  test(
    '[cli-t310] a second run finds the file up to date; a change makes it stale',
    { timeout: 30_000 },
    () => {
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
    },
  );

  test('[cli-t311] an @Infer class without an FQN is a problem and is left out', () => {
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

  test('[cli-t312] the text is two-space JSON with a final line break', () => {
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
      "export type { InCookie, InHeader, Secret, ServerSet } from './markers.ts';",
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
      "export type Email = Format<'leyyo.core.Email'>;",
      "export type PlainText<O = undefined> = Format<'leyyo.core.PlainText', O>;",
      "export type Integer<O = undefined> = Format<'leyyo.core.Integer', O>;",
      '',
    ].join('\n'),
    'dist/markers.d.ts': [
      'export type ServerSet<T> = T & { s?: true };',
      'export type Secret<T> = T & { x?: true };',
      'export type InHeader<T, N extends string = never> = T & { h?: N };',
      'export type InCookie<T, N extends string = never> = T & { c?: N };',
      '',
    ].join('\n'),
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}

/** Adds tags to the `@leyyo/rule-types` of `addRuleTypes`: `[name, fqn, hasOptions]`. */
function addTags(dir: string, tags: readonly (readonly [string, string, boolean])[]): void {
  const file = path.join(dir, 'node_modules', '@leyyo', 'rule-types', 'dist', 'tags.d.ts');
  fs.appendFileSync(
    file,
    tags
      .map(([name, fqn, hasOptions]) =>
        hasOptions
          ? `export interface ${name}<O> { readonly [ruleTag]?: { readonly fqn: '${fqn}'; readonly options: O } }\n`
          : `export interface ${name} { readonly [ruleTag]?: { readonly fqn: '${fqn}' } }\n`,
      )
      .join(''),
  );
}

/**
 * A country package `@leyyo/rule-tr` in the package's `node_modules`, as its declaration files
 * look: the format aliases and the tags are in its `./types` subpath, under the `tr` namespace.
 */
function addRuleTr(dir: string): void {
  const root = path.join(dir, 'node_modules', '@leyyo', 'rule-tr');
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      name: '@leyyo/rule-tr',
      exports: {
        '.': { types: './dist/index.d.ts', default: './dist/index.js' },
        './types': { types: './dist/types.d.ts', default: './dist/types.js' },
      },
    }),
    'dist/index.d.ts': 'export declare const isTckn: unknown;\n',
    'dist/types.d.ts': [
      "export type * from './formats.ts';",
      "export type * as tr from './tags.ts';",
      '',
    ].join('\n'),
    'dist/formats.d.ts': [
      "import type { Constrained } from '@leyyo/rule-types';",
      "export type Tckn = Constrained<'leyyo.rule.tr.IsTckn'>;",
      "export type Vkn = Constrained<'leyyo.rule.tr.IsVkn'>;",
      '',
    ].join('\n'),
    'dist/tags.d.ts': [
      "import type { ruleTag } from '@leyyo/rule-types';",
      "export interface IsTckn { readonly [ruleTag]?: { readonly fqn: 'leyyo.rule.tr.IsTckn' } }",
      "export interface IsVkn { readonly [ruleTag]?: { readonly fqn: 'leyyo.rule.tr.IsVkn' } }",
      '',
    ].join('\n'),
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}

describe('what a type says beside it', () => {
  test('[cli-t313] tags, format options, marks, utility types and wrappers', () => {
    const dir = makePackage({
      'order.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Iban, Secret, ServerSet, leyyo } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';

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
    testMatch.same(result.file.types['velo.sales.Order']?.fields, {
      id: { type: 'string', serverSet: true },
      name: {
        type: 'string',
        rules: [{ fqn: 'leyyo.rule.Trim' }, { fqn: 'leyyo.rule.MaxLength', options: 200 }],
      },
      iban: { type: 'leyyo.rule.IsIban', options: { countries: ['TR'] } },
      token: { type: 'string | undefined', secret: true },
      patch: { type: 'Partial<velo.sales.Line>' },
      picked: { type: "Pick<velo.sales.Line, 'sku'>" },
      later: { type: 'string' },
    });
  });

  test('[cli-t623] a mark in the union, the intersection or the array of a field stays in its record (04a-01)', () => {
    const dir = makePackage({
      'account.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Secret, ServerSet, leyyo } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';

export interface AccountShape {
  token: Secret<string> | undefined;
  keys: Secret<string>[];
  name: string & leyyo.Trim & Secret<string>;
  ids: readonly (ServerSet<string> | null)[];
  nested: Record<string, Secret<string>>;
}

@Infer()
@Fqn(FQN.of('Account'))
export class Account {
  createdAt!: ServerSet<Date> | null;
  token: Secret<string> | undefined;
}
`,
    });
    addRuleTypes(dir);
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.AccountShape']?.fields, {
      token: { type: 'string | undefined', secret: true },
      keys: { type: 'string[]', secret: true },
      name: { type: 'string', rules: [{ fqn: 'leyyo.rule.Trim' }], secret: true },
      ids: { type: '(string | null)[]', serverSet: true },
      nested: { type: 'Record<string, string>' },
    });
    testMatch.same(result.file.types['velo.sales.Account']?.fields, {
      createdAt: { type: 'date | null', serverSet: true },
      token: { type: 'string | undefined', secret: true },
    });
    // A mark inside another type marks nothing: said, never dropped silently.
    testMatch.same(
      result.warnings.filter((w) => w.message.includes('marks nothing')).map((w) => w.member),
      ['nested'],
    );
  });

  test('[cli-t776] InHeader and InCookie record where an HTTP input reads the field, by name or by the field (server-330)', () => {
    const dir = makePackage({
      'orders.ts': `import type { InCookie, InHeader, ServerSet } from '@leyyo/rule-types';

export interface ListOrders {
  status?: string;
  tenant: InHeader<string, 'Tenant-Id'>;
  locale?: InHeader<string>;
  cart: InCookie<string, 'cart'> | undefined;
  session: ServerSet<InCookie<string>>;
}
`,
    });
    addRuleTypes(dir);
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.ListOrders']?.fields, {
      status: { type: 'string | undefined' },
      tenant: { type: 'string', source: { from: 'header', name: 'Tenant-Id' } },
      locale: { type: 'string | undefined', source: { from: 'header' } },
      cart: { type: 'string | undefined', source: { from: 'cookie', name: 'cart' } },
      session: { type: 'string', serverSet: true, source: { from: 'cookie' } },
    });
  });

  test('[cli-t777] a header or cookie name that is no literal of its form, or two sources on a field, is a problem', () => {
    const dir = makePackage({
      'bad.ts': `import type { InCookie, InHeader } from '@leyyo/rule-types';

export interface Bad {
  spaced: InHeader<string, 'Tenant Id'>;
  cookie: InCookie<string, 'a;b'>;
  both: InHeader<string> & InCookie<string>;
}
`,
    });
    addRuleTypes(dir);
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => p.member),
      ['spaced', 'cookie', 'both'],
    );
  });

  test('[cli-t314] a pipe that is not idempotent and a tag inside another type give notes', () => {
    const dir = makePackage({
      'price.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { leyyo } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';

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
    testMatch.same(result.file.types['velo.sales.Price']?.fields?.['cents'], {
      type: 'number',
      rules: [{ fqn: 'leyyo.rule.Multiply', options: 100 }],
    });
  });
  test('[cli-t315] line, word and white-space tags of a string are its rules (site card string-rules)', () => {
    const dir = makePackage({
      'review.ts': `
// leyyo-sample-start: cli#1
import type { leyyo } from '@leyyo/rule-types';

export interface CreateReview {
  title: string & leyyo.IsTrimmed & leyyo.SingleLine & leyyo.MaxWords<8>;
  body: string &
    leyyo.MinWords<5> &
    leyyo.MaxWords<50> &
    leyyo.MaxLines<5> &
    leyyo.NoEmptyLines &
    leyyo.NoTabs;
}
// leyyo-sample-end
`,
    });
    addRuleTypes(dir);
    addTags(dir, [
      ['IsTrimmed', 'leyyo.rule.IsTrimmed', false],
      ['SingleLine', 'leyyo.rule.SingleLine', false],
      ['MaxWords', 'leyyo.rule.MaxWords', true],
      ['MinWords', 'leyyo.rule.MinWords', true],
      ['MaxLines', 'leyyo.rule.MaxLines', true],
      ['NoEmptyLines', 'leyyo.rule.NoEmptyLines', false],
      ['NoTabs', 'leyyo.rule.NoTabs', false],
    ]);
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.CreateReview']?.fields, {
      title: {
        type: 'string',
        rules: [
          { fqn: 'leyyo.rule.IsTrimmed' },
          { fqn: 'leyyo.rule.SingleLine' },
          { fqn: 'leyyo.rule.MaxWords', options: 8 },
        ],
      },
      body: {
        type: 'string',
        rules: [
          { fqn: 'leyyo.rule.MinWords', options: 5 },
          { fqn: 'leyyo.rule.MaxWords', options: 50 },
          { fqn: 'leyyo.rule.MaxLines', options: 5 },
          { fqn: 'leyyo.rule.NoEmptyLines' },
          { fqn: 'leyyo.rule.NoTabs' },
        ],
      },
    });
  });

  test('[cli-t316] format types with their options are the types of the fields (site card formats)', () => {
    const dir = makePackage({
      'refund.ts': `
// leyyo-sample-start: cli#3
import type { Email, Iban, Integer, PlainText } from '@leyyo/rule-types';

export interface RefundRequest {
  email: Email;
  quantity: Integer<{ min: 1; max: 9 }>;
  reason: PlainText<{ max: 80 }>;
  iban: Iban<{ countries: ['TR'] }>;
}
// leyyo-sample-end
`,
    });
    addRuleTypes(dir);
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.RefundRequest']?.fields, {
      email: { type: 'leyyo.core.Email' },
      quantity: { type: 'leyyo.core.Integer', options: { min: 1, max: 9 } },
      reason: { type: 'leyyo.core.PlainText', options: { max: 80 } },
      iban: { type: 'leyyo.rule.IsIban', options: { countries: ['TR'] } },
    });
  });

  test('[cli-t317] a Pii tag, with or without its mask, is a rule of the field (site card pii)', () => {
    const dir = makePackage({
      'user.ts': `
// leyyo-sample-start: cli#4
import type { Email, leyyo } from '@leyyo/rule-types';

export interface UserDto {
  email: Email & leyyo.Pii;
  phone: string & leyyo.Pii<{ mask: 'partial' }>;
}
// leyyo-sample-end
`,
    });
    addRuleTypes(dir);
    fs.appendFileSync(
      path.join(dir, 'node_modules', '@leyyo', 'rule-types', 'dist', 'tags.d.ts'),
      "export interface Pii<O = undefined> { readonly [ruleTag]?: { readonly fqn: 'leyyo.core.Pii'; readonly options: O } }\n",
    );
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.UserDto']?.fields, {
      email: { type: 'leyyo.core.Email', rules: [{ fqn: 'leyyo.core.Pii' }] },
      phone: {
        type: 'string',
        rules: [{ fqn: 'leyyo.core.Pii', options: { mask: 'partial' } }],
      },
    });
  });

  test('[cli-t863] the format aliases and the tags of a country package are read from its subpath (cli-861)', () => {
    const dir = makePackage({
      'customer.ts': `import type { leyyo } from '@leyyo/rule-types';
import type { Tckn, Vkn as TaxNumber, tr } from '@leyyo/rule-tr/types';

export interface Customer {
  citizenNo: Tckn;
  taxNo?: TaxNumber;
  ownerNo: string & leyyo.Trim & tr.IsTckn;
}
`,
    });
    addRuleTypes(dir);
    addRuleTr(dir);
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Customer']?.fields, {
      citizenNo: { type: 'leyyo.rule.tr.IsTckn' },
      taxNo: { type: 'leyyo.rule.tr.IsVkn | undefined' },
      ownerNo: {
        type: 'string',
        rules: [{ fqn: 'leyyo.rule.Trim' }, { fqn: 'leyyo.rule.tr.IsTckn' }],
      },
    });
  });

  test('[cli-t864] a subpath is read only when the package exports it; without exports, from the file beside it', () => {
    const source = `import type { Tckn } from '@leyyo/rule-tr/types';

export interface Customer {
  citizenNo: Tckn;
}
`;
    const hidden = makePackage({ 'customer.ts': source });
    addRuleTr(hidden);
    const root = path.join(hidden, 'node_modules', '@leyyo', 'rule-tr');
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: '@leyyo/rule-tr', exports: { '.': { types: './dist/index.d.ts' } } }),
    );
    const unread = generateTypes(hidden, []);
    testMatch.same(unread.file.types['velo.sales.Customer']?.fields, {});
    testMatch.same(
      unread.foreign.map((f) => f.message),
      ['Tckn comes from @leyyo/rule-tr/types, which has no leyyo manifest'],
    );

    const plain = makePackage({ 'customer.ts': source });
    addRuleTr(plain);
    const folder = path.join(plain, 'node_modules', '@leyyo', 'rule-tr');
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: '@leyyo/rule-tr' }));
    fs.writeFileSync(path.join(folder, 'types.d.ts'), "export type * from './dist/formats.ts';\n");
    const result = generateTypes(plain, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Customer']?.fields, {
      citizenNo: { type: 'leyyo.rule.tr.IsTckn' },
    });
  });
});

describe('shapes and handlers', () => {
  test('[cli-t318] exported interfaces and object type aliases are records under the prefix', () => {
    const dir = makePackage({
      'shapes.ts': `import type { leyyo } from '@leyyo/rule-types';
export interface Base {
  id: string;
}
export interface Contact extends Base, leyyo.Strict, leyyo.RequiresAny<['email', 'phone']> {
  email?: string;
  phone?: string;
  notify: () => void;
}
export type Point = { x: number; y: number };
export type Labeled = Point & { label: string };
type Hidden = { a: string };
export type Id = string;
`,
    });
    addRuleTypes(dir);
    const tags = path.join(dir, 'node_modules', '@leyyo', 'rule-types', 'dist', 'tags.d.ts');
    fs.appendFileSync(
      tags,
      [
        "export interface Strict { readonly [ruleTag]?: { readonly fqn: 'leyyo.core.Strict' } }",
        "export interface RequiresAny<O> { readonly [ruleTag]?: { readonly fqn: 'leyyo.rule.RequiresAny'; readonly options: O } }",
        '',
      ].join('\n'),
    );
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    const types = result.file.types;
    testMatch.same(Object.keys(types).sort(), [
      'velo.sales.Base',
      'velo.sales.Contact',
      'velo.sales.Labeled',
      'velo.sales.Point',
    ]);
    testMatch.same(types['velo.sales.Contact'], {
      extends: ['velo.sales.Base'],
      extra: 'reject',
      rules: [{ fqn: 'leyyo.rule.RequiresAny', options: ['email', 'phone'] }],
      fields: { email: { type: 'string | undefined' }, phone: { type: 'string | undefined' } },
    });
    testMatch.same(types['velo.sales.Labeled'], {
      extends: ['velo.sales.Point'],
      fields: { label: { type: 'string' } },
    });
    assert.ok(result.warnings.some((w) => w.member === 'notify'));
  });

  test('[cli-t756] a generic parent is recorded with its type arguments, in an interface and an alias (cli-671)', () => {
    const dir = makePackage({
      'pages.ts': `export interface Order {
  id: string;
}
export interface Page<T> {
  items: T[];
  total: number;
}
export interface OrderPage extends Page<Order> {
  query: string;
}
export type Orders = Page<Order[]> & { cursor: string };
export interface Nested<T> extends Page<T> {
  depth: number;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    const types = result.file.types;
    testMatch.same(types['velo.sales.Page'], {
      params: ['T'],
      fields: { items: { type: 'T[]' }, total: { type: 'number' } },
    });
    testMatch.same(types['velo.sales.OrderPage'], {
      extends: ['velo.sales.Page<velo.sales.Order>'],
      fields: { query: { type: 'string' } },
    });
    testMatch.like(types['velo.sales.Orders'], {
      extends: ['velo.sales.Page<velo.sales.Order[]>'],
    });
    testMatch.like(types['velo.sales.Nested'], { params: ['T'], extends: ['velo.sales.Page<T>'] });
  });

  test('[cli-t741] leyyo.Namespace puts an interface into its namespace; a wrong one is a problem', () => {
    const dir = makePackage({
      'shapes.ts': `import type { leyyo } from '@leyyo/rule-types';
export interface Abc extends leyyo.Namespace<'velo.Sales'>, leyyo.Strict {
  id: string;
}
export interface Order {
  abc: Abc;
}
export interface Wrong extends leyyo.Namespace<string> {
  id: string;
}
`,
    });
    addRuleTypes(dir);
    const tags = path.join(dir, 'node_modules', '@leyyo', 'rule-types', 'dist', 'tags.d.ts');
    fs.appendFileSync(
      tags,
      [
        "export interface Strict { readonly [ruleTag]?: { readonly fqn: 'leyyo.core.Strict' } }",
        'export interface Namespace<N extends string> { readonly namespace?: N }',
        '',
      ].join('\n'),
    );
    const result = generateTypes(dir, []);
    const types = result.file.types;
    testMatch.same(Object.keys(types).sort(), ['velo.Sales.Abc', 'velo.sales.Order']);
    testMatch.same(types['velo.Sales.Abc'], {
      extra: 'reject',
      fields: { id: { type: 'string' } },
    });
    testMatch.same(types['velo.sales.Order'], { fields: { abc: { type: 'velo.Sales.Abc' } } });
    testMatch.same(
      result.problems.map((p) => p.class),
      ['Wrong'],
    );
  });

  test('[cli-t319] a union alias is recorded as its union; members that cannot be told apart are a problem', () => {
    const dir = makePackage({
      'payment.ts': `export interface Card {
  kind: 'card';
  number: string;
}
export interface Transfer {
  kind: 'transfer';
  iban: string;
}
export interface Other {
  number: string;
}
export type Payment = Card | Transfer;
export type Loose = Card | Other;
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.file.types['velo.sales.Payment'], {
      alias: 'velo.sales.Card | velo.sales.Transfer',
    });
    testMatch.same(
      result.problems.map((p) => p.class),
      ['velo.sales.Loose'],
    );
  });

  test('[cli-t320] a types-only package takes its prefix from package.json', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/sales-types',
        types: './dist/index.d.ts',
        leyyo: { fqn: 'velo.sales' },
      }),
      'src/index.ts': 'export interface Order {\n  id: string;\n}\n',
    }).path;
    testMatch.same(Object.keys(generateTypes(dir, []).file.types), ['velo.sales.Order']);
  });

  test('[cli-t465] a literal of a types-only package is written out; a template literal is a text', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/sales-types',
        types: './dist/index.d.ts',
        leyyo: { fqn: 'velo.sales' },
      }),
      'src/status.ts': [
        '// leyyo-define:literal',
        "const ITEMS = ['open', 'closed'] as const;",
        'export type Status = (typeof ITEMS)[number];',
        '// leyyo-define:literal',
        "export const TypeCodeItems = ['us', 'gr'] as const;",
        'export type TypeCode = (typeof TypeCodeItems)[number];',
        'export type TypedId<T extends TypeCode> = `${T}.${string}`;',
        '',
      ].join('\n'),
      'src/index.ts': [
        "import type { Status, TypedId } from './status.ts';",
        'export interface Order {',
        '  status: Status;',
        "  user: TypedId<'us'>;",
        '}',
        '',
      ].join('\n'),
    }).path;
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Order'], {
      fields: {
        status: { type: "'open' | 'closed'" },
        user: { type: 'leyyo.core.PlainText' },
      },
    });
  });

  test('[cli-t321] the signatures of the routes are recorded by class FQN and method', () => {
    const dir = makePackage({
      'orders.ts': `import { Controller, Fqn, Post } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
export interface CreateOrder {
  total: number;
}
export interface Order {
  id: string;
}
@Controller({ path: '/orders' })
@Fqn(FQN.of('OrderController'))
export class OrderController {
  @Post('/')
  async create(input: CreateOrder): Promise<Order> {
    return { id: String(input.total) };
  }
}
`,
    });
    testMatch.same(generateTypes(dir, []).file.handlers, {
      'velo.sales.OrderController.create': {
        input: 'velo.sales.CreateOrder',
        output: 'velo.sales.Order',
      },
    });
  });

  test('[cli-t422] a void input and a void or Promise<void> return are recorded as undefined', () => {
    const dir = makePackage({
      'jobs.ts': `import { Controller, Fqn, Get, Post } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Controller({ path: '/jobs' })
@Fqn(FQN.of('JobController'))
export class JobController {
  @Post('/run')
  async run(_input: void): Promise<void> {}
  @Get('/ping')
  ping(): void {}
  @Get('/name')
  name(): string {
    return 'jobs';
  }
}
`,
    });
    testMatch.same(generateTypes(dir, []).file.handlers, {
      'velo.sales.JobController.name': { output: 'string' },
      'velo.sales.JobController.ping': { output: 'undefined' },
      'velo.sales.JobController.run': { input: 'undefined', output: 'undefined' },
    });
  });

  test('[cli-t430] a controller without an FQN whose handlers need a record is a problem', () => {
    const dir = makePackage({
      'plain.ts': `import { Controller, Get, Input, Output, Post } from '@leyyo/core';
export interface Ping {
  at: string;
}
@Controller({ path: '/plain' })
export class PlainController {
  @Get('/ping')
  ping(): Ping {
    return { at: 'now' };
  }
}
@Controller({ path: '/typed' })
export class TypedController {
  @Post('/')
  @Input('velo.sales.Ping')
  @Output('velo.sales.Ping')
  echo(input: Ping): Ping {
    return input;
  }
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.class, p.message.split(',')[0]]),
      [['PlainController', 'has handlers (ping) but no FQN']],
    );
    testMatch.same(result.file.handlers, {});
  });

  test('[cli-t702] a sub-namespace names a controller: FQN.sub, a const holding one, and .of of it', () => {
    const dir = makePackage({
      'parts.ts': `import { FQN } from './leyyo/namespace.ts';
export const BILLING = FQN.sub('billing');
`,
      'billing.ts': `import { Controller, Fqn, Get } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { BILLING } from './parts.ts';
const TAX = BILLING.sub('tax');
@Controller({ path: '/a' })
@Fqn(BILLING)
export class InvoiceController {
  @Get('/')
  one(): string {
    return 'a';
  }
}
@Controller({ path: '/b' })
@Fqn(TAX.of('Rates'))
export class RateController {
  @Get('/')
  one(): string {
    return 'b';
  }
}
@Controller({ path: '/c' })
@Fqn(FQN.sub('audit'))
export class AuditController {
  @Get('/')
  one(): string {
    return 'c';
  }
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(Object.keys(result.file.handlers).sort(), [
      'velo.sales.audit.AuditController.one',
      'velo.sales.billing.InvoiceController.one',
      'velo.sales.billing.tax.Rates.one',
    ]);
  });

  test('[cli-t322] Discriminated and DiscriminatedKeys record the union and its map by FQN', () => {
    const dir = makePackage({
      'garage.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Discriminated, DiscriminatedKeys } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';

export interface Car {
  model: string;
}
export interface Truck {
  load: number;
}

@Infer()
@Fqn(FQN.of('Garage'))
export class Garage {
  vehicle!: Discriminated<'type', { cr: Car; tr: Truck }>;
  other!: DiscriminatedKeys<{ model: Car; load: Truck }>;
  bad!: Discriminated<'type', { cr: { a: string } }>;
}
`,
    });
    const result = generateTypes(dir, []);
    const fields = result.file.types['velo.sales.Garage']?.fields;
    testMatch.same(fields?.['vehicle'], {
      type: 'velo.sales.Car | velo.sales.Truck',
      discriminator: {
        field: 'type',
        map: { cr: 'velo.sales.Car', tr: 'velo.sales.Truck' },
      },
    });
    testMatch.same(fields?.['other'], {
      type: 'velo.sales.Car | velo.sales.Truck',
      discriminatorKeys: { model: 'velo.sales.Car', load: 'velo.sales.Truck' },
    });
    assert.ok(result.problems.some((p) => p.member === 'bad'));
  });

  test('[cli-t323] unions are checked at build time with the rules read from the source', () => {
    const dir = makePackage({
      'garage.ts': `import { Fqn, Infer, variants } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

export interface Car {
  type: 'car';
  model: string;
}
export interface Truck {
  type: 'car';
  load: number;
}
export interface Bus {
  passengers: number;
}
export interface Van {
  capacity: number;
}

enum Kind {
  Bus = 'bus',
  Van = 'van',
}

variants.define('kind', Kind, { bus: Bus });
variants.defineKeys({ passengers: Bus });
variants.defineKeys({ passengers: Van });

@Infer()
@Fqn(FQN.of('Garage'))
export class Garage {
  same!: Car | Truck;
  fine!: Bus | Van;
}
`,
    });
    const messages = generateTypes(dir, []).problems.map((p) => p.message);
    assert.ok(messages.some((m) => m.includes('both have type "car"')));
    assert.ok(messages.some((m) => m.includes('missing van')));
    assert.ok(messages.some((m) => m.includes('the key passengers is given to')));
    assert.ok(!messages.some((m) => m.includes('Bus | velo.sales.Van')));
  });

  test('[cli-t324] a type alias written as Discriminated keeps its map', () => {
    const dir = makePackage({
      'vehicle.ts': `import type { Discriminated } from '@leyyo/rule-types';

export interface Car {
  model: string;
}
export interface Truck {
  load: number;
}
export type Vehicle = Discriminated<'type', { cr: Car; tr: Truck }>;
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Vehicle'], {
      alias: 'velo.sales.Car | velo.sales.Truck',
      discriminator: {
        field: 'type',
        map: { cr: 'velo.sales.Car', tr: 'velo.sales.Truck' },
      },
    });
  });

  test('[cli-t325] a member of an enum used as a type is its literal, so it names a union member', () => {
    const dir = makePackage({
      'fleet.ts': `export enum VehicleKind {
  Car = 'car',
  Truck = 'truck',
}
export interface Car {
  type: VehicleKind.Car;
  model: string;
}
export interface Truck {
  type: VehicleKind.Truck;
  load: number;
}
export type Fleet = Car | Truck;
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Car']?.fields?.['type'], { type: "'car'" });
  });

  test('[cli-t326] a union member another member holds is a problem', () => {
    const dir = makePackage({
      'contact.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Format } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';

type Email = Format<'leyyo.core.Email'>;
type Integer = Format<'leyyo.core.Integer'>;

@Infer()
@Fqn(FQN.of('Contact'))
export class Contact {
  to!: string | Email;
  count!: number | Integer;
  tags!: string[] | Array<string>;
  fine!: Email | string[];
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => p.member),
      ['to', 'count', 'tags'],
    );
    assert.ok(result.problems[0]?.message.includes('leyyo.core.Email is part of string'));
  });

  test('[cli-t327] what a class or a field says twice is a warning', () => {
    const dir = makePackage({
      'abc.ts': `import { Dto, Email as IsEmail, Field, Fqn, Infer, ServerSet, Strict } from '@leyyo/core';
import type { Email, leyyo, ServerSet as Server } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';

@Infer()
@Dto()
@Fqn(FQN.of('Abc'))
export class Abc {
  @IsEmail() mail!: Email;
  @Field('string') name!: string;
  @ServerSet() id!: Server<string>;
  code!: string & leyyo.Trim & leyyo.Trim;
}

@Infer()
@Strict()
@Dto({ extra: 'reject' })
@Fqn(FQN.of('Def'))
export class Def {
  plain!: string;
}
`,
    });
    addRuleTypes(dir);
    const warnings = generateTypes(dir, []).warnings.map(
      (w) => `${w.member ?? w.class}: ${w.message}`,
    );
    for (const expected of [
      'mail: @IsEmail(): the format leyyo.core.Email already implies its validator',
      "name: @Field('string'): it repeats the TypeScript type",
      'id: @ServerSet(): the type already says it',
      'code: leyyo.rule.Trim: the tag is written twice',
      'Abc: @Dto(): an @Infer class is a DTO already',
      "Def: @Strict() and @Dto({ extra: 'reject' }) say the same",
    ]) {
      assert.ok(
        warnings.some((w) => w.startsWith(expected)),
        `${expected} in ${warnings.join(' | ')}`,
      );
    }
  });

  test('[cli-t328] rules a format covers, limits given twice and rules declared the same', () => {
    const dir = makePackage({
      'rules.ts': `import { defineValidator, ruleRelations } from '@leyyo/core';

export const IsTrimmed = defineValidator({
  fqn: 'velo.sales.IsTrimmed',
  message: 'Must be trimmed',
  check: () => undefined,
  sameAs: ['leyyo.rule.Trim'],
});

ruleRelations.equate('velo.sales.NoEdges', 'leyyo.rule.Trim');
`,
      'abc.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { leyyo, PlainText } from '@leyyo/rule-types';
import { IsTrimmed } from './rules.ts';
import { FQN } from './leyyo/namespace.ts';

@Infer()
@Fqn(FQN.of('Abc'))
export class Abc {
  name!: PlainText & leyyo.Trim;
  title!: PlainText<{ max: 200 }> & leyyo.MaxLength<200>;
  @IsTrimmed() note!: PlainText;
}
`,
    });
    addRuleTypes(dir);
    const warnings = generateTypes(dir, []).warnings.map((w) => `${w.member ?? ''}: ${w.message}`);
    for (const expected of [
      'name: leyyo.rule.Trim: the format leyyo.core.PlainText already covers it',
      'title: leyyo.rule.MaxLength: max of leyyo.core.PlainText gives the same limit',
      'note: @IsTrimmed(): the format leyyo.core.PlainText already covers velo.sales.IsTrimmed',
    ]) {
      assert.ok(
        warnings.some((w) => w.startsWith(expected)),
        `${expected} in ${warnings.join(' | ')}`,
      );
    }
  });
  test('[cli-t800] a pipe the format covers is noted only where dropping it moves no other pipe', () => {
    const dir = makePackage({
      'rules.ts': `import { definePipe } from '@leyyo/core';

export const Squash = definePipe({
  fqn: 'velo.sales.Squash',
  mode: 'beforeCast',
  transform: (v) => v,
  sameAs: ['leyyo.rule.Trim'],
});

export const Upper = definePipe({ fqn: 'velo.sales.Upper', mode: 'beforeCast', transform: (v) => v });
`,
      'abc.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { leyyo, PlainText } from '@leyyo/rule-types';
import { Squash, Upper } from './rules.ts';
import { FQN } from './leyyo/namespace.ts';

@Infer()
@Fqn(FQN.of('Abc'))
export class Abc {
  @Squash() only!: PlainText;
  @Squash() @Upper() first!: PlainText;
  @Upper() @Squash() second!: PlainText;
  @Upper() mixed!: PlainText & leyyo.Trim;
  tag!: PlainText & leyyo.Trim;
}
`,
    });
    addRuleTypes(dir);
    const rulePipe = {
      version: 1 as const,
      package: { name: '@leyyo/rule-pipe', version: '1.0.0' },
      fqnPrefix: 'leyyo.rule',
      entries: [
        {
          kind: 'pipe',
          name: 'Trim',
          fqn: 'leyyo.rule.Trim',
          file: 'src/trim.ts',
          line: 1,
          isExported: true,
        },
      ],
      classes: {},
    };
    const covered = generateTypes(dir, [rulePipe])
      .warnings.filter((w) => w.message.includes('already covers'))
      .map((w) => w.member);
    testMatch.same(covered, ['only', 'first', 'tag']);
  });

  test('[cli-t831] the canonical pipe of a format written on its field is noted where it is safe to drop', () => {
    const dir = makePackage({
      'rules.ts': `import { definePipe, defineValidator } from '@leyyo/core';

export const ToPlate = definePipe({ fqn: 'velo.sales.ToPlate', mode: 'beforeCast', transform: (v) => v });
export const Upper = definePipe({ fqn: 'velo.sales.Upper', mode: 'beforeCast', transform: (v) => v });

export const IsPlate = defineValidator({
  fqn: 'velo.sales.IsPlate',
  primitive: 'string',
  canonical: 'velo.sales.ToPlate',
  message: 'Must be a plate',
  check: () => undefined,
});
`,
      'abc.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Format } from '@leyyo/rule-types';
import { ToPlate, Upper } from './rules.ts';
import { FQN } from './leyyo/namespace.ts';

type Plate = Format<'velo.sales.IsPlate'>;

@Infer()
@Fqn(FQN.of('Abc'))
export class Abc {
  @ToPlate() only!: Plate;
  @ToPlate() @Upper() first!: Plate;
  @Upper() @ToPlate() second!: Plate;
  @Upper() other!: Plate;
}
`,
    });
    addRuleTypes(dir);
    testMatch.same(readManifest(dir).ruleRelations, [
      { kind: 'cover', rule: 'velo.sales.IsPlate', rules: ['velo.sales.ToPlate'] },
    ]);
    const noted = generateTypes(dir, []).warnings.filter((w) =>
      w.message.includes('already covers velo.sales.ToPlate'),
    );
    testMatch.same(
      noted.map((w) => w.member),
      ['only', 'first'],
    );
  });

  test('[cli-t329] key rules of a whole interface are rules of its record (site card cross-field-keys)', () => {
    const dir = makePackage({
      'refund-target.ts': `
// leyyo-sample-start: cli#2
import type { leyyo } from '@leyyo/rule-types';

export interface RefundTarget
  extends leyyo.RequiresAny<['cardId', 'iban']>,
    leyyo.BanKeysEvery<['cardId', 'iban']> {
  cardId?: string;
  iban?: string;
}
// leyyo-sample-end
`,
    });
    addRuleTypes(dir);
    addTags(dir, [
      ['RequiresAny', 'leyyo.rule.RequiresAny', true],
      ['BanKeysEvery', 'leyyo.rule.BanKeysEvery', true],
    ]);
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.RefundTarget'], {
      rules: [
        { fqn: 'leyyo.rule.RequiresAny', options: ['cardId', 'iban'] },
        { fqn: 'leyyo.rule.BanKeysEvery', options: ['cardId', 'iban'] },
      ],
      fields: { cardId: { type: 'string | undefined' }, iban: { type: 'string | undefined' } },
    });
  });
});

describe('own tags', () => {
  test("[cli-t498] a project's own tags of RuleTag, in its namespace, are rules of fields and of a DTO", () => {
    const dir = makePackage({
      'tags.ts': `
import type { RuleTag } from '@leyyo/rule-types';

export interface TaxRuleOpt {
  readonly rate: number;
}
export type TaxRule<O extends TaxRuleOpt> = RuleTag<'foobar.TaxRule', O>;
export type SameCurrency = RuleTag<'foobar.SameCurrency'>;
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- the interface form of a tag
export interface NoRefund extends RuleTag<'foobar.NoRefund'> {}
`,
      'index.ts': "export type * as foobar from './tags.ts';\n",
      'invoice.ts': `
import type { foobar } from './index.ts';
import type { NoRefund } from './tags.ts';

export interface InvoiceDto extends foobar.SameCurrency, NoRefund {
  vat: number & foobar.TaxRule<{ rate: 20 }>;
  note: string & NoRefund;
}
`,
    });
    addRuleTypes(dir);
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    const types = result.file.types;
    testMatch.same(Object.keys(types).sort(), ['velo.sales.InvoiceDto', 'velo.sales.TaxRuleOpt']);
    testMatch.same(types['velo.sales.InvoiceDto'], {
      rules: [{ fqn: 'foobar.SameCurrency' }, { fqn: 'foobar.NoRefund' }],
      fields: {
        vat: { type: 'number', rules: [{ fqn: 'foobar.TaxRule', options: { rate: 20 } }] },
        note: { type: 'string', rules: [{ fqn: 'foobar.NoRefund' }] },
      },
    });
  });

  test('[cli-t499] an interface that only looks like a tag is a parent, not a rule', () => {
    const dir = makePackage({
      'base.ts': `
import type { RuleTag as Tag } from './local.ts';

export interface Base extends Tag<'foobar.Nope'> {
  id: string;
}
`,
      'local.ts': 'export interface RuleTag<F extends string> {\n  f?: F;\n}\n',
      'order.ts': `
import type { Base } from './base.ts';

export interface Order extends Base {
  total: number;
}
`,
    });
    addRuleTypes(dir);
    const result = generateTypes(dir, []);
    testMatch.same(result.file.types['velo.sales.Order']?.extends, ['velo.sales.Base']);
    testMatch.same(result.file.types['velo.sales.Order']?.rules, undefined);
  });
});

describe('settings, notes and JSDoc', () => {
  test('[cli-t330] leyyo.fill replaces and ignores types; an unused setting is noted', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/sales',
        leyyo: { fill: { replace: { Decimal: 'string' }, ignore: ['Opaque', 'Never'] } },
      }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'src/price.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Decimal, Opaque } from 'some-lib';
import { FQN } from './leyyo/namespace.ts';

@Infer()
@Fqn(FQN.of('Price'))
export class Price {
  amount!: Decimal;
  secret!: Opaque;
}
`,
    }).path;
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Price']?.fields, {
      amount: { type: 'string' },
    });
    testMatch.same(
      result.warnings.filter((w) => w.class === '(leyyo.fill)').map((w) => w.message.split(' ')[2]),
      ['Never'],
    );
  });

  test('[cli-t331] JSDoc tags, a union of formats, a redundant tag and a global name are noted', () => {
    const dir = makePackage({
      'doc.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Format } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';

export type Url = Format<'velo.IsUrl'>;
type Code = Format<'velo.IsCode'>;

/**
 * An old one.
 * @deprecated use Next
 * @since 2.1.0
 */
@Infer()
@Fqn(FQN.of('Doc'))
export class Doc {
  /** @example https://x.y */
  link!: Url | Code;
}
`,
    });
    const result = generateTypes(dir, []);
    const record = result.file.types['velo.sales.Doc'];
    testMatch.same([record?.deprecated, record?.since], ['use Next', '2.1.0']);
    testMatch.same(record?.fields?.['link']?.example, 'https://x.y');
    const notes = result.warnings.map((w) => w.message);
    assert.ok(notes.some((n) => n.includes('a union of formats')));
    assert.ok(notes.some((n) => n.startsWith('Url equals a global')));
  });
});

describe('other packages and applications', () => {
  /** A package `@acme/shop` with a types-only dependency `@acme/geo-types` and its records. */
  function makeShop(keywords: string[]): string {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/shop',
        keywords,
        dependencies: { '@acme/geo-types': '^1.0.0' },
      }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.shop');\n",
      'src/customer.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Address } from '@acme/geo-types';
import { FQN } from './leyyo/namespace.ts';

@Infer()
@Fqn(FQN.of('Customer'))
export class Customer {
  address!: Address;
}
`,
      'node_modules/@acme/geo-types/package.json': JSON.stringify({
        name: '@acme/geo-types',
        version: '1.4.2',
      }),
      'node_modules/@acme/geo-types/dist/assets/leyyo/types.json': JSON.stringify({
        version: 1,
        package: { name: '@acme/geo-types' },
        packages: {},
        types: {
          'velo.geo.Address': { fields: { country: { type: 'velo.geo.Country' } } },
          'velo.geo.Country': { fields: { code: { type: 'string' } } },
          'velo.geo.Unused': { fields: { a: { type: 'string' } } },
        },
        handlers: {},
      }),
    }).path;
    return dir;
  }

  test('[cli-t332] a shape of another package is found by its types.json and noted in packages', () => {
    const result = generateTypes(makeShop(['x-be-component']), []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.shop.Customer']?.fields, {
      address: { type: 'velo.geo.Address' },
    });
    testMatch.same(result.file.packages, { 'velo.geo': '@acme/geo-types' });
    testMatch.same(result.file.versions, { '@acme/geo-types': '1.4.2' });
    assert.equal(result.file.merged, undefined);
  });

  test('[cli-t477] a version bump alone never makes the file stale; a major of a dependency does', () => {
    const dir = makePackage({ 'order.ts': ORDER });
    const file = path.join(dir, TYPES_FILE);
    generateTypes(dir, [], { isWrite: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: '@acme/sales', version: '1.2.4', keywords: ['x-be-component'] }),
    );
    assert.equal(generateTypes(dir, []).isStale, false);
    // A file written before kept the version of the package: it is not stale for it.
    const written = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(
      file,
      written.replace('"name": "@acme/sales"', '"name": "@acme/sales",\n    "version": "1.0.0"'),
    );
    assert.equal(generateTypes(dir, []).isStale, false);
    const shop = makeShop(['x-be-component']);
    const shopFile = path.join(shop, TYPES_FILE);
    generateTypes(shop, [], { isWrite: true });
    const shopWritten = fs.readFileSync(shopFile, 'utf8');
    assert.ok(shopWritten.includes('"@acme/geo-types": "1.4.2"'));
    fs.writeFileSync(shopFile, shopWritten.replace('"1.4.2"', '"1.3.0"'));
    assert.equal(generateTypes(shop, []).isStale, false);
    fs.writeFileSync(shopFile, shopWritten.replace('"1.4.2"', '"2.0.0"'));
    const check = generateTypes(shop, []);
    assert.equal(check.isStale, true);
    assert.equal(check.isWritten, false);
  });

  test('[cli-t333] an application merges the records it reaches into its own file', () => {
    const result = generateTypes(makeShop(['x-bare-app']), []);
    assert.equal(result.file.merged, true);
    testMatch.same(Object.keys(result.file.types).sort(), [
      'velo.geo.Address',
      'velo.geo.Country',
      'velo.shop.Customer',
    ]);
  });

  test('[cli-t1062] an application keeps the ref interfaces of its packages, which relations name as texts', () => {
    const dir = makeShop(['x-bare-app']);
    const bank = path.join(dir, 'node_modules/@acme/bank');
    fs.mkdirSync(path.join(bank, 'dist/assets/leyyo'), { recursive: true });
    fs.writeFileSync(
      path.join(bank, 'package.json'),
      JSON.stringify({ name: '@acme/bank', version: '1.0.0' }),
    );
    fs.writeFileSync(
      path.join(bank, 'dist/assets/leyyo/types.json'),
      JSON.stringify({
        version: 1,
        package: { name: '@acme/bank' },
        packages: {},
        types: {
          'velo.pay.AccountRef': {
            extends: ['leyyo.entity.BaseRef'],
            fields: { payer: { type: 'velo.pay.PayerRef' } },
          },
          'velo.pay.PayerRef': { extends: ['leyyo.entity.BaseRef<string>'], fields: {} },
          'velo.pay.Other': { fields: { a: { type: 'string' } } },
        },
        handlers: {},
      }),
    );
    const manifest = path.join(dir, 'package.json');
    const own = JSON.parse(fs.readFileSync(manifest, 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    fs.writeFileSync(
      manifest,
      JSON.stringify({ ...own, dependencies: { ...own.dependencies, '@acme/bank': '^1.0.0' } }),
    );
    const names = Object.keys(generateTypes(dir, []).file.types);
    assert.ok(names.includes('velo.pay.AccountRef'));
    assert.ok(names.includes('velo.pay.PayerRef'));
    assert.ok(!names.includes('velo.pay.Other'));
  });

  test('[cli-t504] an application keeps the handlers of its packages and the records they reach', () => {
    const dir = makeShop(['x-bare-app']);
    const jobs = path.join(dir, 'node_modules/@acme/jobs-http');
    fs.mkdirSync(path.join(jobs, 'dist/assets/leyyo'), { recursive: true });
    fs.writeFileSync(
      path.join(jobs, 'package.json'),
      JSON.stringify({ name: '@acme/jobs-http', version: '1.0.0' }),
    );
    fs.writeFileSync(
      path.join(jobs, 'dist/assets/leyyo/types.json'),
      JSON.stringify({
        version: 1,
        package: { name: '@acme/jobs-http' },
        packages: { 'velo.geo': '@acme/geo-types' },
        types: {
          'velo.jobs.JobState': {
            fields: { name: { type: 'string' }, at: { type: 'velo.geo.Unused' } },
          },
          'velo.jobs.Other': { fields: { a: { type: 'string' } } },
        },
        handlers: {
          'velo.jobs.JobController.job': { output: 'velo.jobs.JobState' },
          'velo.jobs.JobController.trigger': { input: 'string' },
        },
      }),
    );
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      keywords: string[];
      dependencies: Record<string, string>;
    };
    json.dependencies['@acme/jobs-http'] = '^1.0.0';
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(json));
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.handlers, {
      'velo.jobs.JobController.job': { output: 'velo.jobs.JobState' },
      'velo.jobs.JobController.trigger': { input: 'string' },
    });
    testMatch.same(Object.keys(result.file.types).sort(), [
      'velo.geo.Address',
      'velo.geo.Country',
      'velo.geo.Unused',
      'velo.jobs.JobState',
      'velo.shop.Customer',
    ]);
    // A component keeps its own handlers only: the runtime reads the files of its packages.
    json.keywords = ['x-be-component'];
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(json));
    testMatch.same(generateTypes(dir, []).file.handlers, {});
  });

  test('[cli-t719] an application keeps the inject() records of its packages', () => {
    const dir = makeShop(['x-bare-app']);
    const jobs = path.join(dir, 'node_modules/@acme/jobs');
    fs.mkdirSync(path.join(jobs, 'dist/assets/leyyo'), { recursive: true });
    fs.writeFileSync(
      path.join(jobs, 'package.json'),
      JSON.stringify({ name: '@acme/jobs', version: '1.0.0' }),
    );
    fs.writeFileSync(
      path.join(jobs, 'dist/assets/leyyo/types.json'),
      JSON.stringify({
        version: 1,
        package: { name: '@acme/jobs' },
        packages: {},
        types: {},
        handlers: {},
        injects: { 'velo.jobs.Runner': ['velo.jobs.Store'] },
      }),
    );
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    json.dependencies['@acme/jobs'] = '^1.0.0';
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(json));
    const result = generateTypes(dir, []);
    testMatch.same(result.file.injects, { 'velo.jobs.Runner': ['velo.jobs.Store'] });
  });
});

describe('the gaps of a first application (cli-421, cli-436)', () => {
  test('[cli-t448] a handler input that is an interface not exported is told to be exported', () => {
    const dir = makePackage({
      'orders.ts': `import { Controller, Fqn, Post } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
interface CreateOrder {
  total: number;
}
@Controller({ path: '/orders' })
@Fqn(FQN.of('OrderController'))
export class OrderController {
  @Post('/')
  create(input: CreateOrder): string {
    return String(input.total);
  }
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.member, p.message]),
      [
        [
          'create',
          "CreateOrder is an interface that is not exported, so it has no FQN; export it (export interface CreateOrder) and it is recorded under the package's prefix",
        ],
      ],
    );
    testMatch.same(result.file.handlers, {
      'velo.sales.OrderController.create': { output: 'string' },
    });
  });

  test('[cli-t449] a stream return records the type of its items', () => {
    const dir = makePackage({
      'feed.ts': `import { Controller, Fqn, Get } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
export interface Tick {
  at: string;
}
@Controller({ path: '/feed' })
@Fqn(FQN.of('FeedController'))
export class FeedController {
  @Get('/ticks')
  ticks(): AsyncIterable<Tick> {
    return (async function* () {})();
  }
  @Get('/counts')
  async *counts(): AsyncGenerator<number> {
    yield 1;
  }
  @Get('/later')
  later(): Promise<AsyncIterableIterator<Tick>> {
    return Promise.resolve((async function* () {})());
  }
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.handlers, {
      'velo.sales.FeedController.counts': { output: 'number' },
      'velo.sales.FeedController.later': { output: 'velo.sales.Tick' },
      'velo.sales.FeedController.ticks': { output: 'velo.sales.Tick' },
    });
  });

  test('[cli-t526] a stream parameter records the type of its items, the requests of a client or bidi stream', () => {
    const dir = makePackage({
      'upload.ts': `import { Controller, Fqn, Post } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
export interface Line {
  sku: string;
}
@Controller({ path: '/upload' })
@Fqn(FQN.of('UploadController'))
export class UploadController {
  @Post('/lines')
  async lines(lines: AsyncIterable<Line>): Promise<number> {
    let count = 0;
    for await (const line of lines) {
      count += line.sku.length;
    }
    return count;
  }
  @Post('/echo')
  async *echo(lines: AsyncIterableIterator<Line>): AsyncGenerator<Line> {
    yield* lines;
  }
  @Post('/numbers')
  async numbers(values: AsyncGenerator<number>): Promise<void> {
    for await (const value of values) {
      void value;
    }
  }
  @Post('/many')
  many(lines: Line[]): number {
    return lines.length;
  }
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.handlers, {
      'velo.sales.UploadController.echo': { input: 'velo.sales.Line', output: 'velo.sales.Line' },
      'velo.sales.UploadController.lines': { input: 'velo.sales.Line', output: 'number' },
      'velo.sales.UploadController.many': { input: 'velo.sales.Line[]', output: 'number' },
      'velo.sales.UploadController.numbers': { input: 'number', output: 'undefined' },
    });
  });

  test('[cli-t450] an alias of Pick, Omit, Partial or Record is a record of its expression', () => {
    const dir = makePackage({
      'runs.ts': `import { Fqn, Infer } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
export interface RunRecord {
  runId: string;
  status: string;
  startedAt: string;
}
/** The newest run of a job. */
export type PreviousRun = Pick<RunRecord, 'runId' | 'status'>;
export type RunPatch = Partial<Omit<RunRecord, 'runId'>>;
export type Prices = Record<string, number>;
@Infer()
@Fqn(FQN.of('JobState'))
export class JobState {
  previous?: PreviousRun;
  patch!: RunPatch;
  prices!: Prices;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    const types = result.file.types;
    testMatch.like(types, {
      'velo.sales.PreviousRun': { alias: "Pick<velo.sales.RunRecord, 'runId' | 'status'>" },
      'velo.sales.RunPatch': { alias: "Partial<Omit<velo.sales.RunRecord, 'runId'>>" },
      'velo.sales.Prices': { alias: 'Record<string, number>' },
    });
    testMatch.same(types['velo.sales.JobState']?.fields, {
      previous: { type: 'velo.sales.PreviousRun | undefined' },
      patch: { type: 'velo.sales.RunPatch' },
      prices: { type: 'velo.sales.Prices' },
    });
  });

  test('[cli-t496] a declare field is no data and is left out of the record (entity-608)', () => {
    const dir = makePackage({
      'bike.ts': `import { Fqn, Infer } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
interface SysUser {
  user?: string;
}
@Infer()
@Fqn(FQN.of('Bike'))
export class Bike {
  name!: string;
  declare readonly _revision: number;
  declare readonly createdBy: SysUser;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Bike']?.fields, { name: { type: 'string' } });
  });

  test('[cli-t497] an intersection with its own type parameter is a record of its expression', () => {
    const dir = makePackage({
      'stored.ts': `export interface StoredFields {
  createdAt: string;
  _revision: number;
}
/** A record as it is stored. */
export type Stored<T> = T & StoredFields;
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.like(result.file.types, {
      'velo.sales.Stored': { params: ['T'], alias: 'T & velo.sales.StoredFields' },
    });
  });

  test('[cli-t451] an indexed access is the type of that property', () => {
    const dir = makePackage({
      'view.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Order } from './order.ts';
import { FQN } from './leyyo/namespace.ts';
@Infer()
@Fqn(FQN.of('OrderView'))
export class OrderView {
  status!: Order['status'];
  first!: Order['lines'][number];
  note!: Order['note'];
  wrong!: Order['missing'];
}
`,
      'order.ts': `export interface Line {
  sku: string;
}
export interface Order {
  status: 'draft' | 'sent';
  lines: Line[];
  note?: string;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => p.member),
      ['wrong'],
    );
    testMatch.same(result.file.types['velo.sales.OrderView']?.fields, {
      status: { type: "'draft' | 'sent'" },
      first: { type: 'velo.sales.Line' },
      note: { type: 'string | undefined' },
    });
  });

  test('[cli-t452] endpoints of defineEndpoint and undecorated overrides are handlers', () => {
    const lib = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/jobs', version: '1.0.0' }),
      'src/job.ts': `import { builtin, defineEndpoint, Input, RawOutput } from '@leyyo/core';
const runDef = builtin('velo.jobs.Run', () => defineEndpoint({ fqn: 'velo.jobs.Run', context: 'cron' }));
export const Run = runDef.factory(() => runDef.decorate());
export class BaseJob {
  @runDef.decorate()
  @Input('unknown')
  @RawOutput()
  run(ctx: unknown): Promise<unknown> {
    return Promise.resolve(ctx);
  }
  @runDef.decorate()
  @Input('unknown')
  summary(): unknown {
    return undefined;
  }
}
`,
    }).path;
    const jobs = readManifest(lib);
    testMatch.like(
      jobs.entries.find((e) => e.name === 'Run'),
      { kind: 'decorator', endpoint: true, defVar: 'runDef' },
    );
    const dir = makePackage({
      'jobs.ts': `import { Controller, Fqn, Injectable, Input, Post } from '@leyyo/core';
import { BaseJob, Run } from '@acme/jobs';
import { FQN } from './leyyo/namespace.ts';
export interface Batch {
  size: number;
}
export interface Report {
  total: number;
}
@Injectable()
@Fqn(FQN.of('Reporter'))
export class Reporter {
  @Run()
  report(input: Batch): Promise<Report> {
    return Promise.resolve({ total: input.size });
  }
}
@Injectable()
@Fqn(FQN.of('NightlyJob'))
export class NightlyJob extends BaseJob {
  override run(ctx: Batch): Promise<Report> {
    return Promise.resolve({ total: ctx.size });
  }
  override summary(): Report {
    return { total: 0 };
  }
}
@Controller({ path: '/base' })
@Fqn(FQN.of('LocalBase'))
export class LocalBase {
  @Post('/')
  @Input('velo.sales.Batch')
  send(input: Batch): Report {
    return { total: input.size };
  }
}
@Controller({ path: '/child' })
@Fqn(FQN.of('LocalChild'))
export class LocalChild extends LocalBase {
  override send(input: Batch): Report {
    return { total: input.size + 1 };
  }
}
`,
    });
    const result = generateTypes(dir, [jobs]);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.handlers, {
      'velo.sales.LocalBase.send': { input: 'velo.sales.Batch', output: 'velo.sales.Report' },
      'velo.sales.LocalChild.send': { output: 'velo.sales.Report' },
      // run: the input declared and the output raw in the parent; summary: its output.
      'velo.sales.NightlyJob.summary': { output: 'velo.sales.Report' },
      'velo.sales.Reporter.report': { input: 'velo.sales.Batch', output: 'velo.sales.Report' },
    });
  });

  test('[cli-t453] a raw input or output is never recorded; a declared one needs no record', () => {
    const dir = makePackage({
      'hooks.ts': `import { Controller, Fqn, Get, Input, Output, Post, RawInput, RawOutput } from '@leyyo/core';
import type { HttpRequest } from '@acme/server';
import type { PageQuery } from '@acme/http';
import { FQN } from './leyyo/namespace.ts';
export interface Count {
  name: string;
}
@Controller({ path: '/hooks' })
@Fqn(FQN.of('HookController'))
export class HookController {
  @Post('/:channel')
  @RawInput()
  @Output('undefined')
  async send(request: HttpRequest): Promise<void> {
    await Promise.resolve(request);
  }
  @Get('/:channel')
  @RawInput()
  @RawOutput()
  poll(request: HttpRequest): HttpRequest {
    return request;
  }
  @Get('/counts')
  @Input('velo.http.PageQuery')
  counts(input: PageQuery): Promise<Count[]> {
    return Promise.resolve([{ name: String(input) }]);
  }
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.foreign, []);
    testMatch.same(result.file.handlers, {
      'velo.sales.HookController.counts': { output: 'velo.sales.Count[]' },
      'velo.sales.HookController.send': { output: 'undefined' },
    });
  });

  test("[cli-t454] what waits for another package's types is kept apart from the problems", () => {
    const dir = makePackage({
      'customer.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Address } from '@acme/geo';
import { FQN } from './leyyo/namespace.ts';
export class Note {
  text!: string;
}
@Infer()
@Fqn(FQN.of('Customer'))
export class Customer {
  name!: string;
  address!: Address;
  note!: Note;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.member, p.message]),
      [
        [
          'note',
          "Note has no FQN in @acme/sales; give it one (@Fqn(FQN), defineLiteral(..., FQN.of('Note')))",
        ],
      ],
    );
    testMatch.same(
      result.foreign.map((p) => [p.member, p.message]),
      [['address', 'Address comes from @acme/geo, which has no leyyo manifest']],
    );
    testMatch.same(result.file.types['velo.sales.Customer']?.fields, { name: { type: 'string' } });
  });

  test('[cli-t804] a type of a library without leyyo records is written into the record that uses it, with a note', () => {
    const dir = makePackage({
      'customer.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Address, Coords, Page, Region } from 'geo-lib';
import { FQN } from './leyyo/namespace.ts';

@Infer()
@Fqn(FQN.of('Customer'))
export class Customer {
  address!: Address;
  spots?: Coords[];
  region!: Region;
  page!: Page<string>;
}
`,
    });
    const lib = path.join(dir, 'node_modules', 'geo-lib');
    fs.mkdirSync(path.join(lib, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(lib, 'package.json'),
      JSON.stringify({ name: 'geo-lib', types: './dist/index.d.ts' }),
    );
    fs.writeFileSync(
      path.join(lib, 'dist', 'index.d.ts'),
      [
        "export type { Region } from './region.js';",
        'interface Street { name: string; no?: number }',
        'export interface Address { city: string; street: Street; zip?: string; format(): string }',
        'export type Coords = { lat: number; lng: number };',
        'export interface Page<T> { items: T[] }',
        '',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(lib, 'dist', 'region.d.ts'),
      'export interface Base { code: string }\nexport interface Region extends Base { name: string }\n',
    );
    const result = generateTypes(dir, []);
    const types = result.file.types;
    testMatch.same(types['velo.sales.Customer']?.fields, {
      address: { type: 'velo.sales.Customer.address' },
      spots: { type: 'velo.sales.Customer.spots[] | undefined' },
    });
    testMatch.same(types['velo.sales.Customer.address']?.fields, {
      city: { type: 'string' },
      street: { type: 'velo.sales.Customer.address.street' },
      zip: { type: 'string | undefined' },
    });
    testMatch.same(types['velo.sales.Customer.address.street']?.fields, {
      name: { type: 'string' },
      no: { type: 'number | undefined' },
    });
    testMatch.same(types['velo.sales.Customer.spots']?.fields, {
      lat: { type: 'number' },
      lng: { type: 'number' },
    });
    const notes = result.warnings.map((w) => `${w.member ?? w.class}: ${w.message}`);
    for (const expected of [
      'address: Address of geo-lib has no leyyo records; its fields are written into velo.sales.Customer.address',
      'street: Street of geo-lib has no leyyo records; its fields are written into velo.sales.Customer.address.street',
      'format: a method is no data; left out',
    ]) {
      assert.ok(notes.includes(expected), `${expected} in ${notes.join(' | ')}`);
    }
    // A parent or a type parameter has no flat form: the field waits, as before.
    testMatch.same(
      result.foreign.map((p) => [p.member, p.message]),
      [
        ['region', 'Region comes from geo-lib, which has no leyyo manifest'],
        ['page', 'Page comes from geo-lib, which has no leyyo manifest'],
      ],
    );
  });

  test('[cli-t1042] a type of an installed package with leyyo records that is not a dependency is a problem: add it to the dependencies', () => {
    const dir = makePackage({
      'customer.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { PageQuery } from '@acme/paging';
import { FQN } from './leyyo/namespace.ts';

export interface CustomerQuery extends PageQuery {
  name?: string;
}

@Infer()
@Fqn(FQN.of('Customer'))
export class Customer {
  name!: string;
  page!: PageQuery;
  query!: CustomerQuery;
}
`,
    });
    // It came in through another dependency: installed, with a manifest, not in package.json.
    const lib = path.join(dir, 'node_modules', '@acme', 'paging');
    fs.mkdirSync(path.join(lib, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(lib, 'package.json'),
      JSON.stringify({ name: '@acme/paging', version: '1.0.0', types: './dist/index.d.ts' }),
    );
    fs.writeFileSync(
      path.join(lib, 'dist', 'index.d.ts'),
      'export interface PageQuery { limit?: number; offset?: number }\n',
    );
    fs.writeFileSync(
      path.join(lib, 'dist', 'leyyo.manifest.json'),
      JSON.stringify({
        manifestVersion: 1,
        package: { name: '@acme/paging', version: '1.0.0' },
        fqnPrefix: 'acme.paging',
        entries: [],
      }),
    );
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.class, p.member, p.message]),
      ['CustomerQuery', 'Customer'].map((cls, index) => [
        cls,
        index === 0 ? undefined : 'page',
        'PageQuery comes from @acme/paging, which is not a dependency of @acme/sales; add @acme/paging to its dependencies, so leyyo extract reads its records',
      ]),
    );
    testMatch.same(result.foreign, []);
  });

  test('[cli-t1107] an inline object type under a key that is no name is a problem of the field, never a crash', () => {
    const dir = makePackage({
      'widgets.ts': `export interface Widgets {
  'multi-file': { max: number };
  'date-time': string;
  plain: { max: number };
  either: { 'multi-file': { max: number } } | undefined;
}
`,
    });
    const result = generateTypes(dir, []);
    assert.equal(result.problems.length, 2);
    assert.ok(result.problems.every((p) => p.message.includes('multi-file')));
    assert.ok(result.problems.every((p) => !p.message.includes("'multi-file'")));
    testMatch.same(Object.keys(result.file.types['velo.sales.Widgets']?.fields ?? {}).sort(), [
      'date-time',
      'either',
      'plain',
    ]);
  });

  test('[cli-t1108] a handler whose interceptor answers the result itself needs no type of its output', () => {
    const dir = makePackage({
      'download.ts': `import { defineInterceptor } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
const downloadDef = defineInterceptor<{ name: string }>({
  fqn: FQN.of('Download'),
  tags: ['answers-result', 'route-only'],
});
/** Sends a file. */
export const Download = downloadDef.factory((o: { name: string }) => downloadDef.decorate(o));
`,
      'files.controller.ts': `import { Controller, Get, NoInput } from '@leyyo/common-http';
import { Fqn } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { Download } from './download.ts';
@Controller('/files')
@Fqn(FQN)
export class FilesController {
  @Get('/big')
  @NoInput()
  @Download({ name: 'big.bin' })
  big(): AsyncIterable<Uint8Array> { return read(); }
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same([...result.problems, ...result.warnings, ...result.foreign], []);
    assert.equal(readManifest(dir).entries.find((e) => e.name === 'Download')?.answersResult, true);
  });

  test('[cli-t543] an inline object type is a record under the FQN of its path', () => {
    const dir = makePackage({
      'runs.ts': `import { Fqn, Infer } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
export interface RunList {
  readonly items: readonly string[];
  readonly pagination: { readonly limit: number; readonly cursor?: { readonly next: string } };
  readonly tags: readonly { readonly name: string }[];
  readonly owner?: { readonly id: string } | null;
}
@Infer()
@Fqn(FQN.of('Report'))
export class Report {
  summary!: { total: number };
}
export interface Page<T> {
  meta: { first: T };
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.class, p.message]),
      [
        [
          'velo.sales.Page.meta',
          'velo.sales.Page.meta: the inline object type uses the type parameters of its owner (T), so it has no record of its own; export an interface with the parameters',
        ],
      ],
    );
    const { types } = result.file;
    testMatch.same(types['velo.sales.RunList']?.fields, {
      items: { type: 'string[]' },
      pagination: { type: 'velo.sales.RunList.pagination' },
      tags: { type: 'velo.sales.RunList.tags[]' },
      owner: { type: 'velo.sales.RunList.owner | null | undefined' },
    });
    testMatch.same(types['velo.sales.RunList.pagination'], {
      fields: {
        limit: { type: 'number' },
        cursor: { type: 'velo.sales.RunList.pagination.cursor | undefined' },
      },
    });
    testMatch.same(types['velo.sales.RunList.pagination.cursor'], {
      fields: { next: { type: 'string' } },
    });
    testMatch.same(types['velo.sales.RunList.tags'], { fields: { name: { type: 'string' } } });
    testMatch.same(types['velo.sales.RunList.owner'], { fields: { id: { type: 'string' } } });
    testMatch.same(types['velo.sales.Report']?.fields, {
      summary: { type: 'velo.sales.Report.summary' },
    });
    testMatch.same(types['velo.sales.Report.summary'], { fields: { total: { type: 'number' } } });
    assert.equal(types['velo.sales.Page.meta'], undefined);
  });

  test('[cli-t544] the object types of a union are named by the value that tells them apart', () => {
    const dir = makePackage({
      'notices.ts': `export type Notice =
  | { readonly type: 'started' }
  | { readonly type: 'in-progress'; readonly percent: number };
export type Answer =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: false; readonly added: number };
export interface Job {
  state: { kind: 'idle' } | { kind: 'busy'; since: string };
}
export type Loose = { a: string } | { b: number };
export type Counted = { level: 1 } | { level: 2 };
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.class, p.message]),
      [
        [
          'Loose',
          "{ a: string } | { b: number }: the object types of the union share no field of literal values that tells them apart, so they have no stable name (velo.sales.Loose.<value>); give it one (a field such as type: 'started' in each) or export an interface for each member",
        ],
        [
          'Counted',
          '{ level: 1 } | { level: 2 }: the value 1 of level is no segment of an FQN, so the member has no stable name (velo.sales.Counted.<value>); export an interface for each member',
        ],
      ],
    );
    const { types } = result.file;
    testMatch.same(types['velo.sales.Notice'], {
      alias: 'velo.sales.Notice.started | velo.sales.Notice.inProgress',
    });
    testMatch.same(types['velo.sales.Notice.started'], { fields: { type: { type: "'started'" } } });
    testMatch.same(types['velo.sales.Notice.inProgress'], {
      fields: { type: { type: "'in-progress'" }, percent: { type: 'number' } },
    });
    testMatch.same(types['velo.sales.Answer'], {
      alias: 'velo.sales.Answer.true | velo.sales.Answer.false',
    });
    testMatch.same(types['velo.sales.Answer.false'], {
      fields: { ok: { type: 'false' }, added: { type: 'number' } },
    });
    testMatch.same(types['velo.sales.Job']?.fields, {
      state: { type: 'velo.sales.Job.state.idle | velo.sales.Job.state.busy' },
    });
    testMatch.same(types['velo.sales.Job.state.busy'], {
      fields: { kind: { type: "'busy'" }, since: { type: 'string' } },
    });
    assert.equal(types['velo.sales.Loose'], undefined);
    assert.equal(types['velo.sales.Counted.1'], undefined);
  });
});

describe('an explicit @Field and one FQN per type (cli-502, cli-503)', () => {
  test('[cli-t530] an explicit @Field wins over the TypeScript type; a callback or a platform global is no data (cli-421)', () => {
    const dir = makePackage({
      'bike.ts': `import { Field, Fqn, Infer } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Infer()
@Fqn(FQN.of('Brand'))
export class Brand {
  id!: string;
}
@Infer()
@Fqn(FQN.of('Bike'))
export class Bike {
  id!: string;
  /** Stored as a ref. */
  @Field('object | undefined') brand?: { [K in 'id' | 'country']: string };
  @Field(Brand) maker!: { [K in 'id']: string };
  @Field('number') wheels!: string;
}
`,
      'job.ts': `export interface JobOptions {
  name: string;
  pattern?: string | (() => string);
  signal?: AbortSignal;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Bike']?.fields, {
      id: { type: 'string' },
      brand: { type: 'object | undefined' },
      maker: { type: 'velo.sales.Brand' },
      wheels: { type: 'number' },
    });
    testMatch.same(result.file.types['velo.sales.JobOptions']?.fields, {
      name: { type: 'string' },
    });
    testMatch.same(
      result.warnings.filter((w) => w.class === 'JobOptions').map((w) => [w.member, w.message]),
      [
        ['pattern', 'a field of a function type is no data; left out'],
        ['signal', 'AbortSignal is a global of JavaScript or the DOM, no data; left out'],
      ],
    );
  });

  test('[cli-t531] an interface or alias of one name in two files is refused, not merged; one file merges its declarations', () => {
    const dir = makePackage({
      'bike-ref.ts': `export interface BikeRef {
  bikeId: string;
}
export interface BikeRef {
  note?: string;
}
`,
      'rentals.ts': `export interface BikeRef {
  rentalId: string;
}
export type Price = { amount: number };
`,
      'price.ts': `export type Price = { cents: number };
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.file, p.class, p.message]).sort(),
      [
        [
          'src/rentals.ts',
          'Price',
          'velo.sales.Price is declared in src/price.ts too; rename one of them, or export one from the other file',
        ],
        [
          'src/rentals.ts',
          'BikeRef',
          'velo.sales.BikeRef is declared in src/bike-ref.ts too; rename one of them, or export one from the other file',
        ],
      ].sort(),
    );
    testMatch.same(result.file.types['velo.sales.BikeRef']?.fields, {
      bikeId: { type: 'string' },
      note: { type: 'string | undefined' },
    });
  });

  test('[cli-t532] an @Infer class under the FQN of a shape or of another class is refused, not merged', () => {
    const dir = makePackage({
      'ref.ts': `export interface BikeRef {
  bikeId: string;
}
`,
      'bike.ts': `import { Fqn, Infer } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Infer()
@Fqn(FQN.of('BikeRef'))
export class BikeRefDto {
  rentalId!: string;
}
@Infer()
@Fqn(FQN.of('Bike'))
export class Bike {
  id!: string;
}
@Infer()
@Fqn(FQN.of('Bike'))
export class OldBike {
  code!: string;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.class, p.message]),
      [
        [
          'BikeRefDto',
          'velo.sales.BikeRef is the FQN of BikeRef (src/ref.ts) too; one FQN is one type in a package, also across its entry points: give one of them another FQN, or keep the type in one file the entry points share',
        ],
        [
          'OldBike',
          'velo.sales.Bike is the FQN of Bike (src/bike.ts) too; one FQN is one type in a package, also across its entry points: give one of them another FQN, or keep the type in one file the entry points share',
        ],
      ],
    );
    testMatch.same(result.file.types['velo.sales.BikeRef']?.fields, { bikeId: { type: 'string' } });
    testMatch.same(result.file.types['velo.sales.Bike']?.fields, { id: { type: 'string' } });
  });
});

describe('the last gaps of scheduler-mono (cli-421)', () => {
  test('[cli-t592] a union of object types is told apart by a boolean literal alone', () => {
    const dir = makePackage({
      'answers.ts': `export type Answer =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: false };
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Answer.false'], {
      fields: { ok: { type: 'false' } },
    });
  });

  test('[cli-t593] a use of a mapped type alias is written as ReplaceFields, Partial or Required', () => {
    const dir = makePackage({
      'stored.ts': `export interface Pause {
  readonly reason: string;
  readonly at: Date;
}
export type Stored<T> = { readonly [K in keyof T]: T[K] extends Date | undefined ? string : T[K] };
export type Loose<T> = { [K in keyof T]?: T[K] };
export type Tight<T> = { [K in keyof T]-?: T[K] extends Date ? string : T[K] };
export type Same<T> = { readonly [K in keyof T]: T[K] };
export interface Parts {
  readonly pause?: Stored<Pause>;
  readonly list: readonly Stored<Pause>[];
  readonly loose: Loose<Pause>;
  readonly tight: Tight<Pause>;
  readonly same: Same<Pause>;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Parts']?.fields, {
      pause: { type: 'ReplaceFields<velo.sales.Pause, date | undefined, string> | undefined' },
      list: { type: 'ReplaceFields<velo.sales.Pause, date | undefined, string>[]' },
      loose: { type: 'Partial<velo.sales.Pause>' },
      tight: { type: 'Required<ReplaceFields<velo.sales.Pause, date, string>>' },
      same: { type: 'velo.sales.Pause' },
    });
    // The alias itself is no shape: it has fields only with its argument.
    assert.equal(result.file.types['velo.sales.Stored'], undefined);
  });

  test('[cli-t594] a mapped type of another form has no type expression', () => {
    const dir = makePackage({
      'stored.ts': `export interface Pause {
  readonly at: Date;
}
export type Texts<T> = { [K in keyof T]: string };
export type Named<T> = { [K in keyof T as \`get\${string & K}\`]: T[K] };
export type Leaky<T> = { [K in keyof T]: T[K] extends Date ? T : T[K] };
export interface Parts {
  readonly texts: Texts<Pause>;
  readonly named: Named<Pause>;
  readonly leaky: Leaky<Pause>;
}
`,
    });
    const result = generateTypes(dir, []);
    const message =
      'a mapped type other than { [K in keyof T]: T[K] } or { [K in keyof T]: T[K] extends From ? To : T[K] } has no type expression; write it yourself';
    testMatch.same(
      result.problems.map((p) => [p.member, p.message]),
      [
        ['texts', `Texts<Pause>: ${message}`],
        ['named', `Named<Pause>: ${message}`],
        ['leaky', `Leaky<Pause>: ${message}`],
      ],
    );
  });

  test('[cli-t595] "leyyo": { "gen": { "shapes" } } records the listed shapes and what they reach', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/sales',
        version: '1.2.3',
        leyyo: { gen: { shapes: ['PublicNote', 'Missing'] } },
      }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'src/notes.ts': `export type Params = Record<PropertyKey, unknown>;
export interface NoteItem {
  readonly text: string;
  readonly params: Params;
}
export interface PublicNote extends NoteItem {
  readonly items?: NoteItem[];
}
export interface ServerOptions {
  readonly host: Unknown;
  readonly onClose: () => void;
}
`,
    }).path;
    const result = generateTypes(dir, []);
    testMatch.same(Object.keys(result.file.types).sort(), [
      'velo.sales.NoteItem',
      'velo.sales.Params',
      'velo.sales.PublicNote',
    ]);
    testMatch.same(result.file.types['velo.sales.Params'], { alias: 'Record<string, unknown>' });
    // The problems of ServerOptions go with it; a name that is no shape is one.
    testMatch.same(
      result.problems.map((p) => p.message),
      ['Missing of leyyo.gen.shapes is no exported interface or type alias of the package'],
    );
    testMatch.same(result.warnings, []);
  });

  test('[cli-t766] an empty "shapes" list records only what the handlers and the @Infer classes reach (cli-707)', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/sales',
        version: '1.2.3',
        leyyo: { gen: { shapes: [] } },
      }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'src/notes.ts': `export interface PriceTable {
  readonly rows: number[];
}
export interface ServerOptions {
  readonly host: Unknown;
  readonly onClose: () => void;
}
`,
    }).path;
    const result = generateTypes(dir, []);
    // No handler and no @Infer class reaches them: neither is recorded, and their problems go.
    testMatch.same(Object.keys(result.file.types), []);
    testMatch.same(result.problems, []);
    testMatch.same(result.warnings, []);
  });

  test('[cli-t768] an application records only the reached shapes by default; "shapes": "all" records every one', () => {
    const app = (gen?: { shapes: string }): string =>
      testKit.tempFolder({
        'package.json': JSON.stringify({
          name: '@acme/sales',
          version: '1.2.3',
          keywords: ['x-bare-app'],
          ...(gen === undefined ? {} : { leyyo: { gen } }),
        }),
        'src/leyyo/namespace.ts':
          "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
        'src/notes.ts': `export interface PriceTable {
  readonly rows: number[];
}
`,
      }).path;
    testMatch.same(Object.keys(generateTypes(app(), []).file.types), []);
    testMatch.same(Object.keys(generateTypes(app({ shapes: 'all' }), []).file.types), [
      'velo.sales.PriceTable',
    ]);
  });

  test('[cli-t1063] an application records the ref interfaces of other services, not its own', () => {
    const { path: dir } = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/sales',
        version: '1.2.3',
        keywords: ['x-bare-app'],
        dependencies: { '@leyyo/entity-types': '*', '@leyyo/rule-types': '*' },
      }),
      'node_modules/@leyyo/entity-types/package.json': JSON.stringify({
        name: '@leyyo/entity-types',
        version: '2.0.0',
        types: 'index.d.ts',
      }),
      'node_modules/@leyyo/entity-types/index.d.ts':
        'export interface BaseRef<I = string> { id: I }\n',
      'node_modules/@leyyo/entity-types/dist/leyyo.manifest.json': JSON.stringify({
        schemaVersion: 1,
        package: { name: '@leyyo/entity-types', version: '2.0.0' },
        fqnPrefix: 'leyyo.entity',
        entries: [],
      }),
      'node_modules/@leyyo/entity-types/dist/assets/leyyo/types.json': JSON.stringify({
        version: 1,
        package: { name: '@leyyo/entity-types' },
        packages: {},
        types: { 'leyyo.entity.BaseRef': { params: ['I'], fields: { id: { type: 'I' } } } },
        handlers: {},
      }),
      'node_modules/@leyyo/rule-types/package.json': JSON.stringify({
        name: '@leyyo/rule-types',
        version: '2.0.0',
        types: 'index.d.ts',
      }),
      'node_modules/@leyyo/rule-types/index.d.ts':
        'export declare namespace leyyo { interface Namespace<N extends string> {} }\n',
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'src/remotes.ts': `import type { BaseRef } from '@leyyo/entity-types';
import type { leyyo } from '@leyyo/rule-types';
export interface PayerRef extends BaseRef, leyyo.Namespace<'velo.pay'> {}
export interface AccountRef extends BaseRef, leyyo.Namespace<'velo.pay.cash'> { payer: PayerRef; }
export interface OrderRef extends BaseRef { payer: PayerRef; }
`,
    });
    const { types } = generateTypes(dir, []).file;
    testMatch.same(types['velo.pay.cash.AccountRef']?.fields, {
      payer: { type: 'velo.pay.PayerRef' },
    });
    assert.ok('velo.pay.PayerRef' in types);
    assert.ok(!('velo.sales.OrderRef' in types));
  });

  test('[cli-t596] a type alias of a utility type left out for a warning is a problem, never silent', () => {
    const dir = makePackage({
      'signals.ts': `export type Signals = Record<string, AbortSignal>;
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.class, p.message]),
      [['Signals', 'AbortSignal is a global of JavaScript or the DOM, no data; left out']],
    );
    assert.equal(result.file.types['velo.sales.Signals'], undefined);
  });

  test('[cli-t600] a field typed by an alias of a function type is no data, never a missing FQN', () => {
    const dir = makePackage({
      'api.ts': `export type Authorize = (call: string) => boolean | Promise<boolean>;
export interface ApiOptions {
  readonly authorize: Authorize;
  readonly path: string;
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(
      result.warnings.map((p) => [p.member, p.message]),
      [['authorize', 'a field of a function type is no data; left out']],
    );
    testMatch.same(result.file.types['velo.sales.ApiOptions']?.fields, {
      path: { type: 'string' },
    });
  });
});

describe('defaults and composite decorators (tutorial findings, 2026-12-02)', () => {
  test('[cli-t633] a generic used without its type arguments is recorded with its defaults', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/sales',
        version: '1.2.3',
        keywords: ['x-be-component'],
        dependencies: { '@acme/lookup-types': '^1.0.0' },
      }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'src/order.ts': `import type { DisplayLookup } from '@acme/lookup-types';
export interface Box<T = string> {
  value: T;
}
export interface Pair<A = number, B = A[]> {
  first: A;
  rest: B;
}
export interface Order {
  owner: DisplayLookup;
  counted: DisplayLookup<number>;
  box: Box;
  pair: Pair;
  named: Pair<string>;
  full: Pair<string, boolean>;
}
`,
      'node_modules/@acme/lookup-types/package.json': JSON.stringify({
        name: '@acme/lookup-types',
        version: '1.0.0',
        types: './dist/index.d.ts',
      }),
      'node_modules/@acme/lookup-types/dist/index.d.ts':
        'export interface DisplayLookup<I extends string | number = string> {\n  id: I;\n  name: string;\n}\n',
      'node_modules/@acme/lookup-types/dist/assets/leyyo/types.json': JSON.stringify({
        version: 1,
        package: { name: '@acme/lookup-types' },
        packages: {},
        types: {
          'velo.lookup.DisplayLookup': {
            params: ['I'],
            fields: { id: { type: 'I' }, name: { type: 'string' } },
          },
        },
        handlers: {},
      }),
    }).path;
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Order']?.fields, {
      owner: { type: 'velo.lookup.DisplayLookup<string>' },
      counted: { type: 'velo.lookup.DisplayLookup<number>' },
      box: { type: 'velo.sales.Box<string>' },
      pair: { type: 'velo.sales.Pair<number, number[]>' },
      named: { type: 'velo.sales.Pair<string, string[]>' },
      full: { type: 'velo.sales.Pair<string, boolean>' },
    });
  });

  test('[cli-t634] a decorator whose factory applies routes and @Input makes a handler; its output is recorded', () => {
    const lib = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/uploads', version: '1.0.0' }),
      'src/upload.ts': `import { defineInterceptor, Input, Patch, Post } from '@leyyo/core';
const def = defineInterceptor({ fqn: 'velo.uploads.Chunked', contexts: ['http'] });
export const Chunked = def.factory((path: string) => {
  const parts = [Post(path), Patch(\`\${path}/:id\`), Input('unknown')];
  return (value: unknown, context: unknown) => {
    for (const part of parts) {
      part(value as never, context as never);
    }
    def.decorate()(value as never, context as never);
  };
});
`,
    }).path;
    const uploads = readManifest(lib);
    testMatch.like(
      uploads.entries.find((e) => e.name === 'Chunked'),
      { endpoint: true, applies: ['Input', 'Patch', 'Post'] },
    );
    const dir = makePackage({
      'photos.ts': `import { Controller, Fqn, Output } from '@leyyo/core';
import { Chunked } from '@acme/uploads';
import { FQN } from './leyyo/namespace.ts';
export interface Photo {
  id: string;
}
export interface Upload {
  uploadId: string;
}
@Controller({ path: '/photos' })
@Fqn(FQN.of('PhotoController'))
export class PhotoController {
  @Chunked('/upload')
  uploaded(file: Upload): Promise<Photo | undefined> {
    return Promise.resolve({ id: file.uploadId });
  }
  @Chunked('/typed')
  @Output('velo.sales.Photo')
  typed(file: Upload): Promise<Photo> {
    return Promise.resolve({ id: file.uploadId });
  }
}
`,
    });
    const result = generateTypes(dir, [uploads]);
    testMatch.same(result.problems, []);
    // The factory's @Input declares the input, as @Input on the method would: recorded quietly.
    testMatch.same(result.file.handlers, {
      'velo.sales.PhotoController.typed': {
        input: 'velo.sales.Upload',
        output: 'velo.sales.Photo',
      },
      'velo.sales.PhotoController.uploaded': {
        input: 'velo.sales.Upload',
        output: 'velo.sales.Photo | undefined',
      },
    });
  });

  test('[cli-t718] records the classes and tokens a class takes with inject() while it is built; later calls are left out, a class without an FQN is named by #, a token by its FQN', () => {
    const dir = makePackage({
      'billing.ts': `import { Fqn, Injectable, inject } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { Orders } from './orders.ts';
import { MAILER as Mail } from './mailer.ts';
@Fqn(FQN)
@Injectable()
export class Billing {
  private readonly orders = inject(Orders);
  private readonly mailer = inject(Mail);
  later = () => inject(Orders);
  run(): void {
    inject(Orders);
  }
}
`,
      'mailer.ts': `import { Token } from '@leyyo/core';
export const MAILER = new Token<string>('velo.sales.Mailer');
`,
      'orders.ts': `import { Fqn, Injectable, inject, lazyRef, token } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { Billing } from './billing.ts';
const URL = token<string>('velo.sales.Url');
class Plain {}
@Fqn(FQN)
@Injectable()
export class Orders {
  private readonly url = inject(URL);
  private readonly plain = inject(Plain);
  private readonly billing: Billing;
  constructor() {
    this.billing = inject(lazyRef(() => Billing));
  }
}
@Fqn(FQN)
@Injectable()
export class Quiet {}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.injects, {
      'velo.sales.Billing': ['velo.sales.Mailer', 'velo.sales.Orders'],
      'velo.sales.Orders': ['#Plain', 'velo.sales.Billing', 'velo.sales.Url'],
    });
    const none = generateTypes(makePackage({ 'order.ts': ORDER }), []);
    assert.equal(none.file.injects, undefined);
    assert.ok(!typesText(none.file).includes('injects'));
  });

  test('[cli-t738] a name two classes without an FQN share is not recorded, with a warning; the other records stay', () => {
    const service = (other: string): string => `import { Injectable, inject } from '@leyyo/core';
import { ${other} } from './${other === 'PaymentsService' ? 'payments' : 'orders'}.service.ts';
@Injectable()
export class ${other === 'PaymentsService' ? 'OrdersService' : 'PaymentsService'} {
  private readonly other = inject(${other});
}
`;
    const dir = makePackage({
      'a/orders.service.ts': service('PaymentsService'),
      'a/payments.service.ts': service('OrdersService'),
      'b/orders.service.ts': `import { Injectable } from '@leyyo/core';
@Injectable()
export class OrdersService {}
`,
      'audit.ts': `import { Injectable, inject } from '@leyyo/core';
import { Clock } from './clock.ts';
@Injectable()
export class Audit {
  private readonly clock = inject(Clock);
}
`,
      'clock.ts': `import { Injectable } from '@leyyo/core';
@Injectable()
export class Clock {}
`,
    });
    const result = generateTypes(dir, []);
    // `#PaymentsService` took only `#OrdersService`: nothing of it is left.
    testMatch.same(result.file.injects, { '#Audit': ['#Clock'] });
    const warning = result.warnings.find((w) => w.class === 'OrdersService');
    assert.ok(warning !== undefined);
    assert.match(warning.message, /2 classes without an FQN are named OrdersService/);
    assert.match(warning.message, /give each an @Fqn/);
  });

  test('[cli-t728] an @Injectable() without an FQN is recorded by # and its class name, as owner and as target, with the line of each inject()', () => {
    const dir = makePackage({
      'payments.service.ts': `import { Injectable, inject } from '@leyyo/core';
import { OrdersService as Orders } from './orders.service.ts';
@Injectable()
export class PaymentsService {
  private readonly orders = inject(Orders);
}
`,
      'orders.service.ts': `import { Injectable, inject } from '@leyyo/core';
import { PaymentsService } from './payments.service.ts';
@Injectable()
export class OrdersService {
  private readonly payments = inject(PaymentsService);
  private readonly again = inject(PaymentsService);
}
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.injects, {
      '#OrdersService': ['#PaymentsService'],
      '#PaymentsService': ['#OrdersService'],
    });
    // The first call of each target names the place.
    testMatch.same(result.file.injectSites, {
      '#OrdersService': { '#PaymentsService': 'src/orders.service.ts:5' },
      '#PaymentsService': { '#OrdersService': 'src/payments.service.ts:5' },
    });
  });

  test('[cli-t729] a namespace below src is read, with a warning to move it; several namespace files are a problem that names them', () => {
    const shop = `import { Fqn, Injectable, inject } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Fqn(FQN)
@Injectable()
export class Orders {
  private readonly self = inject(Stock);
}
@Fqn(FQN)
@Injectable()
export class Stock {
  private readonly orders = inject(Orders);
}
`;
    const namespace =
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.shop');\n";
    const nested = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/shop', version: '1.0.0' }),
      'src/shop/namespace.ts': namespace,
      'src/shop/orders.ts': shop,
    }).path;
    const result = generateTypes(nested, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.injects, {
      'velo.shop.Orders': ['velo.shop.Stock'],
      'velo.shop.Stock': ['velo.shop.Orders'],
    });
    testMatch.same(
      result.warnings.filter((w) => w.class === '(namespace)').map((w) => [w.file, w.message]),
      [
        [
          'src/shop/namespace.ts',
          'the namespace is read from src/shop/namespace.ts; move it to src/leyyo/namespace.ts, where leyyo generate imports FQN from',
        ],
      ],
    );
    const twice = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/shop', version: '1.0.0' }),
      'src/shop/namespace.ts': namespace,
      'src/stock/namespace.ts': namespace,
      'src/shop/orders.ts': shop,
    }).path;
    testMatch.same(
      generateTypes(twice, [])
        .problems.filter((p) => p.class === '(namespace)')
        .map((p) => p.message),
      [
        'the package defines its namespace in several files (src/shop/namespace.ts, src/stock/namespace.ts), so none is taken; keep one, in src/leyyo/namespace.ts',
      ],
    );
  });
});

describe('fields that went missing from a record (2026-12-24)', () => {
  /** Reads `value` as the type `fqn` of the records of `dir`, as an application would. */
  function parsed(types: object, fqn: string, value: object): unknown {
    const app = testKit.tempFolder({
      'leyyo/types.json': JSON.stringify({
        version: 1,
        package: { name: 'app' },
        packages: {},
        types,
      }),
    });
    packageAssets.$testReset();
    packageAssets.useAppDir(app.path);
    typeRecords.$testReset();
    try {
      return JSON.parse(JSON.stringify(parseInput(value, fqn)));
    } finally {
      packageAssets.$testReset();
      typeRecords.$testReset();
    }
  }

  test('[cli-t1004] an explicit @Field of an @Infer class keeps the marks and rules of the TypeScript type', () => {
    const dir = makePackage({
      'account.ts': `import { Field, Fqn, Infer } from '@leyyo/core';
import type { InHeader, leyyo, Secret, ServerSet } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';
@Infer()
@Fqn(FQN)
export class Account {
  @Field('string') password!: Secret<string>;
  @Field('leyyo.core.PlainText') ownerId!: ServerSet<string>;
  @Field('string') tenant!: InHeader<string, 'x-tenant'>;
  @Field('string') name!: string & leyyo.MaxLength<3>;
}
`,
    });
    addRuleTypes(dir);
    const result = generateTypes(dir, []);
    testMatch.same(result.problems, []);
    testMatch.same(result.file.types['velo.sales.Account']?.fields, {
      password: { type: 'string', secret: true },
      ownerId: { type: 'leyyo.core.PlainText', serverSet: true },
      tenant: { type: 'string', source: { from: 'header', name: 'x-tenant' } },
      name: { type: 'string', rules: [{ fqn: 'leyyo.rule.MaxLength', options: 3 }] },
    });
  });

  test('[cli-t1005] an intersection with a utility type is recorded as its expression, with all fields', () => {
    const dir = makePackage({
      'o.ts': `export interface Purchase { id: string; total: number; customerId: string }
export type NewPurchase = Omit<Purchase, 'id'> & { note: string };
export type PatchPurchase = Partial<Purchase> & { reason: string };
export type PurchaseTotal = Pick<Purchase, 'total'> & { currency: string };
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same([...result.problems, ...result.warnings, ...result.foreign], []);
    const { types } = result.file;
    testMatch.same(types['velo.sales.NewPurchase'], {
      alias: "Omit<velo.sales.Purchase, 'id'> & velo.sales.NewPurchase.own",
    });
    testMatch.same(types['velo.sales.NewPurchase.own'], { fields: { note: { type: 'string' } } });
    testMatch.same(
      parsed(types, 'velo.sales.NewPurchase', { id: 'x', total: 5, customerId: 'c', note: 'n' }),
      { total: 5, customerId: 'c', note: 'n' },
    );
    testMatch.same(parsed(types, 'velo.sales.PatchPurchase', { total: 5, reason: 'r' }), {
      total: 5,
      reason: 'r',
    });
    testMatch.same(parsed(types, 'velo.sales.PurchaseTotal', { total: 5, currency: 'TRY' }), {
      total: 5,
      currency: 'TRY',
    });
  });

  test('[cli-t1006] a type helper that has no type expression, or a parent without fields, is a problem', () => {
    const dir = makePackage({
      'o.ts': `export interface Order { id: string; total: number }
export type Slim = Omit<Order, 'id'>;
export interface A extends Omit<Order, 'id'> { note: string }
export interface B { s: Exclude<'a' | 'b', 'b'>; name: string }
export interface C extends Slim { note: string }
export interface D { signal: AbortSignal; name: string }
`,
    });
    const result = generateTypes(dir, []);
    testMatch.same(
      result.problems.map((p) => [p.class, p.member, p.message.split(' ').slice(0, 7).join(' ')]),
      [
        ['A', undefined, 'Omit is a type helper of TypeScript'],
        ['B', 's', 'Exclude is a type helper of TypeScript'],
        ['C', undefined, 'velo.sales.Slim is a type expression, no type'],
      ],
    );
    testMatch.same(
      result.warnings.map((p) => [p.class, p.member]),
      [['D', 'signal']],
    );
  });

  test('[cli-t1007] a type that is not exported is never taken for an exported namesake of another file', () => {
    for (const local of [
      'interface Address { city: string }',
      'type Address = { city: string };',
      'class Address { city!: string }',
    ]) {
      const dir = makePackage({
        'a.ts': `${local}\nexport interface Customer { name: string; address: Address }\n`,
        'b.ts': 'export interface Address { street: string; zip: string }\n',
      });
      const result = generateTypes(dir, []);
      testMatch.same(
        result.problems.map((p) => [p.class, p.member]),
        [['Customer', 'address']],
        local,
      );
      testMatch.same(result.file.types['velo.sales.Customer']?.fields, {
        name: { type: 'string' },
      });
    }
  });
});
