import fs from 'node:fs';
import path from 'node:path';
import { parseType } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { fillTypes, narrowsType, type Manifest } from '@leyyo/cli-manifest';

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

describe('[9.1] fill', () => {
  test('[9.1.1] an empty @Field() gets the TypeScript type as it is written', () => {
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

  test('[9.1.2] names of a dependency and of the package become their FQNs', () => {
    const dir = makePackage({
      'line.ts': `import { Field, Fqn } from '@leyyo/core';
import { FQN } from './fqn.ts';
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
    assert.ok(text.includes("@Field('com.acme.sales.Line[]') lines"));
  });

  test('[9.1.3] optional fields, literals, Date and initializers', () => {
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

  test('[9.1.4] a generic DTO gets params on its @Dto; a type parameter stays as it is', () => {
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

  test('[9.1.5] a narrower written type is kept; one that does not fit is a mismatch', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
export class A {
  @Field('text') name!: string;
  @Field('List<text> | undefined') keys: string[] | undefined;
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

  test('[9.1.6] a type without an expression is a problem and stays empty', () => {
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
    assert.ok(result.problems[0]?.message.includes('Shape has no FQN in @acme/sales'));
    assert.ok(result.problems[1]?.message.includes('@acme/unknown, which has no leyyo manifest'));
    testMatch.same(result.files, []);
  });

  test('[9.1.7] a class argument is never touched', () => {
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

  test('[9.1.8] an optional unknown or any gets no | undefined', () => {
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
});

describe('[9.2] narrowsType', () => {
  const narrows = (given: string, wanted: string): boolean =>
    narrowsType(parseType(given), parseType(wanted));

  test('[9.2.1] built-ins, literals, short names and arrays', () => {
    assert.equal(narrows('text', 'string'), true);
    assert.equal(narrows('integer', 'number'), true);
    assert.equal(narrows("'a' | 'b'", 'string'), true);
    assert.equal(narrows('OrderObject', 'company.OrderObject'), true);
    assert.equal(narrows('List<text>', 'string[]'), true);
    assert.equal(narrows('Record<string, integer>', 'Record<string, Array<number>>'), false);
    assert.equal(narrows('string', 'text'), false);
    assert.equal(narrows('object', 'unknown'), true);
  });

  test('[9.2.2] undefined and null are kept as the TypeScript type has them', () => {
    assert.equal(narrows('text | undefined', 'string | undefined'), true);
    assert.equal(narrows('text', 'string | undefined'), false);
    assert.equal(narrows('text | null', 'string'), false);
  });
});
