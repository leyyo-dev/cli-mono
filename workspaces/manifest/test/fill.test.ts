import fs from 'node:fs';
import path from 'node:path';
import { parseType } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { fillTypes, narrowsType, type Manifest } from '@leyyo/cli-manifest';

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

/** The manifest of a dependency `@acme/company` that defines `OrderObject`. */
const COMPANY: Manifest = {
  version: 1,
  package: { name: '@acme/company', version: '1.0.0' },
  fqnPrefix: 'company',
  entries: [
    {
      kind: 'dto',
      name: 'OrderObject',
      fqn: 'company.OrderObject',
      file: 'src/order-object.ts',
      line: 1,
      isExported: true,
    },
  ],
  classes: {},
};

const read = (dir: string, file: string): string =>
  fs.readFileSync(path.join(dir, 'src', file), 'utf8');

describe('fill', () => {
  test('[cli-t289] an empty @Field() gets the TypeScript type as it is written', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
export class A {
  @Field()
  property!: Record<string, Array<number>>;
}
`,
    });
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(
      result.changes.map((c) => c.after),
      ['Record<string, Array<number>>'],
    );
    assert.ok(read(dir, 'a.ts').includes("@Field('Record<string, Array<number>>')"));
    assert.equal(result.files.length, 1);
  });

  test('[cli-t290] names of a dependency and of the package become their FQNs', () => {
    const dir = makePackage({
      'line.ts': `import { Field, Fqn } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Fqn(FQN)
export class Line {
  @Field('text') sku!: string;
}
`,
      'a.ts': `import { Field } from '@leyyo/core';
import { OrderObject as Order } from '@acme/company';
import { Line } from './line.ts';
export class A {
  @Field() orders!: Record<string, Order>;
  @Field() lines!: Line[];
}
`,
    });
    fillTypes(dir, [COMPANY], { isWrite: true });
    const text = read(dir, 'a.ts');
    assert.ok(text.includes("@Field('Record<string, company.OrderObject>') orders"));
    assert.ok(text.includes("@Field('velo.sales.Line[]') lines"));
  });

  test('[cli-t291] optional fields, literals, Date and initializers', () => {
    const dir = makePackage({
      'a.ts': `import { Field as F } from '@leyyo/core';
export class A {
  @F() note?: string;
  @F() mode!: 'fast' | 'slow' | null;
  @F() at!: Date;
  @F() port = 3000;
  @F() tags!: readonly string[];
  @F() pair!: [string, number];
}
`,
    });
    const after = fillTypes(dir, []).changes.map((c) => `${String(c.member)}: ${c.after}`);
    testMatch.same(after, [
      'note: string | undefined',
      "mode: 'fast' | 'slow' | null",
      'at: date',
      'port: number',
      'tags: string[]',
      'pair: [string, number]',
    ]);
    assert.ok(read(dir, 'a.ts').includes('@F() note?: string;'));
  });

  test('[cli-t292] a generic DTO gets params on its @Dto; a type parameter stays as it is', () => {
    const dir = makePackage({
      'page.ts': `import { Dto, Field } from '@leyyo/core';
@Dto()
export class Page<T> {
  @Field() items!: T[];
}
`,
    });
    fillTypes(dir, [], { isWrite: true });
    const text = read(dir, 'page.ts');
    assert.ok(text.includes("@Dto({ params: ['T'] })"));
    assert.ok(text.includes("@Field('T[]')"));
  });

  test('[cli-t293] a narrower written type is kept; one that does not fit is a mismatch', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
export class A {
  @Field('text') name!: string;
  @Field('List<leyyo.core.PlainText> | undefined') keys: string[] | undefined;
  @Field('integer') count!: number;
  @Field('text') total!: number;
}
`,
    });
    const before = read(dir, 'a.ts');
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(result.changes, []);
    testMatch.same(
      result.mismatches.map((m) => [m.member, m.before, m.after]),
      [['total', 'text', 'number']],
    );
    assert.equal(read(dir, 'a.ts'), before);
    fillTypes(dir, [], { isWrite: true, isUpdate: true });
    assert.ok(read(dir, 'a.ts').includes("@Field('number') total"));
  });

  test('[cli-t294] a type without an expression is a problem and stays empty', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
import { Remote } from '@acme/unknown';
interface Shape { x: number }
export class A {
  @Field() shape!: Shape;
  @Field() remote!: Remote;
  @Field() fn!: () => void;
  @Field() mystery;
}
`,
    });
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(result.changes, []);
    testMatch.same(
      result.problems.map((p) => p.member),
      ['shape', 'remote', 'fn', 'mystery'],
    );
    // An interface that is not exported is told to be exported, not to get an @Fqn (cli-436).
    assert.ok(
      result.problems[0]?.message.includes(
        'Shape is an interface that is not exported, so it has no FQN; export it (export interface Shape)',
      ),
    );
    assert.ok(result.problems[1]?.message.includes('@acme/unknown, which has no leyyo manifest'));
    testMatch.same(result.files, []);
  });

  test('[cli-t295] a class argument is never touched', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
class B {}
export class A {
  @Field(B) b!: string;
}
`,
    });
    const result = fillTypes(dir, []);
    testMatch.same([...result.changes, ...result.mismatches], []);
  });

  test('[cli-t296] an optional unknown or any gets no | undefined', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
export class A {
  @Field('unknown') payload?: unknown;
  @Field() extra?: unknown;
}
`,
    });
    const result = fillTypes(dir, []);
    testMatch.same(result.mismatches, []);
    testMatch.same(
      result.changes.map((c) => c.after),
      ['unknown'],
    );
  });

  test('[cli-t297] optional members of a tuple are its lengths; a lone rest member is its array', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
export class A {
  @Field() named!: [x: string, y?: number];
  @Field() unnamed!: [string, number?];
  @Field() list!: [...rest: string[]];
  @Field() none?: [x?: string];
  @Field() mixed!: [x: string, ...rest: number[]];
  @Field() spread!: [string, ...number[]];
}
`,
    });
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(
      result.changes.map((c) => `${String(c.member)}: ${c.after}`),
      [
        'named: [string] | [string, number]',
        'unnamed: [string] | [string, number]',
        'list: string[]',
        'none: [] | [string] | undefined',
      ],
    );
    testMatch.same(
      result.problems.map((p) => p.member),
      ['mixed', 'spread'],
    );
    assert.ok(result.problems[0]?.message.includes('a rest member of a tuple with other members'));
    assert.ok(read(dir, 'a.ts').includes('@Field() mixed!'));
    // The type written back is read as the same tuple.
    const named = parseType('[string] | [string, number]');
    assert.ok(narrowsType(named, named));
  });

  test('[cli-t298] a name not imported is only the one declared in its file', () => {
    const dir = makePackage({
      'status.ts': `export const StatusItems = ['open', 'closed'] as const;
export type Status = (typeof StatusItems)[number];
`,
      'literals.ts': `import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { StatusItems } from './status.ts';
defineLiteral(StatusItems, FQN.of('Status'));
`,
      'line.ts': `import { Field, Fqn } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Fqn(FQN)
export class Line {
  @Field('text') sku!: string;
  @Field() next?: Line;
}
`,
      'local.ts': `import { Field } from '@leyyo/core';
type Status = 'draft' | 'sent';
export class Local {
  @Field() status!: Status;
}
`,
      'imported.ts': `import { Field } from '@leyyo/core';
import { Status } from './status.ts';
export class Imported {
  @Field() status!: Status;
}
`,
      'missing.ts': `import { Field } from '@leyyo/core';
export class Missing {
  @Field() line!: Line;
}
`,
    });
    const result = fillTypes(dir, []);
    testMatch.same(result.changes.map((c) => `${c.class}.${String(c.member)}: ${c.after}`).sort(), [
      'Imported.status: velo.sales.Status',
      'Line.next: velo.sales.Line | undefined',
    ]);
    testMatch.same(result.problems.map((p) => `${p.class}.${String(p.member)}`).sort(), [
      'Local.status',
      'Missing.line',
    ]);
    const messages = result.problems.map((p) => p.message).join('\n');
    assert.ok(messages.includes('Status has no FQN in @acme/sales'));
    assert.ok(messages.includes('Line is neither imported nor declared in missing.ts'));
  });

  test('[cli-t299] @Input and @Output get the types of their method', () => {
    const dir = makePackage({
      'line.ts': `import { Field, Fqn } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Fqn(FQN)
export class Line {
  @Field('text') sku!: string;
}
`,
      'c.ts': `import { Input, Output as Out } from '@leyyo/core';
import { Line } from './line.ts';
export class C {
  @Input() @Out() async one(input: Line, ctx: unknown): Promise<Line[]> { return [input]; }
  @Input('text') @Out('integer') size(input: string): number { return input.length; }
  @Input('number') @Out('string') bad(input: string): Promise<boolean> { return Promise.resolve(input === ''); }
  @Input(Line) @Out() none(input: Line) { return input; }
  @Input() maybe(input?: string): void {}
}
`,
    });
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(
      result.changes.map((c) => `${c.decorator} ${String(c.member)}: ${c.after}`),
      [
        'Input one: velo.sales.Line',
        'Output one: velo.sales.Line[]',
        'Input maybe: string | undefined',
      ],
    );
    testMatch.same(
      result.mismatches.map(
        (m) => `${m.decorator} ${String(m.member)}: ${String(m.before)} -> ${m.after}`,
      ),
      ['Input bad: number -> string', 'Output bad: string -> boolean'],
    );
    testMatch.same(
      result.problems.map((p) => `${String(p.member)}: ${p.message}`),
      ['none: none has no return type, the output @Output describes; write it'],
    );
    const text = read(dir, 'c.ts');
    assert.ok(text.includes("@Input('velo.sales.Line') @Out('velo.sales.Line[]') async one"));
    assert.ok(text.includes("@Input('number') @Out('string') bad"));
    fillTypes(dir, [], { isWrite: true, isUpdate: true });
    assert.ok(read(dir, 'c.ts').includes("@Input('string') @Out('boolean') bad"));
  });
  test('[cli-t300] a format type is filled with the FQN of its validator', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
import type { Constrained, Format } from '@leyyo/rule-types';
type TaxNumber = Format<'velo.IsTaxNumber'>;
type Short<O = undefined> = Constrained<'velo.Short', O>;
type Tax = TaxNumber;
export class A {
  @Field()
  tax!: TaxNumber;
  @Field()
  again?: Tax;
  @Field()
  short!: Short<{ max: 3 }>;
}
`,
    });
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(
      result.changes.map((c) => c.after),
      ['velo.IsTaxNumber', 'velo.IsTaxNumber | undefined', 'velo.Short'],
    );
    testMatch.same(result.problems, []);
    testMatch.same(
      result.warnings.map((w) => w.member),
      ['short'],
    );
  });

  test('[cli-t865] a format type of a subpath of a package fills an empty @Field() (cli-861)', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
import type { Tckn } from '@leyyo/rule-tr/types';
export class A {
  @Field()
  citizenNo!: Tckn;
}
`,
    });
    const country = path.join(dir, 'node_modules', '@leyyo', 'rule-tr');
    fs.mkdirSync(path.join(country, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(country, 'package.json'),
      JSON.stringify({
        name: '@leyyo/rule-tr',
        exports: {
          '.': { types: './dist/index.d.ts' },
          './types': { types: './dist/types.d.ts' },
        },
      }),
    );
    fs.writeFileSync(path.join(country, 'dist', 'index.d.ts'), 'export {};\n');
    fs.writeFileSync(
      path.join(country, 'dist', 'types.d.ts'),
      "export type * from './formats.ts';\n",
    );
    fs.writeFileSync(
      path.join(country, 'dist', 'formats.d.ts'),
      "import type { Constrained } from '@leyyo/rule-types';\nexport type Tckn = Constrained<'leyyo.rule.tr.IsTckn'>;\n",
    );
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(
      result.changes.map((c) => c.after),
      ['leyyo.rule.tr.IsTckn'],
    );
    assert.ok(read(dir, 'a.ts').includes("@Field('leyyo.rule.tr.IsTckn')"));
  });

  test('[cli-t1097] a package may split its types by condition and leave out .d.ts', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
import type { Tckn } from '@leyyo/rule-tr/types';
export class A {
  @Field()
  citizenNo!: Tckn;
}
`,
    });
    const country = path.join(dir, 'node_modules', '@leyyo', 'rule-tr');
    fs.mkdirSync(path.join(country, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(country, 'package.json'),
      JSON.stringify({
        name: '@leyyo/rule-tr',
        exports: {
          '.': { types: './dist/index.d.ts' },
          './types': { types: { require: './dist/none.d.cts', default: './dist/types' } },
        },
      }),
    );
    fs.writeFileSync(path.join(country, 'dist', 'index.d.ts'), 'export {};\n');
    fs.writeFileSync(
      path.join(country, 'dist', 'types.d.ts'),
      "export type * from './formats.ts';\n",
    );
    fs.writeFileSync(
      path.join(country, 'dist', 'formats.d.ts'),
      "import type { Constrained } from '@leyyo/rule-types';\nexport type Tckn = Constrained<'leyyo.rule.tr.IsTckn'>;\n",
    );
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(
      result.changes.map((c) => c.after),
      ['leyyo.rule.tr.IsTckn'],
    );
    assert.ok(read(dir, 'a.ts').includes("@Field('leyyo.rule.tr.IsTckn')"));
  });

  test('[cli-t301] a format type of a package is read from its declaration files', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
import type { Iban } from '@leyyo/rule-types';
export class A {
  @Field()
  iban!: Iban;
}
`,
    });
    const types = path.join(dir, 'node_modules', '@leyyo', 'rule-types');
    fs.mkdirSync(path.join(types, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(types, 'package.json'),
      JSON.stringify({
        name: '@leyyo/rule-types',
        exports: { '.': { types: './dist/index.d.ts' } },
      }),
    );
    fs.writeFileSync(
      path.join(types, 'dist', 'index.d.ts'),
      "export type * from './formats.ts';\n",
    );
    fs.writeFileSync(
      path.join(types, 'dist', 'formats.d.ts'),
      "type Format<F extends string, O = undefined> = string & { f?: F; o?: O };\nexport type Iban<O = undefined> = Format<'leyyo.rule.IsIban', O>;\n",
    );
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(
      result.changes.map((c) => c.after),
      ['leyyo.rule.IsIban'],
    );
    assert.ok(read(dir, 'a.ts').includes("@Field('leyyo.rule.IsIban')"));
  });

  test('[cli-t302] a Discriminated field of a @Field class gets its @Discriminator', () => {
    const dir = makePackage({
      'garage.ts': `import { Field } from '@leyyo/core';
import type { Discriminated } from '@leyyo/rule-types';

export interface Car {
  model: string;
}
export interface Truck {
  load: number;
}

export class Garage {
  @Field() vehicle!: Discriminated<'type', { cr: Car; tr: Truck }>;
}
`,
    });
    fillTypes(dir, [], { isWrite: true });
    const text = read(dir, 'garage.ts');
    assert.match(text, /import \{[^}]*\bDiscriminator\b[^}]*\} from '@leyyo\/core'/);
    assert.ok(
      text.includes("@Discriminator('type', { cr: 'velo.sales.Car', tr: 'velo.sales.Truck' })"),
    );
    assert.ok(text.includes("@Field('velo.sales.Car | velo.sales.Truck')"));
    fillTypes(dir, [], { isWrite: true });
    assert.equal(read(dir, 'garage.ts').split('@Discriminator(').length, 2);
  });

  test('[cli-t303] a validator the format of a @Field class already implies is a warning', () => {
    const dir = makePackage({
      'contact.ts': `import { Email as IsEmail, Field } from '@leyyo/core';
import type { Format } from '@leyyo/rule-types';

type Email = Format<'leyyo.core.Email'>;

export class Contact {
  @Field() @IsEmail() mail!: Email;
}
`,
    });
    const result = fillTypes(dir, []);
    assert.ok(
      result.warnings.some((w) => w.member === 'mail' && w.message.includes('already implies')),
      JSON.stringify(result.warnings),
    );
  });

  test('[cli-t304] a class a rule builds is filled where its type is fixed; a type of the rule is left to the developer', () => {
    const dir = makePackage({
      'crud.ts': `import { defineRule, Field } from '@leyyo/core';

interface CrudOptions {
  readonly entity: abstract new () => unknown;
}

export const Crud = defineRule('velo.sales.Crud', (o: CrudOptions, Base) => {
  class CrudBase extends Base {
    @Field() total!: number;
    @Field() item!: InstanceType<typeof o.entity>;
  }
  return CrudBase;
});
`,
    });
    const result = fillTypes(dir, [], { isWrite: true });
    const text = read(dir, 'crud.ts');
    assert.ok(text.includes("@Field('number') total"));
    assert.ok(text.includes('@Field() item'));
    assert.ok(
      result.warnings.some(
        (w) => w.member === 'item' && w.message.includes('depends on o of the rule'),
      ),
      JSON.stringify(result.warnings),
    );
  });
});

describe('narrowsType', () => {
  const narrows = (given: string, wanted: string): boolean =>
    narrowsType(parseType(given), parseType(wanted));

  test('[cli-t305] built-ins, literals, short names and arrays', () => {
    assert.equal(narrows('text', 'string'), true);
    assert.equal(narrows('integer', 'number'), true);
    assert.equal(narrows("'a' | 'b'", 'string'), true);
    assert.equal(narrows('OrderObject', 'company.OrderObject'), true);
    assert.equal(narrows('List<leyyo.core.PlainText>', 'string[]'), true);
    assert.equal(
      narrows('Record<string, leyyo.core.Integer>', 'Record<string, Array<number>>'),
      false,
    );
    assert.equal(narrows('string', 'text'), false);
    assert.equal(narrows('object', 'unknown'), true);
  });

  test('[cli-t306] undefined and null are kept as the TypeScript type has them', () => {
    assert.equal(narrows('leyyo.core.PlainText | undefined', 'string | undefined'), true);
    assert.equal(narrows('text', 'string | undefined'), false);
    assert.equal(narrows('leyyo.core.PlainText | null', 'string'), false);
  });
});

describe('defineShape', () => {
  test('[cli-t307] fill writes the FQN of defineShape from its type argument', () => {
    const dir = makePackage({
      'account.ts': `import { defineShape, Exclude } from '@leyyo/core';
export interface Account {
  name: string;
  password: string;
}
defineShape<Account>({ password: [Exclude()] });
`,
    });
    const shapes = path.join(dir, 'src', 'account.ts');
    fs.appendFileSync(shapes, '');
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(
      result.changes.map((c) => c.after),
      ['velo.sales.Account'],
    );
    assert.ok(read(dir, 'account.ts').includes("defineShape<Account>('velo.sales.Account', {"));
  });

  test('[cli-t742] fill writes the FQN of defineShape from the namespace of leyyo.Namespace', () => {
    const dir = makePackage({
      'account.ts': `import { defineShape } from '@leyyo/core';
import type { leyyo } from '@leyyo/rule-types';
export interface Account extends leyyo.Namespace<'velo.Sales'> {
  name: string;
}
defineShape<Account>({});
`,
    });
    const result = fillTypes(dir, [], { isWrite: true });
    testMatch.same(
      result.changes.map((c) => c.after),
      ['velo.Sales.Account'],
    );
  });

  test('[cli-t308] a written FQN that is not the one of its type is a mismatch', () => {
    const dir = makePackage({
      'account.ts': `import { defineShape } from '@leyyo/core';
export interface Account {
  name: string;
}
defineShape<Account>('velo.Other', {});
`,
    });
    testMatch.same(
      fillTypes(dir, []).mismatches.map((m) => [m.before, m.after]),
      [['velo.Other', 'velo.sales.Account']],
    );
  });
});
