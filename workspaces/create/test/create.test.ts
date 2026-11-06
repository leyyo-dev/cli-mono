import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { logger } from '@leyyo/core';
import { create } from '@leyyo/create';

afterEach(() => {
  logger.$testReset();
});

describe('[1.1] npm create @leyyo', () => {
  it('[1.1.1] creates the monorepo with leyyo new', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-create-'));
    const code = await create(['sales', '--no-git', '--no-banner', '--core', '^4.1.44'], dir);
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(dir, 'sales-mono', 'workspaces', 'base', 'package.json'))).toBe(
      true,
    );
  });

  it('[1.1.2] a wrong name fails with exit code 1', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-create-'));
    expect(await create(['Not Valid'], dir)).toBe(1);
  });
});
