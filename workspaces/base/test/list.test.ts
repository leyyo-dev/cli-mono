import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@leyyo/core';
import { cli } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
  vi.restoreAllMocks();
});

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
};

/** A monorepo with an `orders` workspace (an error, a config section, a contract) and `docs` (no sources). */
function makeRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-list-'));
  write(path.join(root, 'package.json'), {
    name: 'acme-mono',
    private: true,
    workspaces: ['workspaces/orders', 'workspaces/docs'],
  });
  write(path.join(root, 'workspaces/docs/package.json'), { name: '@acme/docs' });
  const orders = path.join(root, 'workspaces/orders');
  write(path.join(orders, 'package.json'), { name: '@acme/orders', version: '1.2.0' });
  write(
    path.join(orders, 'src/errors/order-locked.error.ts'),
    "@ErrorDef({ message: 'Locked', fqn: 'acme.orders.OrderLockedError' })\nexport class OrderLockedError extends ConflictError {}\n",
  );
  write(
    path.join(orders, 'src/config/orders.config.ts'),
    "@Config('acme.orders.OrdersConfig', { prefix: 'ORDERS' })\nexport class OrdersConfig { @Field('integer') size = 5; }\n",
  );
  write(
    path.join(orders, 'src/order.api.ts'),
    "@HttpApi('/orders')\nexport class OrderApi {\n  @Get('/:id') one(): Promise<void> { return contract(); }\n}\n",
  );
  return root;
}

/** Runs a command and answers what it printed to stdout. */
async function printed(args: readonly string[], pwd: string): Promise<string> {
  const spy = vi.spyOn(process.stdout, 'write');
  await cli.one(args, pwd);
  const text = spy.mock.calls.map((c) => String(c[0])).join('');
  spy.mockRestore();
  return text;
}

describe('[10.1] listings', () => {
  it('[10.1.1] list, routes and config over the workspaces of a monorepo or one of them', async () => {
    const root = makeRepo();
    expect(await printed(['list', 'errors'], root)).toContain(
      '@acme/orders  OrderLockedError  ConflictError  Locked',
    );
    const json = JSON.parse(
      await printed(['list', 'errors', '--json', '-w', 'orders'], root),
    ) as unknown[];
    expect(json).toEqual([
      {
        package: '@acme/orders',
        error: 'OrderLockedError',
        extends: 'ConflictError',
        message: 'Locked',
        fqn: 'acme.orders.OrderLockedError',
      },
    ]);
    expect(await printed(['routes', '--md'], path.join(root, 'workspaces/orders'))).toContain(
      '| @acme/orders | GET | /orders/:id | OrderApi.one |',
    );
    expect(await printed(['config'], root)).toContain('ORDERS_SIZE');
    expect(await printed(['list', 'errors', '--deps'], root)).toContain('OrderLockedError');
  });

  it('[10.1.2] openapi writes the document of the contracts', async () => {
    const root = makeRepo();
    await cli.one(['openapi', '--out', 'api.json', '-w', 'orders'], root);
    const doc = JSON.parse(fs.readFileSync(path.join(root, 'api.json'), 'utf8')) as {
      info: unknown;
      paths: Record<string, unknown>;
    };
    expect(doc.info).toEqual({ title: '@acme/orders', version: '1.2.0' });
    expect(Object.keys(doc.paths)).toEqual(['/orders/{id}']);
    expect(JSON.parse(await printed(['openapi', '-w', 'orders'], root))).toMatchObject({
      openapi: '3.1.0',
    });
  });

  it('[10.1.3] an unknown word or workspace fails', async () => {
    const root = makeRepo();
    await expect(cli.one(['list', 'nothing'], root)).rejects.toThrow('List one of');
    await expect(cli.one(['list'], root)).rejects.toThrow('List one of');
    await expect(cli.one(['list', 'errors', '-w', 'nope'], root)).rejects.toThrow('nope');
  });

  it('[10.1.4] --help and -h print the description and never run the command', async () => {
    const root = makeRepo();
    expect(await printed(['publish', '--help'], root)).toContain('publish  ');
    expect(await printed(['-h'], root)).toContain('generate  ');
    expect(fs.existsSync(path.join(root, '.git'))).toBe(false);
  });

  it('[10.1.5] an empty listing of an area says why on stderr, and succeeds', async () => {
    const root = makeRepo();
    const notes = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(await printed(['list', 'events', '--json'], root)).toBe('[]\n');
      expect(String(notes.mock.calls[0]?.[0])).toBe(
        'list events: this project has none of @leyyo/broker, @leyyo/pubsub, @leyyo/mqtt; nothing to list\n',
      );
      notes.mockClear();
      write(path.join(root, 'workspaces/orders/package.json'), {
        name: '@acme/orders',
        version: '1.2.0',
        dependencies: { '@leyyo/broker': '^4.1.0' },
      });
      await printed(['list', 'events'], root);
      expect(String(notes.mock.calls[0]?.[0])).toBe(
        'list events: @leyyo/broker is installed, but nothing of it is defined\n',
      );
      notes.mockClear();
      // A listing with rows, or a word of no area, has no note.
      await printed(['list', 'errors'], root);
      expect(notes).not.toHaveBeenCalled();
    } finally {
      notes.mockRestore();
    }
  });
});
