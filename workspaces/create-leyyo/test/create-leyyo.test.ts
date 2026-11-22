import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { create as scoped } from '@leyyo/create';
import { create } from 'create-leyyo';

describe('npm create leyyo', () => {
  test('[cli-t268] runs create of @leyyo/create', () => {
    assert.equal(create, scoped);
  });
});
