import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { logger } from '@leyyo/core';
import { vitestKit } from '@leyyo/test/vitest';
import { create } from '@leyyo/create';

afterEach(() => {
  logger.$testReset();
});

describe('[1.1] npm create @leyyo', () => {
  it('[1.1.1] creates the monorepo with leyyo new', async () => {
    const dir = vitestKit.tempFolder({}).path;
    const code = await create(['sales', '--no-git', '--no-banner', '--core', '^4.1.44'], dir);
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(dir, 'sales-mono', 'workspaces', 'base', 'package.json'))).toBe(
      true,
    );
  });

  it('[1.1.2] a wrong name fails with exit code 1', async () => {
    const dir = vitestKit.tempFolder({}).path;
    expect(await create(['Not Valid'], dir)).toBe(1);
  });
});
