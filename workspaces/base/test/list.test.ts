import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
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
  const root = testKit.tempFolder({}).path;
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
    "@ErrorDef({ message: 'Locked', fqn: 'velo.orders.OrderLockedError' })\nexport class OrderLockedError extends ConflictError {}\n",
  );
  write(
    path.join(orders, 'src/config/orders.config.ts'),
    "@Config('velo.orders.OrdersConfig', { prefix: 'ORDERS' })\nexport class OrdersConfig { @Field('integer') size = 5; }\n",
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

describe('listings', () => {
  test('[cli-t855] list commands shows the @Command classes of the application, as a table and as JSON', async () => {
    const root = makeRepo();
    write(
      path.join(root, 'workspaces/orders/src/commands/import-orders.command.ts'),
      "import { Command } from '@leyyo/core';\n\n@Command({ name: 'import-orders', description: 'Imports orders' })\nexport class ImportOrdersCommand {\n  run(): void {}\n}\n",
    );
    const text = await printed(['list', 'command'], root);
    assert.ok(text.includes('package       command        description     options  handler'), text);
    assert.ok(
      text.includes('@acme/orders  import-orders  Imports orders           ImportOrdersCommand'),
      text,
    );
    testMatch.like(JSON.parse(await printed(['list', 'command', '--json'], root)), [
      { command: 'import-orders', handler: 'ImportOrdersCommand', options: '' },
    ]);
  });

  test('[cli-t196] list over the workspaces of a monorepo or one of them', async () => {
    const root = makeRepo();
    assert.ok(
      (await printed(['list', 'error'], root)).includes(
        '@acme/orders  OrderLockedError  ConflictError  Locked',
      ),
    );
    const json = JSON.parse(
      await printed(['list', 'error', '--json', '-w', 'orders'], root),
    ) as unknown[];
    testMatch.same(json, [
      {
        package: '@acme/orders',
        error: 'OrderLockedError',
        extends: 'ConflictError',
        message: 'Locked',
        fqn: 'velo.orders.OrderLockedError',
      },
    ]);
    assert.ok(
      (await printed(['list', 'route', '--md'], path.join(root, 'workspaces/orders'))).includes(
        '| @acme/orders | GET | /orders/:id | OrderApi.one |',
      ),
    );
    assert.ok((await printed(['list', 'config'], root)).includes('ORDERS_SIZE'));
    assert.ok((await printed(['list', 'error', '--deps'], root)).includes('OrderLockedError'));
  });

  test('[cli-t197] openapi comes with @leyyo/doc-openapi; a project without it is told to add it', async () => {
    const root = makeRepo();
    const error = await testTool.rejectionOf(cli.one(['openapi', '-w', 'orders'], root));
    testMatch.like(error, {
      code: 'leyyo.cli.contribution-missing',
      params: { package: '@leyyo/doc-openapi' },
    });
  });

  test('[cli-t198] an unknown word or workspace fails', async () => {
    const root = makeRepo();
    await assert.rejects(cli.one(['list', 'nothing'], root), { message: /list one of/ });
    await assert.rejects(cli.one(['list', 'error', '-w', 'nope'], root), { message: /nope/ });
  });

  test('[cli-t199] --help and -h print the help and never run the command', async () => {
    const root = makeRepo();
    assert.ok((await printed(['publish', '--help'], root)).includes('leyyo publish  '));
    assert.ok((await printed(['-h'], root)).includes('generate (g)  '));
    assert.equal(fs.existsSync(path.join(root, '.git')), false);
  });

  test('[cli-t200] an empty listing of an area says why on stderr, and succeeds', async () => {
    const root = makeRepo();
    const notes = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      assert.equal(await printed(['list', 'event', '--json'], root), '[]\n');
      assert.equal(
        String(notes.mock.calls[0]?.[0]),
        'list event: this project has none of @leyyo/broker, @leyyo/pubsub, @leyyo/mqtt; nothing to list\n',
      );
      notes.mockClear();
      write(path.join(root, 'workspaces/orders/package.json'), {
        name: '@acme/orders',
        version: '1.2.0',
        dependencies: { '@leyyo/broker': '^4.1.0' },
      });
      await printed(['list', 'event'], root);
      assert.equal(
        String(notes.mock.calls[0]?.[0]),
        'list event: @leyyo/broker is installed, but nothing of it is defined\n',
      );
      notes.mockClear();
      // A listing with rows, or a word of no area, has no note.
      await printed(['list', 'error'], root);
      assert.equal(notes.mock.calls.length, 0);
    } finally {
      notes.mockRestore();
    }
  });

  test('[cli-t1115] list alone counts the kinds; secret, tables, collections and topics read config, migrations, repositories and handlers', async () => {
    const root = makeRepo();
    const orders = path.join(root, 'workspaces/orders');
    write(
      path.join(orders, 'src/config/mail.config.ts'),
      "@Config('velo.orders.MailConfig', { prefix: 'MAIL' })\nexport class MailConfig {\n  @Field('integer') port = 25;\n  @Secret() @Field('string') password!: string;\n}\n",
    );
    write(
      path.join(orders, 'src/order.events.ts'),
      "@Listener()\nexport class OrderListener {\n  @OnEvent('orders.order-created') created(): void {}\n}\n@Producer()\nexport class OrderProducer {\n  @Emit('orders.order-created') created(): Promise<void> { return contract(); }\n  @Emit('orders.order-paid') paid(): Promise<void> { return contract(); }\n}\n",
    );
    write(
      path.join(orders, 'src/order.repository.ts'),
      "@Injectable()\nexport class OrderRepository extends CrudRepository<Order> {\n  constructor() { super(Order, { collection: 'orders', store: 'sales' }); }\n}\n",
    );
    const sql = 'src/assets/migrations/postgres/main';
    write(
      path.join(orders, sql, 'V001__orders.sql'),
      '-- CREATE TABLE never (id int);\nCREATE TABLE IF NOT EXISTS sales."orders" (id int);\nCREATE TABLE old_orders (id int);\n',
    );
    write(path.join(orders, sql, 'V002__drop.sql'), 'DROP TABLE old_orders;\n');
    const rows = async (...args: string[]): Promise<Record<string, string>[]> =>
      JSON.parse(await printed(['list', ...args, '--json'], root)) as Record<string, string>[];
    testMatch.like(await rows('table'), [
      { table: 'sales.orders', tech: 'postgres', connection: 'main' },
    ]);
    testMatch.like(await rows('secret'), [{ package: '@acme/orders', section: 'MailConfig' }]);
    testMatch.like(await rows('collection'), [
      { collection: 'orders', store: 'sales', repository: 'OrderRepository' },
    ]);
    const topics = async (...flags: string[]): Promise<(string | undefined)[]> =>
      (await rows('topic', ...flags)).map((r) => r['topic']);
    testMatch.same(await topics(), ['orders.order-created', 'orders.order-paid']);
    testMatch.same(await topics('--consumed'), ['orders.order-created']);
    testMatch.same(await topics('--produced'), ['orders.order-created', 'orders.order-paid']);
    const counts = Object.fromEntries<number>(
      (await rows()).map((r) => [r['kind'] ?? '', Number(r['count'])]),
    );
    testMatch.like(counts, { table: 1, secret: 1, collection: 1, topic: 2, error: 1 });
  });

  test('[cli-t201] a command a package declares runs its entry in the project, with the request', async () => {
    const root = makeRepo();
    const pkg = path.join(root, 'node_modules', '@acme', 'doc-tool');
    write(path.join(pkg, 'package.json'), {
      name: '@acme/doc-tool',
      leyyo: {
        cli: {
          entry: './cli.mjs',
          commands: {
            'doc-tool': {
              contract: 1,
              summary: 'Writes the request',
              options: { title: { summary: 'the title', value: 'text' } },
              shared: ['out', 'dry-run'],
            },
          },
        },
      },
    });
    write(
      path.join(pkg, 'cli.mjs'),
      "import fs from 'node:fs';\nfs.copyFileSync(process.argv[2], 'request.json');\n",
    );
    write(path.join(root, 'workspaces/orders/package.json'), {
      name: '@acme/orders',
      version: '1.2.0',
      description: 'Orders',
      devDependencies: { '@acme/doc-tool': '*' },
    });
    const help = await printed(['doc-tool', '--help', '-w', 'orders'], root);
    assert.equal(
      help,
      [
        'leyyo doc-tool  Writes the request',
        '',
        'Flags: --title, --out, --dry-run, -w, --workspace, --build',
        '',
        'Options',
        '  --title <text>  the title',
        '  --out <path>    the file or folder it writes to',
        '  --dry-run       shows what it would do; writes and sends nothing',
        '',
        'Brought by @acme/doc-tool.',
        '',
      ].join('\n'),
    );
    await cli.one(
      ['doc-tool', '--out', 'x.json', '--title=A=b', '--dry-run', '-w', 'orders'],
      root,
    );
    const request = JSON.parse(fs.readFileSync(path.join(root, 'request.json'), 'utf8')) as {
      command: string;
      words: string[];
      options: unknown;
      project: unknown;
      definitions: { kind: string; name: string; file: string }[];
    };
    assert.equal(request.command, 'doc-tool');
    testMatch.same(request.words, []);
    testMatch.same(request.options, { out: 'x.json', title: 'A=b', 'dry-run': true });
    const refusals = [
      [['--check'], 'leyyo.cli.unknown-flag'],
      [['--titel', 'x'], 'leyyo.cli.unknown-flag'],
      [['-dry-run'], 'leyyo.cli.unknown-flag'],
      [['--title'], 'leyyo.cli.option-value'],
      [['--title', '--dry-run'], 'leyyo.cli.option-value'],
      [['--dry-run=yes'], 'leyyo.cli.option-value'],
      [['now'], 'leyyo.cli.unexpected-word'],
    ] as const;
    for (const [args, code] of refusals) {
      await assert.rejects(
        cli.one(['doc-tool', '-w', 'orders', ...args], root),
        testMatch.error({ params: { $code: code } }),
      );
    }
    testMatch.same(request.project, {
      name: '@acme/orders',
      version: '1.2.0',
      description: 'Orders',
    });
    assert.ok(
      request.definitions.map((d) => `${d.kind} ${d.name}`).includes('error OrderLockedError'),
    );
  });

  test('[cli-t202] the request lives in node_modules/.cache/leyyo of the project, gone after the run; requests left a day ago are swept', async () => {
    const root = makeRepo();
    const pkg = path.join(root, 'node_modules', '@acme', 'doc-tool');
    write(path.join(pkg, 'package.json'), {
      name: '@acme/doc-tool',
      leyyo: {
        cli: { entry: './cli.mjs', commands: { 'doc-tool': { contract: 1, summary: 'x' } } },
      },
    });
    write(
      path.join(pkg, 'cli.mjs'),
      "import fs from 'node:fs';\nfs.writeFileSync('request-path.txt', process.argv[2]);\n",
    );
    write(path.join(root, 'package.json'), {
      name: 'acme-mono',
      private: true,
      workspaces: ['workspaces/orders', 'workspaces/docs'],
      devDependencies: { '@acme/doc-tool': '*' },
    });
    const cache = path.join(root, 'node_modules', '.cache', 'leyyo');
    const old = path.join(cache, 'cli-request-1-old.json');
    const fresh = path.join(cache, 'cli-request-2-new.json');
    write(old, '{}');
    write(fresh, '{}');
    const twoDaysAgo = Date.now() / 1000 - 2 * 24 * 60 * 60;
    fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
    await cli.one(['doc-tool'], root);
    const request = fs.readFileSync(path.join(root, 'request-path.txt'), 'utf8');
    assert.equal(path.dirname(request), cache);
    assert.match(path.basename(request), /^cli-request-\d+-[\w-]+\.json$/);
    testMatch.same(
      [request, old, fresh].map((f) => fs.existsSync(f)),
      [false, false, true],
    );
  });
});
