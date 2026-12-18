import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { handler } from '../src/handler.ts';

describe('handler', () => {
  test('the function answers an HTTP API event of GET /hello', async () => {
    // The event API Gateway sends for `GET /hello` (an HTTP API, payload 2.0).
    const result = await handler(
      {
        version: '2.0',
        rawPath: '/hello',
        rawQueryString: '',
        headers: {},
        requestContext: { requestId: 'request-1', http: { method: 'GET', sourceIp: '10.0.0.1' } },
      },
      { awsRequestId: 'invocation-1' },
    );
    assert.equal(result.statusCode, 200);
    assert.equal(JSON.parse(result.body), 'Hello from Leyyo!');
  });
});
