import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError, logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { textCatalogFiles, TextFileVersionError } from '@leyyo/i18n';
// Everything from the sources: sendTexts is not exported, and a second copy of the package (its
// build, under `--mode dist`) would define the FQNs of its errors twice.
import { cli, CliCommandError, nodeShell } from '../src/index.ts';
import { FetchProvider } from '@leyyo/http-fetch';
import { sendTexts } from '../src/local/texts.ts';

afterEach(() => {
  logger.$testReset();
  vi.restoreAllMocks();
});

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
};

/** A monorepo with an `orders` workspace: two error classes, asset texts in en and tr. */
function makeRepo(): string {
  const root = testKit.tempFolder({}).path;
  write(path.join(root, 'package.json'), {
    name: 'acme-mono',
    private: true,
    workspaces: ['workspaces/orders'],
  });
  const orders = path.join(root, 'workspaces/orders');
  write(path.join(orders, 'package.json'), { name: '@acme/orders', version: '1.2.0' });
  write(
    path.join(orders, 'src/errors.ts'),
    [
      "@ErrorDef({ message: 'Order {{orderId}} is locked', fqn: 'velo.orders.OrderLockedError' })",
      'export class OrderLockedError extends ConflictError {}',
      "@ErrorDef({ message: 'Order {{orderId}} is gone', fqn: 'velo.orders.OrderGoneError' })",
      'export class OrderGoneError extends NotFoundError {}',
      '',
    ].join('\n'),
  );
  write(path.join(orders, 'src/assets/i18n/en.json'), {
    'velo.orders.error': { OrderLockedError: 'Order {{orderId}} is locked' },
    'velo.orders.OrderStatus': { open: 'Open', closed: 'Closed' },
    'velo.orders.Order': { meta: { name: 'Order' }, property: { total: 'Total' } },
  });
  write(path.join(orders, 'src/assets/i18n/tr.json'), {
    'velo.orders.error': { OrderLockedError: 'Sipariş {{orderId}} kilitli' },
    'velo.orders.OrderStatus': { open: 'Açık' },
  });
  return root;
}

const read = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('texts export', () => {
  test('[cli-t250] writes one file { version, name, type, data } per catalog, empty where no text is known', async () => {
    const root = makeRepo();
    await cli.one(['texts', 'export', '--languages', 'en,tr', '--out', 'out'], root);
    const out = path.join(root, 'out');
    testMatch.same(fs.readdirSync(out).sort(), [
      'velo.orders#errors.json',
      'velo.orders.Order#meta.json',
      'velo.orders.Order#properties.json',
      'velo.orders.OrderStatus.json',
    ]);
    testMatch.same(read(path.join(out, 'velo.orders#errors.json')), {
      version: textCatalogFiles.version,
      name: 'velo.orders#errors',
      type: 'errors',
      data: {
        OrderLockedError: { en: 'Order {{orderId}} is locked', tr: 'Sipariş {{orderId}} kilitli' },
        // No text in the assets: the default message of the class, the rest empty.
        OrderGoneError: { en: 'Order {{orderId}} is gone', tr: '' },
      },
    });
    testMatch.like(read(path.join(out, 'velo.orders.OrderStatus.json')), {
      type: 'enum',
      data: { open: { en: 'Open', tr: 'Açık' }, closed: { en: 'Closed', tr: '' } },
    });
    testMatch.like(read(path.join(out, 'velo.orders.Order#properties.json')), {
      type: 'properties',
      data: { total: { en: 'Total', tr: '' } },
    });
    testMatch.like(read(path.join(out, 'velo.orders.Order#meta.json')), { type: 'entity' });
  });

  test('[cli-t251] needs languages; texts takes export or send', async () => {
    const root = makeRepo();
    await assert.rejects(cli.one(['texts', 'export'], root), DeveloperError);
    await assert.rejects(cli.one(['texts', 'export', '--languages', 'EN!'], root), DeveloperError);
    await assert.rejects(cli.one(['texts', 'import'], root), DeveloperError);
    await assert.rejects(cli.one(['texts', 'send', 'out'], root), DeveloperError);
  });
});

describe('texts send', () => {
  const kept = new Map<string, unknown>();
  const auth: (string | undefined)[] = [];
  let server: http.Server;
  let url = '';

  beforeAll(async () => {
    // As the leyyo bin does: the engine calls the server through HttpClient of @leyyo/http.
    FetchProvider.create().attach();
    server = http.createServer((req, res) => {
      auth.push(req.headers.authorization);
      const name = decodeURIComponent((req.url ?? '').replace('/leyyo/i18n/catalogs/', ''));
      if (req.method === 'GET') {
        const found = kept.get(name);
        res.writeHead(found === undefined ? 404 : 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(found ?? {}));
        return;
      }
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const put = JSON.parse(body) as { type: string; values: unknown };
        kept.set(name, { name, type: put.type, values: put.values });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(kept.get(name)));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    url = `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  });

  test('[cli-t252] adds only what the server lacks, never overwriting a text', async () => {
    const root = makeRepo();
    await cli.one(['texts', 'export', '--languages', 'en,tr', '--out', 'out'], root);
    kept.set('velo.orders#errors', {
      name: 'velo.orders#errors',
      type: 'errors',
      values: { OrderLockedError: { en: 'Edited on the server' } },
    });
    vi.stubEnv('LEYYO_TEXT_SERVER_TOKEN', 'secret');
    await cli.one(['texts', 'send', 'out', '--url', `${url}/`], root);
    testMatch.same(kept.get('velo.orders#errors'), {
      name: 'velo.orders#errors',
      type: 'errors',
      values: {
        OrderLockedError: { en: 'Edited on the server', tr: 'Sipariş {{orderId}} kilitli' },
        OrderGoneError: { en: 'Order {{orderId}} is gone' },
      },
    });
    testMatch.like(kept.get('velo.orders.OrderStatus'), {
      values: { open: { en: 'Open', tr: 'Açık' }, closed: { en: 'Closed' } },
    });
    assert.equal(
      auth.every((a) => a === 'Bearer secret'),
      true,
    );
    // A second send finds everything there and writes nothing.
    const before = auth.length;
    await cli.one(['texts', 'send', path.join(root, 'out'), '--url', url], root);
    assert.equal(auth.length - before, 4);
    vi.unstubAllEnvs();
  });

  test('[cli-t253] a file of another version is refused', async () => {
    const root = makeRepo();
    write(path.join(root, 'old.json'), {
      version: '0.0',
      name: 'velo.orders#errors',
      type: 'errors',
      data: {},
    });
    await assert.rejects(
      cli.one(['texts', 'send', 'old.json', '--url', url], root),
      TextFileVersionError,
    );
  });

  test('[cli-t254] the token goes only over https or to this machine', async () => {
    const root = makeRepo();
    await cli.one(['texts', 'export', '--languages', 'en', '--out', 'out'], root);
    const before = auth.length;
    for (const target of ['http://texts.example.com', 'ftp://127.0.0.1', 'not a url']) {
      await assert.rejects(
        cli.one(['texts', 'send', 'out', '--url', target], root),
        testMatch.error({ params: { $code: 'leyyo.cli.texts.invalid-url' } }),
        target,
      );
    }
    assert.equal(auth.length, before);
  });

  test('[cli-t255] a server that does not answer ends the call after the timeout', async () => {
    const root = makeRepo();
    await cli.one(['texts', 'export', '--languages', 'en', '--out', 'out'], root);
    const silent = http.createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const address = silent.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const started = Date.now();
      await assert.rejects(
        sendTexts([path.join(root, 'out')], `http://127.0.0.1:${String(port)}`, {}, 100),
        CliCommandError,
      );
      assert.ok(Date.now() - started < 2_000);
    } finally {
      silent.closeAllConnections();
      await new Promise<void>((resolve) =>
        silent.close(() => {
          resolve();
        }),
      );
    }
  });

  test('[cli-t256] a command of the shell that hangs is ended after its timeout', () => {
    const started = Date.now();
    assert.throws(
      () =>
        nodeShell.capture(
          process.execPath,
          ['-e', 'setTimeout(() => {}, 10000)'],
          os.tmpdir(),
          200,
        ),
      CliCommandError,
    );
    assert.ok(Date.now() - started < 5_000);
  });

  test('[cli-t257] an error answer of the server fails the send with its status', async () => {
    const root = makeRepo();
    await cli.one(['texts', 'export', '--languages', 'en', '--out', 'out'], root);
    const broken = http.createServer((_req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>((resolve) => broken.listen(0, '127.0.0.1', resolve));
    const address = broken.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      await assert.rejects(
        sendTexts([path.join(root, 'out')], `http://127.0.0.1:${String(port)}`, {}, 2_000),
        (e: unknown) =>
          e instanceof CliCommandError && String(e.params['command']).endsWith('(500)'),
      );
    } finally {
      await new Promise<void>((resolve) =>
        broken.close(() => {
          resolve();
        }),
      );
    }
  });
});
