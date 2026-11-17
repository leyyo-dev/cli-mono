import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { cli } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

/** A package with one DTO whose fields are given. */
function makePackage(fields: string): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/orders', version: '1.0.0' }, null, 2),
    'src/order.dto.ts': `import { Field } from '@leyyo/core';\nexport class OrderDto {\n${fields}\n}\n`,
  }).path;
}

describe('[12.1] fill', () => {
  test('[12.1.1] --check and --dry-run write nothing; fill writes the types', async () => {
    const dir = makePackage('  @Field() totals!: Record<string, Array<number>>;');
    const file = path.join(dir, 'src/order.dto.ts');
    const before = fs.readFileSync(file, 'utf8');
    await assert.rejects(
      cli.one(['fill', '--check'], dir),
      testMatch.error({
        code: 'leyyo.cli.fill.open',
      }),
    );
    await cli.one(['fill', '--dry-run'], dir);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    await cli.one(['fill'], dir);
    assert.ok(
      fs.readFileSync(file, 'utf8').includes("@Field('Record<string, Array<number>>') totals"),
    );
    await cli.one(['fill', '--check'], dir);
  });

  test('[12.1.2] a type it cannot write fails the command', async () => {
    const dir = makePackage('  @Field() run!: () => void;');
    await assert.rejects(cli.one(['fill'], dir), testMatch.error({ code: 'leyyo.cli.fill.open' }));
  });

  test('[12.1.3] --check fails on a written type that does not fit; fill only warns', async () => {
    const dir = makePackage("  @Field('text') total!: number;");
    await assert.rejects(
      cli.one(['fill', '--check'], dir),
      testMatch.error({ code: 'leyyo.cli.fill.open', params: { count: 0, mismatches: 1 } }),
    );
    await cli.one(['fill'], dir);
    await cli.one(['fill', '--update'], dir);
    assert.ok(
      fs
        .readFileSync(path.join(dir, 'src/order.dto.ts'), 'utf8')
        .includes("@Field('number') total"),
    );
    await cli.one(['fill', '--check'], dir);
  });
});

describe('[12.2] gen', () => {
  test('[12.2.1] --check fails until gen writes types.json; then it passes', async () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/orders', version: '1.0.0' }, null, 2),
      'src/order.dto.ts': `import { Fqn, Infer } from '@leyyo/core';
@Infer()
@Fqn('com.acme.orders.OrderDto')
export class OrderDto {
  total!: number;
}
`,
    }).path;
    await assert.rejects(
      cli.one(['gen', '--check'], dir),
      testMatch.error({ code: 'leyyo.cli.gen.open' }),
    );
    await cli.one(['gen', '--dry-run'], dir);
    assert.equal(fs.existsSync(path.join(dir, 'src/assets/leyyo/types.json')), false);
    await cli.one(['gen'], dir);
    const written = JSON.parse(
      fs.readFileSync(path.join(dir, 'src/assets/leyyo/types.json'), 'utf8'),
    ) as { types: Record<string, unknown> };
    testMatch.same(Object.keys(written.types), ['com.acme.orders.OrderDto']);
    await cli.one(['gen', '--check'], dir);
  });
});
