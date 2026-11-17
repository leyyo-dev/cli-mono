import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { rewriteFormats } from '@leyyo/cli-manifest';

describe('[15.1] codemod formats', () => {
  test('[15.1.1] text and integer become their formats, at every level', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/sales' }),
      'src/order.ts': `import { Field, Input, Output } from '@leyyo/core';
export class Order {
  @Field('text') name!: string;
  @Field('integer | undefined') age?: number;
  @Field('List<text>') tags!: string[];
  @Field('Record<string, integer>') counts!: Record<string, number>;
  @Field('string') other!: string;
  @Input('text') @Output('integer') run(input: string): number {
    return input.length;
  }
}
`,
    }).path;
    const dry = rewriteFormats(dir);
    testMatch.same(
      dry.changes.map((c) => c.after),
      [
        'leyyo.core.PlainText',
        'leyyo.core.Integer | undefined',
        'List<leyyo.core.PlainText>',
        'Record<string, leyyo.core.Integer>',
        'leyyo.core.PlainText',
        'leyyo.core.Integer',
      ],
    );
    const file = path.join(dir, 'src', 'order.ts');
    const before = fs.readFileSync(file, 'utf8');
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    rewriteFormats(dir, { isWrite: true });
    const after = fs.readFileSync(file, 'utf8');
    assert.ok(after.includes("@Field('List<leyyo.core.PlainText>') tags"));
    assert.ok(after.includes("@Field('string') other"));
    testMatch.same(rewriteFormats(dir).changes, []);
  });
});
