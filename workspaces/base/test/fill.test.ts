import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { logger } from '@leyyo/core';
import { cli } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
};

/** A package with one DTO whose fields are given. */
function makePackage(fields: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-fill-cli-'));
  write(path.join(dir, 'package.json'), { name: '@acme/orders', version: '1.0.0' });
  write(
    path.join(dir, 'src/order.dto.ts'),
    `import { Field } from '@leyyo/core';\nexport class OrderDto {\n${fields}\n}\n`,
  );
  return dir;
}

describe('[12.1] fill', () => {
  it('[12.1.1] --check and --dry-run write nothing; fill writes the types', async () => {
    const dir = makePackage('  @Field() totals!: Record<string, Array<number>>;');
    const file = path.join(dir, 'src/order.dto.ts');
    const before = fs.readFileSync(file, 'utf8');
    await expect(cli.one(['fill', '--check'], dir)).rejects.toMatchObject({
      code: 'leyyo.cli.fill.open',
    });
    await cli.one(['fill', '--dry-run'], dir);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    await cli.one(['fill'], dir);
    expect(fs.readFileSync(file, 'utf8')).toContain(
      "@Field('Record<string, Array<number>>') totals",
    );
    await cli.one(['fill', '--check'], dir);
  });

  it('[12.1.2] a type it cannot write fails the command', async () => {
    const dir = makePackage('  @Field() run!: () => void;');
    await expect(cli.one(['fill'], dir)).rejects.toMatchObject({ code: 'leyyo.cli.fill.open' });
  });
});
