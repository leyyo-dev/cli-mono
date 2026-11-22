import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger } from '@leyyo/core';
import { vitestKit } from '@leyyo/test/vitest';
import { create } from '@leyyo/create';

afterEach(() => {
  logger.$testReset();
});

describe('npm create @leyyo', () => {
  test('[cli-t269] creates the application, or with --mono the monorepo, with leyyo new', async () => {
    const dir = vitestKit.tempFolder({}).path;
    const code = await create(['sales', '--no-git', '--core', '^4.1.44'], dir);
    assert.equal(code, 0);
    assert.equal(fs.existsSync(path.join(dir, 'sales', 'src', 'main.ts')), true);
    const mono = await create(
      ['sales', '--mono', '--no-git', '--no-banner', '--core', '^4.1.44'],
      dir,
    );
    assert.equal(mono, 0);
    assert.equal(
      fs.existsSync(path.join(dir, 'sales-mono', 'workspaces', 'base', 'package.json')),
      true,
    );
  });

  test('[cli-t270] a wrong name fails with exit code 1', async () => {
    const dir = vitestKit.tempFolder({}).path;
    assert.equal(await create(['Not Valid'], dir), 1);
  });
});
