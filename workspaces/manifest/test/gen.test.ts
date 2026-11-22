import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { generateTypes, TYPES_FILE, typesText } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `velo.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
    ...files,
  };
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
    ...Object.fromEntries(Object.entries(all).map(([f, c]) => [`src/${f}`, c])),
  }).path;
}

const ORDER = `import { Fqn, Infer } from '@leyyo/core';
import type { Format } from '@leyyo/rule-types';
import { FQN } from './namespace.ts';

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

describe('leyyo gen', () => {
  test('[cli-t309] writes a record per @Infer class, under its FQN, with the type of each field', () => {
    const dir = makePackage({ 'order.ts': ORDER });
    const result = generateTypes(dir, [], { isWrite: true });
    testMatch.same(result.problems, []);
    assert.equal(result.isWritten, true);
    const written = JSON.parse(fs.readFileSync(path.join(dir, TYPES_FILE), 'utf8')) as unknown;
    testMatch.same(written, {
      version: 1,
      package: { name: '@acme/sales', version: '1.2.3' },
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

  test('[cli-t310] a second run finds the file up to date; a change makes it stale', () => {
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
      "export type Email = Format<'leyyo.core.Email'>;",
      "export type PlainText<O = undefined> = Format<'leyyo.core.PlainText', O>;",
      "export type Integer<O = undefined> = Format<'leyyo.core.Integer', O>;",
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

describe('what a type says beside it', () => {
  test('[cli-t313] tags, format options, marks, utility types and wrappers', () => {
    const dir = makePackage({
      'order.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Iban, Secret, ServerSet, leyyo } from '@leyyo/rule-types';
import { FQN } from './namespace.ts';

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

  test('[cli-t314] a pipe that is not idempotent and a tag inside another type give notes', () => {
    const dir = makePackage({
      'price.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { leyyo } from '@leyyo/rule-types';
import { FQN } from './namespace.ts';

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
        leyyo: { fqn: 'velo.sales' },
      }),
      'src/index.ts': 'export interface Order {\n  id: string;\n}\n',
    }).path;
    testMatch.same(Object.keys(generateTypes(dir, []).file.types), ['velo.sales.Order']);
  });

  test('[cli-t321] the signatures of the routes are recorded by class FQN and method', () => {
    const dir = makePackage({
      'orders.ts': `import { Controller, Fqn, Post } from '@leyyo/core';
import { FQN } from './namespace.ts';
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
import { FQN } from './namespace.ts';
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

  test('[cli-t322] Discriminated and DiscriminatedKeys record the union and its map by FQN', () => {
    const dir = makePackage({
      'garage.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Discriminated, DiscriminatedKeys } from '@leyyo/rule-types';
import { FQN } from './namespace.ts';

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
import { FQN } from './namespace.ts';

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
import { FQN } from './namespace.ts';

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
import { FQN } from './namespace.ts';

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
import { FQN } from './namespace.ts';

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

describe('settings, notes and JSDoc', () => {
  test('[cli-t330] leyyo.fill replaces and ignores types; an unused setting is noted', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/sales',
        leyyo: { fill: { replace: { Decimal: 'string' }, ignore: ['Opaque', 'Never'] } },
      }),
      'src/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'src/price.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Decimal, Opaque } from 'some-lib';
import { FQN } from './namespace.ts';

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
import { FQN } from './namespace.ts';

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
      'src/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.shop');\n",
      'src/customer.ts': `import { Fqn, Infer } from '@leyyo/core';
import type { Address } from '@acme/geo-types';
import { FQN } from './namespace.ts';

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

  test('[cli-t333] an application merges the records it reaches into its own file', () => {
    const result = generateTypes(makeShop(['x-bare-app']), []);
    assert.equal(result.file.merged, true);
    testMatch.same(Object.keys(result.file.types).sort(), [
      'velo.geo.Address',
      'velo.geo.Country',
      'velo.shop.Customer',
    ]);
  });
});
