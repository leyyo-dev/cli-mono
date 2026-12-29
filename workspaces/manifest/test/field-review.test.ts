import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { fieldReview } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `velo.sales`) with a `@leyyo/rule-types` of two formats. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
    'src/leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
    'node_modules/@leyyo/rule-types/package.json': JSON.stringify({
      name: '@leyyo/rule-types',
      exports: { '.': { types: './dist/index.d.ts' } },
    }),
    'node_modules/@leyyo/rule-types/dist/index.d.ts': [
      'type Format<F extends string, O = undefined> = string & { f?: F; o?: O };',
      "export type Email = Format<'leyyo.core.Email'>;",
      "export type PlainText<O = undefined> = Format<'leyyo.core.PlainText', O>;",
      '',
    ].join('\n'),
    ...Object.fromEntries(Object.entries(files).map(([f, c]) => [`src/${f}`, c])),
  };
  return testKit.tempFolder(all).path;
}

describe('leyyo doctor: the fields of a package', () => {
  test('[cli-t801] a validator the type already applies is found, and --fix removes it, never a pipe', () => {
    const dir = makePackage({
      'rules.ts': `import { definePipe, defineValidator } from '@leyyo/core';

export const IsTrimmed = defineValidator({
  fqn: 'velo.sales.IsTrimmed',
  message: 'Must be trimmed',
  check: () => undefined,
  sameAs: ['leyyo.rule.Trim'],
});

export const Squash = definePipe({
  fqn: 'velo.sales.Squash',
  mode: 'beforeCast',
  transform: (v) => v,
  sameAs: ['leyyo.rule.Trim'],
});
`,
      'abc.ts': `import { Dto, Email as IsEmail, Field, Fqn, Infer } from '@leyyo/core';
import type { Email, PlainText } from '@leyyo/rule-types';
import { IsTrimmed, Squash } from './rules.ts';
import { FQN } from './leyyo/namespace.ts';

@Infer()
@Fqn(FQN.of('Abc'))
export class Abc {
  @IsEmail() mail!: Email;
  @IsTrimmed() note!: PlainText;
  @Squash() title!: PlainText;
}

@Dto()
@Fqn(FQN.of('Def'))
export class Def {
  @IsEmail() @Field('leyyo.core.Email') mail!: Email;
}
`,
    });
    const found = fieldReview.find(dir, []);
    testMatch.same(
      found.redundant.map((r) => [r.class, r.member, r.decorator]),
      [
        ['Abc', 'mail', '@IsEmail()'],
        ['Abc', 'note', '@IsTrimmed()'],
        ['Def', 'mail', '@IsEmail()'],
      ],
    );
    assert.equal(found.files.length, 0);
    const fixed = fieldReview.find(dir, [], { isFix: true });
    testMatch.same(
      fixed.files.map((f) => path.basename(f)),
      ['abc.ts'],
    );
    const text = fs.readFileSync(path.join(dir, 'src/abc.ts'), 'utf8');
    assert.ok(!text.includes('@IsEmail()'), text);
    assert.ok(!text.includes('@IsTrimmed()'), text);
    assert.ok(text.includes('@Squash() title!: PlainText;'), text);
    assert.ok(text.includes("@Field('leyyo.core.Email') mail!: Email;"), text);
    testMatch.same(fieldReview.find(dir, []).redundant, []);
  });

  test('[cli-t802] a class whose @Fields say what its types say is offered for @Infer; one they do not is left', () => {
    const dir = makePackage({
      'orders.ts': `import { Dto, Config, Field, Fqn } from '@leyyo/core';
import type { Email } from '@leyyo/rule-types';
import { FQN } from './leyyo/namespace.ts';

@Dto()
@Fqn(FQN.of('Same'))
export class Same {
  @Field('string') name!: string;
  @Field('leyyo.core.Email | undefined') mail?: Email;
  @Field('number[]') counts!: number[];
}

@Dto()
@Fqn(FQN.of('Narrower'))
export class Narrower {
  @Field('integer') count!: number;
}

@Dto()
@Fqn(FQN.of('Untyped'))
export class Untyped {
  @Field('string') name!: string;
  note!: string;
}

@Dto()
@Fqn(FQN.of('Behaving'))
export class Behaving {
  @Field('string') name!: string;
  greet(): string {
    return this.name;
  }
}

@Config(FQN.of('Settled'))
export class Settled {
  @Field('string') host!: string;
}

@Dto()
export class Nameless {
  @Field('string') name!: string;
}
`,
    });
    testMatch.same(
      fieldReview.find(dir, []).inferable.map((i) => [i.class, i.file]),
      [['Same', 'src/orders.ts']],
    );
  });
});
