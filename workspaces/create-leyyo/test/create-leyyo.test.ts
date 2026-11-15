import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { create as scoped } from '@leyyo/create';
import { create } from 'create-leyyo';

describe('[1.1] npm create leyyo', () => {
  test('[1.1.1] runs create of @leyyo/create', () => {
    assert.equal(create, scoped);
  });
});
