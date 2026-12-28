import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';

describe('package', () => {
  test('__TEST_ID__loads', async () => {
    assert.ok(await import('__SCOPE__/__NAME__'));
  });
});
