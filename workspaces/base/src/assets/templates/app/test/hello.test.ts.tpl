import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testKit } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import { HelloController } from '../src/hello.controller.ts';

describe('hello', () => {
  // The application, started for these tests without a server.
  const app = vitestKit.useTestApp({});

  test('GET /hello greets', async () => {
    const result = await app().call(HelloController, 'hello', undefined);
    testKit.assertSuccess(result);
    assert.equal(result.ok && result.body, 'Hello from Leyyo!');
  });
});
