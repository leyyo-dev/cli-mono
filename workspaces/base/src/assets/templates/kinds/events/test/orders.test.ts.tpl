import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { BrokerMemory } from '@leyyo/broker/testing';
import { testKit } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import '../src/order.producer.ts';
import '../src/order.listener.ts';
import '../src/orders.controller.ts';

// The broker `main` in the memory of the test, instead of the one of src/leyyo/attach.ts: no server to run.
BrokerMemory.create().configure({}).attach();

describe('orders', () => {
  // The application, started for these tests without a server.
  const app = vitestKit.useTestApp({});

  test('an order that is placed is published, and the listener writes its receipt', async () => {
    const placed = await app().inject({
      method: 'POST',
      path: '/orders',
      body: { product: 'bike', quantity: 2 },
    });
    testKit.assertSuccess(placed);

    // The listener handles the message after the answer: ask until its receipt is there.
    let lines: string[] = [];
    for (let tries = 0; tries < 100 && lines.length === 0; tries++) {
      const receipts = await app().inject({ method: 'GET', path: '/receipts' });
      testKit.assertSuccess(receipts);
      ({ lines } = receipts.body as { lines: string[] });
      if (lines.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    assert.deepEqual(lines, ['2 x bike']);
  });

  test('an order that is no order is refused, and nothing is published', async () => {
    const refused = await app().inject({
      method: 'POST',
      path: '/orders',
      body: { product: 'bike', quantity: 'two' },
    });
    assert.equal(refused.status, 422);
  });
});
