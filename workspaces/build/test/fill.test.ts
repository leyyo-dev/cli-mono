import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { parseType } from '@leyyo/core';
import { describe, expect, it } from 'vitest';
import { runBuild } from '@leyyo/build';
import { fillTypes, narrowsType, unfilledFields, type Manifest } from '@leyyo/cli';

/** A package `@acme/sales` (FQN prefix `com.acme.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-fill-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/sales' }));
  const all: Record<string, string> = {
    'fqn.ts':
      "import { defineFqnScope } from '@leyyo/core';\nexport const FQN = defineFqnScope('com.acme.sales');\n",
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'src', file)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', file), content);
  }
  return dir;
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
  it('[9.1.1] an empty @Field() gets the TypeScript type as it is written', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
export class A {
  @Field()
  property!: Record<string, Array<number>>;
}
`,
    });
    const result = fillTypes(dir, [], { isWrite: true });
    expect(result.changes.map((c) => c.after)).toEqual(['Record<string, Array<number>>']);
    expect(read(dir, 'a.ts')).toContain("@Field('Record<string, Array<number>>')");
    expect(result.files).toHaveLength(1);
  });

  it('[9.1.2] names of a dependency and of the package become their FQNs', () => {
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
    expect(text).toContain("@Field('Record<string, company.OrderObject>') orders");
    expect(text).toContain("@Field('com.acme.sales.Line[]') lines");
  });

  it('[9.1.3] optional fields, literals, Date and initializers', () => {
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
    expect(after).toEqual([
      'note: string | undefined',
      "mode: 'fast' | 'slow' | null",
      'at: date',
      'port: number',
      'tags: string[]',
      'pair: [string, number]',
    ]);
    expect(read(dir, 'a.ts')).toContain('@F() note?: string;');
  });

  it('[9.1.4] a generic DTO gets params on its @Dto; a type parameter stays as it is', () => {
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
    expect(text).toContain("@Dto({ params: ['T'] })");
    expect(text).toContain("@Field('T[]')");
  });

  it('[9.1.5] a narrower written type is kept; one that does not fit is a mismatch', () => {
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
    expect(result.changes).toEqual([]);
    expect(result.mismatches.map((m) => [m.member, m.before, m.after])).toEqual([
      ['total', 'text', 'number'],
    ]);
    expect(read(dir, 'a.ts')).toBe(before);
    fillTypes(dir, [], { isWrite: true, isUpdate: true });
    expect(read(dir, 'a.ts')).toContain("@Field('number') total");
  });

  it('[9.1.6] a type without an expression is a problem and stays empty', () => {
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
    expect(result.changes).toEqual([]);
    expect(result.problems.map((p) => p.member)).toEqual(['shape', 'remote', 'fn', 'mystery']);
    expect(result.problems[0]?.message).toContain('Shape has no FQN in @acme/sales');
    expect(result.problems[1]?.message).toContain('@acme/unknown, which has no leyyo manifest');
    expect(result.files).toEqual([]);
  });

  it('[9.1.7] a class argument is never touched', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
class B {}
export class A {
  @Field(B) b!: string;
}
`,
    });
    const result = fillTypes(dir, []);
    expect([...result.changes, ...result.mismatches]).toEqual([]);
  });

  it('[9.1.8] an optional unknown or any gets no | undefined', () => {
    const dir = makePackage({
      'a.ts': `import { Field } from '@leyyo/core';
export class A {
  @Field('unknown') payload?: unknown;
  @Field() extra?: unknown;
}
`,
    });
    const result = fillTypes(dir, []);
    expect(result.mismatches).toEqual([]);
    expect(result.changes.map((c) => c.after)).toEqual(['unknown']);
  });
});

describe('[9.2] narrowsType', () => {
  const narrows = (given: string, wanted: string): boolean =>
    narrowsType(parseType(given), parseType(wanted));

  it('[9.2.1] built-ins, literals, short names and arrays', () => {
    expect(narrows('text', 'string')).toBe(true);
    expect(narrows('integer', 'number')).toBe(true);
    expect(narrows("'a' | 'b'", 'string')).toBe(true);
    expect(narrows('OrderObject', 'company.OrderObject')).toBe(true);
    expect(narrows('List<text>', 'string[]')).toBe(true);
    expect(narrows('Record<string, integer>', 'Record<string, Array<number>>')).toBe(false);
    expect(narrows('string', 'text')).toBe(false);
    expect(narrows('object', 'unknown')).toBe(true);
  });

  it('[9.2.2] undefined and null are kept as the TypeScript type has them', () => {
    expect(narrows('text | undefined', 'string | undefined')).toBe(true);
    expect(narrows('text', 'string | undefined')).toBe(false);
    expect(narrows('text | null', 'string')).toBe(false);
  });
});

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
