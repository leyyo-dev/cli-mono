import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { ClearProto, defineEndpoint, defineHost, lazyRecords } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { generateTypes, isolatedProblems, projectLayout } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `velo.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
    ...files,
  };
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
    ...Object.fromEntries(Object.entries(all).map(([f, c]) => [`src/${f}`, c])),
  }).path;
}

/** A job marked `@Lazy()` with the given options of `@Scheduler`. */
const job = (
  options: string,
  head = 'export class',
): string => `import { Fqn, Lazy } from '@leyyo/core';
import { BaseScheduler, Scheduler } from '@leyyo/scheduler';
import { FQN } from '../leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Scheduler(${options})
${head} ReportScheduler extends BaseScheduler {}
`;

const read = (dir: string): string =>
  fs.readFileSync(path.join(dir, projectLayout.paths.lazy), 'utf8');

describe('leyyo extract of @Lazy() classes', () => {
  test(
    '[cli-t513] writes a record per lazy class with its literal options, its hash and the import of its file',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'jobs/report.scheduler.ts': job(
          "{ pattern: '0 3 * * *', timeoutMs: 600_000, canOverlap: false }",
        ),
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.problems, []);
      assert.equal(result.lazy.isWritten, true);
      const data = { pattern: '0 3 * * *', timeoutMs: 600_000, canOverlap: false };
      testMatch.same(result.lazy.records, [
        {
          fqn: 'velo.sales.ReportScheduler',
          kind: 'scheduler',
          file: 'src/jobs/report.scheduler.ts',
          className: 'ReportScheduler',
          data,
          hash: lazyRecords.hashOf('scheduler', data),
        },
      ]);
      const text = read(dir);
      // The class only as a type: the module never imports its file at start.
      assert.ok(
        text.includes("import type { ReportScheduler } from '../../jobs/report.scheduler.ts';"),
      );
      assert.ok(text.includes("load: () => import('../../jobs/report.scheduler.ts'),"));
      assert.ok(
        text.includes(
          'export const reportSchedulerEntry: LazyEntry<ReportScheduler> = lazyRecords.register({',
        ),
      );
      assert.ok(text.includes(`hash: "${lazyRecords.hashOf('scheduler', data)}",`));

      // `--check`: up to date, then stale once the declaration changes; nothing is written.
      assert.equal(generateTypes(dir, []).lazy.isStale, false);
      fs.writeFileSync(
        path.join(dir, 'src/jobs/report.scheduler.ts'),
        job("{ pattern: '0 4 * * *', timeoutMs: 600_000, canOverlap: false }"),
      );
      const check = generateTypes(dir, []);
      assert.equal(check.lazy.isStale, true);
      assert.equal(check.lazy.isWritten, false);
      assert.equal(read(dir), text);
    },
  );

  test(
    '[cli-t514] a lazy class without an FQN, not exported, of no lazy area or with options that are not literal is a problem',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'a.ts': job("{ pattern: process.env['PATTERN'] ?? '0 3 * * *' }"),
        'b.ts': job("{ pattern: '0 3 * * *', isEnabled: () => true }").replace(
          'ReportScheduler',
          'SyncScheduler',
        ),
        'c.ts': job("{ pattern: '0 3 * * *' }", 'class').replace(
          'ReportScheduler',
          'HiddenScheduler',
        ),
        'd.ts': `import { Lazy } from '@leyyo/core';
@Lazy()
export class Loose {}
`,
        'e.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Fqn(FQN)
@Lazy()
export class OrderService {}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems.map((p) => p.class).sort(), [
        'HiddenScheduler',
        'Loose',
        'OrderService',
        'ReportScheduler',
        'SyncScheduler',
      ]);
      assert.ok(result.problems.length >= 5);
      testMatch.same(result.lazy.records, []);
      // Nothing to record and no module yet: nothing is written.
      assert.equal(result.lazy.isWritten, false);
      assert.equal(fs.existsSync(path.join(dir, projectLayout.paths.lazy)), false);
    },
  );

  test(
    '[cli-t515] a package without lazy classes keeps its module, empty; without one it gets none',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({ 'jobs/report.scheduler.ts': job("{ pattern: '0 3 * * *' }") });
      generateTypes(dir, [], { isWrite: true });
      fs.rmSync(path.join(dir, 'src/jobs/report.scheduler.ts'));
      const result = generateTypes(dir, [], { isWrite: true });
      assert.equal(result.lazy.isWritten, true);
      testMatch.same(result.lazy.records, []);
      assert.ok(read(dir).endsWith('export {};\n'));
      assert.equal(generateTypes(dir, []).lazy.isStale, false);

      const plain = makePackage({});
      const none = generateTypes(plain, [], { isWrite: true });
      assert.equal(none.lazy.isStale, false);
      assert.equal(fs.existsSync(path.join(plain, projectLayout.paths.lazy)), false);
    },
  );

  test(
    '[cli-t516] the module of a new application is the one leyyo extract writes for it',
    { timeout: 30_000 },
    () => {
      const template = fs.readFileSync(
        path.join(
          import.meta.dirname,
          '../../base/src/assets/templates/app/src/leyyo/gen/lazy.ts.tpl',
        ),
        'utf8',
      );
      const dir = makePackage({ 'leyyo/gen/lazy.ts': template });
      const result = generateTypes(dir, []);
      assert.equal(result.lazy.text, template);
      assert.equal(result.lazy.isStale, false);
      const main = fs.readFileSync(
        path.join(import.meta.dirname, '../../base/src/assets/templates/app/src/main.ts.tpl'),
        'utf8',
      );
      // Imported before the classes of the application, so a lazy one is never imported first.
      assert.ok(
        main.indexOf("import './leyyo/gen/lazy.ts';") <
          main.indexOf("import { attach } from './leyyo/attach.ts';"),
      );
    },
  );

  test(
    '[cli-t517] records a lazy listener with the options of @Listener and the topics of its @OnEvent methods, sorted',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'listeners/order.listener.ts': `import { Fqn, Input, Lazy } from '@leyyo/core';
import { Listener, OnEvent as On } from '@leyyo/broker';
import { FQN } from '../leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Listener({ purpose: 'billing', retries: 3 })
export class OrderListener {
  @On('orders.order-updated', { target: 'orders.order-paid', owner: 'payments' })
  @Input('string')
  async updated(data: string): Promise<void> {}

  @On('orders.order-created')
  async created(data: string): Promise<void> {}

  helper(): void {}
}
`,
        'listeners/audit.listener.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { Listener, OnEvent } from '@leyyo/broker';
import { FQN } from '../leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Listener()
export class AuditListener {
  @OnEvent('audit.entry-written')
  async written(): Promise<void> {}
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.problems, []);
      const order = {
        options: { purpose: 'billing', retries: 3 },
        methods: [
          { member: 'created', args: ['orders.order-created'] },
          {
            member: 'updated',
            args: ['orders.order-updated', { target: 'orders.order-paid', owner: 'payments' }],
          },
        ],
      };
      const audit = {
        options: {},
        methods: [{ member: 'written', args: ['audit.entry-written'] }],
      };
      testMatch.same(result.lazy.records, [
        {
          fqn: 'velo.sales.AuditListener',
          kind: 'listener',
          file: 'src/listeners/audit.listener.ts',
          className: 'AuditListener',
          data: audit,
          hash: lazyRecords.hashOf('listener', audit),
        },
        {
          fqn: 'velo.sales.OrderListener',
          kind: 'listener',
          file: 'src/listeners/order.listener.ts',
          className: 'OrderListener',
          data: order,
          hash: lazyRecords.hashOf('listener', order),
        },
      ]);
      const text = read(dir);
      assert.ok(text.includes(`  data: ${JSON.stringify(order)},`));
      assert.ok(text.includes("load: () => import('../../listeners/order.listener.ts'),"));

      // A new topic on a method makes the module stale.
      fs.writeFileSync(
        path.join(dir, 'src/listeners/audit.listener.ts'),
        fs
          .readFileSync(path.join(dir, 'src/listeners/audit.listener.ts'), 'utf8')
          .replace("'audit.entry-written'", "'audit.entry-written', 'audit.entry-removed'"),
      );
      assert.equal(generateTypes(dir, []).lazy.isStale, true);
    },
  );

  test(
    '[cli-t518] a lazy listener with a topic or options that are not literal, or without an @OnEvent method, is a problem',
    { timeout: 30_000 },
    () => {
      const listener = (name: string, options: string, methods: string): string =>
        `import { Fqn, Lazy } from '@leyyo/core';
import { Listener, OnEvent } from '@leyyo/broker';
import { OrderCreated } from '@acme/orders-types';
import { FQN } from './leyyo/namespace.ts';

const TOPIC = 'orders.order-created';

@Fqn(FQN)
@Lazy()
@Listener(${options})
export class ${name} {
${methods}
}
`;
      const dir = makePackage({
        'a.ts': listener(
          'PolicyListener',
          '',
          '  @OnEvent(OrderCreated)\n  async created(): Promise<void> {}',
        ),
        'b.ts': listener(
          'ConstantListener',
          '',
          '  @OnEvent(TOPIC)\n  async created(): Promise<void> {}',
        ),
        'c.ts': listener(
          'OptionsListener',
          '{ purpose: TOPIC }',
          "  @OnEvent('orders.order-created')\n  async created(): Promise<void> {}",
        ),
        'd.ts': listener('EmptyListener', '', '  created(): void {}'),
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems.map((p) => p.class).sort(), [
        'ConstantListener',
        'EmptyListener',
        'OptionsListener',
        'PolicyListener',
      ]);
      assert.ok(
        result.lazy.problems
          .find((p) => p.class === 'EmptyListener')
          ?.message.includes('has no @OnEvent method'),
      );
      testMatch.same(result.lazy.records, []);
    },
  );

  test(
    '[cli-t519] records lazy workers, subscribers, MQTT subscribers, WebSocket controllers and GraphQL resolvers with the arguments of their method decorators as written',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'report.worker.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { OnJob, Worker } from '@leyyo/queue';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Worker({ connection: 'reports' })
export class ReportWorker {
  @OnJob('reports.build-report', { concurrency: 2 })
  async build(): Promise<void> {}

  @OnJob('reports.send-report', undefined)
  async send(): Promise<void> {}
}
`,
        'cache.subscriber.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { OnChannel, Subscriber } from '@leyyo/pubsub';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Subscriber()
export class CacheSubscriber {
  @OnChannel('caches.entry-changed', 'caches.entry-removed')
  async changed(): Promise<void> {}
}
`,
        'report.socket.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { OnMessage, WsController } from '@leyyo/websocket';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@WsController()
export class ReportSocket {
  @OnMessage('reports.build')
  async build(): Promise<void> {}
}
`,
        'report.resolver.ts': `import { Fqn, Input, Lazy, Output } from '@leyyo/core';
import { GraphqlMutation, GraphqlQuery, GraphqlResolver } from '@leyyo/graphql';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@GraphqlResolver()
export class ReportResolver {
  @GraphqlQuery('reports')
  @Input('velo.sales.ReportFilterDto')
  @Output('velo.sales.ReportDto[]')
  async list(): Promise<unknown[]> {
    return [];
  }

  @GraphqlMutation()
  async drop(): Promise<void> {}

  helper(): void {}
}
`,
        'telemetry.subscriber.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { MqttSubscriber, OnTopic } from '@leyyo/mqtt';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@MqttSubscriber({ mqtt: 'devices' })
export class TelemetrySubscriber {
  @OnTopic(['devices/+/status', 'gateways/+/status'])
  async status(): Promise<void> {}

  @OnTopic('devices/+/telemetry', { qos: 1, group: 'telemetry-writer' })
  async received(): Promise<void> {}
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.problems, []);
      const worker = {
        options: { connection: 'reports' },
        methods: [
          { member: 'build', args: ['reports.build-report', { concurrency: 2 }] },
          // A trailing undefined is left out, as the queue leaves it out of the loaded class.
          { member: 'send', args: ['reports.send-report'] },
        ],
      };
      const socket = {
        options: {},
        methods: [{ member: 'build', args: ['reports.build'] }],
      };
      // Several method decorators: each method names its own.
      const resolver = {
        options: {},
        methods: [
          { member: 'drop', decorator: 'GraphqlMutation', args: [] },
          { member: 'list', decorator: 'GraphqlQuery', args: ['reports'] },
          { member: 'list', decorator: 'Input', args: ['velo.sales.ReportFilterDto'] },
          { member: 'list', decorator: 'Output', args: ['velo.sales.ReportDto[]'] },
        ],
      };
      const subscriber = {
        options: {},
        methods: [{ member: 'changed', args: ['caches.entry-changed', 'caches.entry-removed'] }],
      };
      const mqtt = {
        options: { mqtt: 'devices' },
        methods: [
          {
            member: 'received',
            args: ['devices/+/telemetry', { qos: 1, group: 'telemetry-writer' }],
          },
          { member: 'status', args: [['devices/+/status', 'gateways/+/status']] },
        ],
      };
      testMatch.same(
        result.lazy.records.map((r) => [r.fqn, r.kind, r.data, r.hash]),
        [
          [
            'velo.sales.CacheSubscriber',
            'subscriber',
            subscriber,
            lazyRecords.hashOf('subscriber', subscriber),
          ],
          [
            'velo.sales.ReportResolver',
            'resolver',
            resolver,
            lazyRecords.hashOf('resolver', resolver),
          ],
          [
            'velo.sales.ReportSocket',
            'ws-controller',
            socket,
            lazyRecords.hashOf('ws-controller', socket),
          ],
          ['velo.sales.ReportWorker', 'worker', worker, lazyRecords.hashOf('worker', worker)],
          [
            'velo.sales.TelemetrySubscriber',
            'mqtt-subscriber',
            mqtt,
            lazyRecords.hashOf('mqtt-subscriber', mqtt),
          ],
        ],
      );
      assert.ok(read(dir).includes("load: () => import('../../telemetry.subscriber.ts'),"));
    },
  );

  test(
    '[cli-t520] a lazy worker or subscriber with a queue, channel or filter that is not literal, or without a method of its area, is a problem',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'a.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { OnJob, Worker } from '@leyyo/queue';
import { FQN } from './leyyo/namespace.ts';

const QUEUE = 'reports.build-report';

@Fqn(FQN)
@Lazy()
@Worker()
export class ConstantWorker {
  @OnJob(QUEUE)
  async build(): Promise<void> {}
}
`,
        'b.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { OnChannel, Subscriber } from '@leyyo/pubsub';
import { EntryChanged } from '@acme/caches-types';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Subscriber()
export class PolicySubscriber {
  @OnChannel(EntryChanged)
  async changed(): Promise<void> {}
}
`,
        'c.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { MqttSubscriber } from '@leyyo/mqtt';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@MqttSubscriber()
export class EmptySubscriber {
  received(): void {}
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems.map((p) => p.class).sort(), [
        'ConstantWorker',
        'EmptySubscriber',
        'PolicySubscriber',
      ]);
      assert.ok(
        result.lazy.problems
          .find((p) => p.class === 'EmptySubscriber')
          ?.message.includes('has no @OnTopic method'),
      );
      testMatch.same(result.lazy.records, []);
    },
  );
  test(
    '[cli-t522] records a lazy controller with the routes of its contract and its own, each with its version, event stream and upload storage',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'orders/orders.api.ts': `import { Fqn } from '@leyyo/core';
import { contract, EventStream, Get, HttpApi, Post, Version } from '@leyyo/common-http';
import { FQN } from '../leyyo/namespace.ts';

@Fqn(FQN)
@HttpApi('/orders')
export class OrderApi {
  @Get('/:orderId')
  one(): Promise<unknown> {
    return contract();
  }

  @Get('/:orderId')
  @Version(2)
  oneV2(): Promise<unknown> {
    return contract();
  }

  @Post()
  create(): Promise<unknown> {
    return contract();
  }

  @Get('/changes')
  @EventStream({ id: 'seq' })
  changes(): AsyncIterable<unknown> {
    return contract();
  }
}
`,
        'orders/orders.controller.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { Controller, UploadStorage } from '@leyyo/server';
import { OrderApi } from './orders.api.ts';
import { FQN } from '../leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Controller()
@UploadStorage('temp')
export class OrderController extends OrderApi {
  override one(): Promise<unknown> {
    return Promise.resolve({});
  }
}
`,
        'reports.controller.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { Delete, Get as Read } from '@leyyo/common-http';
import { Controller, UploadStorage } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Controller({ path: 'reports/', isCaseInsensitive: true })
export class ReportController {
  @Read()
  list(): void {}

  @Delete('/:reportId/')
  @UploadStorage({ spillBytes: 1024 })
  remove(): void {}
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems, []);
      const order = {
        options: {},
        routes: [
          {
            member: 'changes',
            method: 'GET',
            path: '/orders/changes',
            version: 1,
            isEventStream: true,
            uploadStorage: 'temp',
          },
          { member: 'create', method: 'POST', path: '/orders', version: 1, uploadStorage: 'temp' },
          {
            member: 'one',
            method: 'GET',
            path: '/orders/:orderId',
            version: 1,
            uploadStorage: 'temp',
          },
          {
            member: 'oneV2',
            method: 'GET',
            path: '/orders/:orderId',
            version: 2,
            uploadStorage: 'temp',
          },
        ],
      };
      const report = {
        options: { path: 'reports/', isCaseInsensitive: true },
        routes: [
          { member: 'list', method: 'GET', path: '/reports', version: 1 },
          {
            member: 'remove',
            method: 'DELETE',
            path: '/reports/:reportId',
            version: 1,
            uploadStorage: { spillBytes: 1024 },
          },
        ],
      };
      testMatch.same(result.lazy.records, [
        {
          fqn: 'velo.sales.OrderController',
          kind: 'controller',
          file: 'src/orders/orders.controller.ts',
          className: 'OrderController',
          data: order,
          hash: lazyRecords.hashOf('controller', order),
        },
        {
          fqn: 'velo.sales.ReportController',
          kind: 'controller',
          file: 'src/reports.controller.ts',
          className: 'ReportController',
          data: report,
          hash: lazyRecords.hashOf('controller', report),
        },
      ]);
      const text = read(dir);
      assert.ok(text.includes("load: () => import('../../orders/orders.controller.ts'),"));
      assert.ok(
        text.includes(
          'export const orderControllerEntry: LazyEntry<OrderController> = lazyRecords.register({',
        ),
      );

      // A route changed on the contract makes the module stale.
      const api = path.join(dir, 'src/orders/orders.api.ts');
      fs.writeFileSync(api, fs.readFileSync(api, 'utf8').replace("'/changes'", "'/events'"));
      assert.equal(generateTypes(dir, []).lazy.isStale, true);
    },
  );

  test(
    '[cli-t523] a lazy controller with a path that is not literal, a contract outside the package, no route or a route another controller serves is a problem',
    { timeout: 30_000 },
    () => {
      const controller = (name: string, head: string, body: string, extra = ''): string =>
        `import { Fqn, Lazy } from '@leyyo/core';
import { Get, Post } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { OrderApi } from '@acme/orders-types';
import { FQN } from './leyyo/namespace.ts';
${extra}
@Fqn(FQN)
@Lazy()
@Controller(${head})
export class ${name} {
${body}
}
`;
      const dir = makePackage({
        'a.ts': controller(
          'ConfigController',
          '{ path: () => process.env.BASE ?? "/x" }',
          "  @Get('/a')\n  a(): void {}",
        ),
        'b.ts': controller('ForeignController', '', '').replace(
          'export class ForeignController {',
          'export class ForeignController extends OrderApi {',
        ),
        'c.ts': controller(
          'ConstantController',
          "{ path: '/c' }",
          '  @Get(SUB)\n  c(): void {}',
          "const SUB = '/sub';",
        ),
        'd.ts': controller('EmptyController', "{ path: '/d' }", '  d(): void {}'),
        'e.ts': controller(
          'TwiceController',
          "{ path: '/shared' }",
          "  @Get('/:id')\n  one(): void {}\n\n  @Post()\n  create(): void {}",
        ),
        'f.ts': `import { Fqn } from '@leyyo/core';
import { Get, Post } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Controller({ path: '/shared' })
export class SharedController {
  @Get('/:sharedId')
  one(): void {}

  @Post('/')
  create(): void {}

  @Get('/other')
  other(): void {}
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(
        result.lazy.problems
          .map((p) => `${p.class}${p.member === undefined ? '' : `.${p.member}`}`)
          .sort(),
        [
          'ConfigController',
          'ConstantController',
          'EmptyController',
          'ForeignController',
          'TwiceController.create',
          'TwiceController.one',
        ],
      );
      const messageOf = (member: string): string =>
        result.lazy.problems.find((p) => p.member === member)?.message ?? '';
      assert.ok(
        messageOf('create').includes(
          'is served by both SharedController.create and TwiceController.create',
        ),
      );
      assert.ok(messageOf('one').includes('take the same requests'));
      assert.ok(
        result.lazy.problems
          .find((p) => p.class === 'ForeignController')
          ?.message.includes('extends OrderApi, which is no class of the package'),
      );
      // A conflict is reported; its record is still written, the server closes the second route.
      testMatch.same(
        result.lazy.records.map((r) => r.className),
        ['TwiceController'],
      );
    },
  );

  test(
    '[cli-t524] writes beside the import of each file its URL, which resolves to the file of the class',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({ 'jobs/report.scheduler.ts': job("{ pattern: '0 3 * * *' }") });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.problems, []);
      const text = read(dir);
      const line = "  url: new URL('../../jobs/report.scheduler.ts', import.meta.url).href,";
      assert.ok(
        text.includes(`  load: () => import('../../jobs/report.scheduler.ts'),\n${line}\n});`),
      );
      // The module's own URL, as import.meta.url gives it, joined as the generated line joins it.
      const url = new URL(
        '../../jobs/report.scheduler.ts',
        pathToFileURL(path.join(dir, projectLayout.paths.lazy)),
      );
      assert.equal(fileURLToPath(url), path.join(dir, 'src/jobs/report.scheduler.ts'));
      assert.ok(fs.existsSync(url));
      assert.ok(!text.includes('isolated'));
    },
  );

  test(
    '[cli-t525] marks the record of a class of @Isolated() isolated, and a change of the mark makes the module stale',
    { timeout: 30_000 },
    () => {
      const isolatedJob = job("{ pattern: '0 3 * * *' }")
        .replace(
          "import { Fqn, Lazy } from '@leyyo/core';",
          "import { Fqn, Isolated, Lazy } from '@leyyo/core';",
        )
        .replace('@Lazy()', '@Lazy()\n@Isolated()');
      const dir = makePackage({
        'jobs/report.scheduler.ts': isolatedJob,
        'jobs/sync.scheduler.ts': job("{ pattern: '0 4 * * *' }").replace(
          'ReportScheduler',
          'SyncScheduler',
        ),
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.problems, []);
      testMatch.same(
        result.lazy.records.map((r) => [r.className, r.isolated]),
        [
          ['ReportScheduler', true],
          ['SyncScheduler', undefined],
        ],
      );
      const text = read(dir);
      assert.ok(
        text.includes(
          "  url: new URL('../../jobs/report.scheduler.ts', import.meta.url).href,\n  isolated: true,\n});",
        ),
      );
      assert.equal(text.match(/isolated: true/g)?.length, 1);
      fs.writeFileSync(
        path.join(dir, 'src/jobs/report.scheduler.ts'),
        job("{ pattern: '0 3 * * *' }"),
      );
      assert.equal(generateTypes(dir, []).lazy.isStale, true);
    },
  );
  test(
    '[cli-t527] @Isolated() on a job or a queue worker without @Lazy() is a problem; a lazy listener of @Isolated() is marked isolated (common-1682)',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'billing.listener.ts': `import { Fqn, Isolated, Lazy } from '@leyyo/core';
import { Listener, OnEvent } from '@leyyo/broker';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Isolated()
@Listener({ purpose: 'billing' })
export class BillingListener {
  @OnEvent('orders.order-created')
  created(): Promise<void> {
    return Promise.resolve();
  }
}
`,
        'mail.worker.ts': `import { Fqn, Isolated } from '@leyyo/core';
import { OnJob, Worker } from '@leyyo/queue';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Isolated()
@Worker()
export class MailWorker {
  @OnJob('emails.send-receipt')
  send(): Promise<void> {
    return Promise.resolve();
  }
}
`,
        'jobs/report.scheduler.ts': job("{ pattern: '0 3 * * *' }")
          .replace(
            "import { Fqn, Lazy } from '@leyyo/core';",
            "import { Fqn, Isolated } from '@leyyo/core';",
          )
          .replace('@Lazy()', '@Isolated()'),
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(
        result.lazy.problems
          .map((p) => [p.class, p.message.split(';')[0]])
          .sort(([a], [b]) => String(a).localeCompare(String(b), 'en')),
        [
          [
            'MailWorker',
            '@Isolated() MailWorker runs in a worker only with @Lazy(): the worker imports its file by the URL of its lazy record',
          ],
          [
            'ReportScheduler',
            '@Isolated() ReportScheduler runs in a worker only with @Lazy(): the worker imports its file by the URL of its lazy record',
          ],
        ],
      );
      testMatch.same(
        result.lazy.records.map((r) => [r.className, r.isolated]),
        [['BillingListener', true]],
      );
      assert.equal(read(dir).match(/isolated: true/g)?.length, 1);
    },
  );

  test(
    '[cli-t659] marks the records of a controller and a queue worker of @Lazy() @Isolated() isolated',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'report.controller.ts': `import { Fqn, Isolated, Lazy } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Isolated()
@Controller({ path: '/reports' })
export class ReportController {
  @Get('/:id')
  one(): string {
    return 'report';
  }
}
`,
        'report.worker.ts': `import { Fqn, Isolated, Lazy } from '@leyyo/core';
import { OnJob, Worker } from '@leyyo/queue';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Isolated()
@Worker()
export class ReportWorker {
  @OnJob('reports.build-report')
  build(): Promise<void> {
    return Promise.resolve();
  }
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems, []);
      testMatch.same(
        result.lazy.records.map((r) => [r.className, r.kind, r.isolated]),
        [
          ['ReportController', 'controller', true],
          ['ReportWorker', 'worker', true],
        ],
      );
      assert.equal(read(dir).match(/isolated: true/g)?.length, 2);
      // No class of @Isolated() without an area: no module of handles.
      assert.equal(fs.existsSync(path.join(dir, projectLayout.paths.isolated)), false);
    },
  );

  test(
    '[cli-t667] writes how the main thread authenticates each route of an isolated controller, from @Authenticate, @LoadPermissions and @Public',
    { timeout: 30_000 },
    () => {
      const controller = (
        name: string,
        isolated: string,
      ): string => `import { Fqn, Isolated, Lazy } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Authenticate, LoadPermissions, Public } from '@leyyo/security';
import { Controller } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
${isolated}
@Authenticate()
@LoadPermissions()
@Controller({ path: '/${name}' })
export class ${name[0]?.toUpperCase() ?? ''}${name.slice(1)}Controller {
  @Get('/one')
  one(): string {
    return 'one';
  }

  @Get('/open')
  @Public()
  open(): string {
    return 'open';
  }

  @Get('/keys')
  @Authenticate('jwt', 'api-key')
  keys(): string {
    return 'keys';
  }
}
`;
      const dir = makePackage({
        'report.controller.ts': controller('report', '@Isolated()'),
        'plain.controller.ts': controller('plain', ''),
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems, []);
      const routes = (className: string): unknown =>
        (
          result.lazy.records.find((r) => r.className === className)?.data as {
            routes: { member: string; security?: unknown }[];
          }
        ).routes.map((r) => [r.member, r.security]);
      testMatch.same(routes('ReportController'), [
        ['keys', { authenticate: ['jwt', 'api-key'], loadPermissions: true }],
        ['one', { authenticate: [], loadPermissions: true }],
        ['open', { opens: 'method' }],
      ]);
      // A controller that is not isolated keeps its record as it was.
      testMatch.same(routes('PlainController'), [
        ['keys', undefined],
        ['one', undefined],
        ['open', undefined],
      ]);
    },
  );

  test(
    '[cli-t668] marks a lazy pub/sub subscriber and an MQTT subscriber of @Isolated() isolated (common-1682)',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'chat.subscriber.ts': `import { Fqn, Isolated, Lazy } from '@leyyo/core';
import { OnChannel, Subscriber } from '@leyyo/pubsub';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Isolated()
@Subscriber()
export class ChatSubscriber {
  @OnChannel('chat.message-posted')
  posted(): Promise<void> {
    return Promise.resolve();
  }
}
`,
        'telemetry.subscriber.ts': `import { Fqn, Isolated, Lazy } from '@leyyo/core';
import { MqttSubscriber, OnTopic } from '@leyyo/mqtt';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Isolated()
@MqttSubscriber()
export class TelemetrySubscriber {
  @OnTopic('devices/+/telemetry')
  read(): Promise<void> {
    return Promise.resolve();
  }
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems, []);
      testMatch.same(
        result.lazy.records.map((r) => [r.className, r.kind, r.isolated]),
        [
          ['ChatSubscriber', 'subscriber', true],
          ['TelemetrySubscriber', 'mqtt-subscriber', true],
        ],
      );
    },
  );

  test(
    '[cli-t669] isolatedProblems names the problems of the @Isolated() classes without generating anything',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'plain.task.ts': `import { Isolated } from '@leyyo/core';

@Isolated()
export class PlainTask {}
`,
        'report.task.ts': `import { Fqn, Isolated } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Isolated()
export class ReportTask {}
`,
      });
      testMatch.same(
        isolatedProblems(dir).map((p) => [p.class, p.message.split(';')[0]]),
        [['PlainTask', '@Isolated() PlainTask has no FQN']],
      );
      assert.equal(fs.existsSync(path.join(dir, projectLayout.paths.isolated)), false);
    },
  );

  test(
    '[cli-t660] an @EventStream route of an isolated controller is a problem; the record is left out',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'feed.controller.ts': `import { Fqn, Isolated, Lazy } from '@leyyo/core';
import { EventStream, Get } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Isolated()
@Controller({ path: '/feed' })
export class FeedController {
  @Get()
  @EventStream()
  async *watch(): AsyncIterable<string> {
    yield 'tick';
  }
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(
        result.lazy.problems.map((p) => [p.class, p.message.split(';')[0]]),
        [['FeedController', '@Isolated() FeedController serves GET /feed as an @EventStream']],
      );
      testMatch.same(result.lazy.records, []);
    },
  );

  test(
    '[cli-t661] writes a typed handle of every class of @Isolated() that no area runs, so a caller types no FQN or URL',
    { timeout: 30_000 },
    () => {
      const task = (name: string): string => `import { Fqn, Isolated } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

@Fqn(FQN)
@Isolated()
export class ${name} {
  bikes(): string {
    return 'bikes';
  }
}
`;
      const dir = makePackage({
        'isolated/admin.task.ts': task('AdminTask'),
        'isolated/reports.task.ts': task('ReportsTask'),
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems, []);
      testMatch.same(
        result.lazy.handles.map((h) => [h.className, h.fqn, h.file]),
        [
          ['AdminTask', 'velo.sales.AdminTask', 'src/isolated/admin.task.ts'],
          ['ReportsTask', 'velo.sales.ReportsTask', 'src/isolated/reports.task.ts'],
        ],
      );
      const text = fs.readFileSync(path.join(dir, projectLayout.paths.isolated), 'utf8');
      assert.ok(text.includes("import { isolated, type IsolatedEntry } from '@leyyo/core';"));
      assert.ok(text.includes("import type { AdminTask } from '../../isolated/admin.task.ts';"));
      assert.ok(
        text.includes(
          [
            'export const adminTaskEntry: IsolatedEntry<AdminTask> = isolated.entry<AdminTask>(',
            '  "velo.sales.AdminTask",',
            "  new URL('../../isolated/admin.task.ts', import.meta.url),",
            ');',
          ].join('\n'),
        ),
      );
      // The URL resolves to the file of the class.
      const url = new URL(
        '../../isolated/admin.task.ts',
        pathToFileURL(path.join(dir, projectLayout.paths.isolated)),
      );
      assert.ok(fs.existsSync(url));
      assert.equal(generateTypes(dir, []).lazy.isStale, false);
      // A handle that is gone makes the module stale; the module stays, empty.
      fs.rmSync(path.join(dir, 'src/isolated/reports.task.ts'));
      fs.rmSync(path.join(dir, 'src/isolated/admin.task.ts'));
      assert.equal(generateTypes(dir, []).lazy.isStale, true);
      generateTypes(dir, [], { isWrite: true });
      assert.ok(
        fs
          .readFileSync(path.join(dir, projectLayout.paths.isolated), 'utf8')
          .endsWith('export {};\n'),
      );
    },
  );

  test(
    '[cli-t703] the handle of a class of @Isolated() takes the FQN of a sub-namespace (cli-698)',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'parts.ts': `import { FQN } from './leyyo/namespace.ts';
export const BILLING = FQN.sub('billing');
`,
        'isolated/invoice.task.ts': `import { Fqn, Isolated } from '@leyyo/core';
import { BILLING } from '../parts.ts';

@Fqn(BILLING.sub('jobs'))
@Isolated()
export class InvoiceTask {
  run(): string {
    return 'invoices';
  }
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems, []);
      testMatch.same(
        result.lazy.handles.map((h) => h.fqn),
        ['velo.sales.billing.jobs.InvoiceTask'],
      );
    },
  );

  test(
    '[cli-t662] a class of @Isolated() without an FQN, or not exported, gets no handle and is a problem',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'plain.task.ts': `import { Isolated } from '@leyyo/core';

@Isolated()
export class PlainTask {}
`,
        'hidden.task.ts': `import { Fqn, Isolated } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Isolated()
class HiddenTask {}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems.map((p) => [p.class, p.message.split(';')[0]]).sort(), [
        ['HiddenTask', '@Isolated() HiddenTask is not exported'],
        ['PlainTask', '@Isolated() PlainTask has no FQN'],
      ]);
      testMatch.same(result.lazy.handles, []);
      assert.equal(fs.existsSync(path.join(dir, projectLayout.paths.isolated)), false);
    },
  );

  test(
    '[cli-t558] a lazy listener records the @OnEvent methods of the classes of the package it extends, as the core reads the loaded class; a base outside the package is a problem',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'listeners/audit.base.ts': `import { OnEvent } from '@leyyo/broker';

export abstract class AuditBase {
  @OnEvent('audit.entry-written')
  async written(): Promise<void> {}

  @OnEvent('audit.entry-removed')
  async removed(): Promise<void> {}

  @OnEvent('audit.entry-kept')
  async kept(): Promise<void> {}
}
`,
        'listeners/audit.listener.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { Listener, OnEvent } from '@leyyo/broker';
import { FQN } from '../leyyo/namespace.ts';
import { AuditBase } from './audit.base.ts';

@Fqn(FQN)
@Lazy()
@Listener({ purpose: 'audit' })
export class AuditListener extends AuditBase {
  @OnEvent('audit.entry-replaced')
  override async removed(): Promise<void> {}

  override async kept(): Promise<void> {}

  @OnEvent('audit.entry-read')
  async read(): Promise<void> {}
}
`,
        'listeners/remote.listener.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { Listener, OnEvent } from '@leyyo/broker';
import { EventsBase } from '@acme/events';
import { FQN } from '../leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Listener()
export class RemoteListener extends EventsBase {
  @OnEvent('remote.entry-written')
  async written(): Promise<void> {}
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(
        result.lazy.problems.map((p) => p.class),
        ['RemoteListener'],
      );
      assert.match(
        result.lazy.problems[0]?.message ?? '',
        /extends EventsBase, which is no class of the package/,
      );
      const [record] = result.lazy.records;
      assert.equal(record?.className, 'AuditListener');
      assert.equal(result.lazy.records.length, 1);

      // The same classes loaded: the registry of the core gives the same data, so the record
      // is never reported stale (leyyo.core.lazy.stale.record) for an inherited handler.
      const hostDef = defineHost<{ purpose?: string } | undefined>({
        fqn: 'unit-test.cli-lazy.Listener',
        context: 'event',
      });
      const onDef = defineEndpoint<readonly string[]>({
        fqn: 'unit-test.cli-lazy.OnEvent',
        context: 'event',
      });
      const Listener = hostDef.factory((options?: { purpose?: string }) =>
        hostDef.decorate(options),
      );
      const OnEvent = onDef.factory((topic: string, ...more: string[]) =>
        onDef.decorate([topic, ...more]),
      );
      abstract class AuditBase {
        @OnEvent('audit.entry-written')
        written(): string {
          return 'written';
        }
        @OnEvent('audit.entry-removed')
        removed(): string {
          return 'removed';
        }
        @OnEvent('audit.entry-kept')
        kept(): string {
          return 'kept';
        }
      }
      @Listener({ purpose: 'audit' })
      class AuditListener extends AuditBase {
        @OnEvent('audit.entry-replaced')
        override removed(): string {
          return 'replaced';
        }
        override kept(): string {
          return 'kept again';
        }
        @OnEvent('audit.entry-read')
        read(): string {
          return 'read';
        }
      }
      const loaded = lazyRecords.hostDataOf(AuditListener, { host: Listener, method: OnEvent });
      testMatch.same(record.data, {
        options: { purpose: 'audit' },
        methods: [
          { member: 'kept', args: ['audit.entry-kept'] },
          { member: 'read', args: ['audit.entry-read'] },
          { member: 'removed', args: ['audit.entry-replaced'] },
          { member: 'written', args: ['audit.entry-written'] },
        ],
      });
      testMatch.same(loaded, record.data);
      assert.equal(lazyRecords.hashOf('listener', loaded), record.hash);

      // A topic changed on the base class makes the module stale.
      const base = path.join(dir, 'src/listeners/audit.base.ts');
      fs.writeFileSync(
        base,
        fs.readFileSync(base, 'utf8').replace("'audit.entry-written'", "'audit.entry-saved'"),
      );
      assert.equal(generateTypes(dir, []).lazy.isStale, true);
    },
  );

  test(
    '[cli-t746] a @ClearProto in the chain of a lazy listener drops the inherited @OnEvent methods as the core does; one by tags it cannot read is a problem',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'listeners/root.base.ts': `import { OnEvent } from '@leyyo/broker';

export abstract class RootBase {
  @OnEvent('audit.entry-written')
  async written(): Promise<void> {}
}
`,
        'listeners/mid.base.ts': `import { ClearProto } from '@leyyo/core';
import { OnEvent as On } from '@leyyo/broker';
import { RootBase } from './root.base.ts';

@ClearProto({ decorators: [On] })
export abstract class MidBase extends RootBase {
  @On('audit.entry-kept')
  async kept(): Promise<void> {}
}
`,
        'listeners/audit.listener.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { Listener, OnEvent } from '@leyyo/broker';
import { FQN } from '../leyyo/namespace.ts';
import { MidBase } from './mid.base.ts';

@Fqn(FQN)
@Lazy()
@Listener()
export class AuditListener extends MidBase {
  @OnEvent('audit.entry-read')
  async read(): Promise<void> {}
}
`,
        'listeners/tagged.listener.ts': `import { ClearProto, Fqn, Lazy } from '@leyyo/core';
import { Listener, OnEvent } from '@leyyo/broker';
import { FQN } from '../leyyo/namespace.ts';
import { RootBase } from './root.base.ts';

@Fqn(FQN)
@Lazy()
@Listener()
@ClearProto({ tags: ['audit'] })
export class TaggedListener extends RootBase {
  @OnEvent('audit.entry-read')
  async read(): Promise<void> {}
}
`,
        'listeners/fresh.listener.ts': `import { ClearProto, Fqn, Lazy } from '@leyyo/core';
import { Listener, OnEvent } from '@leyyo/broker';
import { FQN } from '../leyyo/namespace.ts';
import { RootBase } from './root.base.ts';

@Fqn(FQN)
@Lazy()
@Listener()
@ClearProto()
export class FreshListener extends RootBase {
  @OnEvent('fresh.entry-read')
  async read(): Promise<void> {}
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(
        result.lazy.problems.map((p) => p.class),
        ['TaggedListener'],
      );
      assert.match(result.lazy.problems[0]?.message ?? '', /clears by tags/);
      const byClass = new Map(result.lazy.records.map((r) => [r.className, r.data]));
      testMatch.same(byClass.get('FreshListener'), {
        options: {},
        methods: [{ member: 'read', args: ['fresh.entry-read'] }],
      });
      const record = byClass.get('AuditListener');
      testMatch.same(record, {
        options: {},
        methods: [
          { member: 'kept', args: ['audit.entry-kept'] },
          { member: 'read', args: ['audit.entry-read'] },
        ],
      });

      // The same chain loaded: the registry drops the cleared method too.
      const hostDef = defineHost({
        fqn: 'unit-test.cli-clear.Listener',
        context: 'event',
      });
      const onDef = defineEndpoint<readonly string[]>({
        fqn: 'unit-test.cli-clear.OnEvent',
        context: 'event',
      });
      const Listener = hostDef.factory(() => hostDef.decorate(undefined));
      const OnEvent = onDef.factory((topic: string) => onDef.decorate([topic]));
      abstract class RootBase {
        @OnEvent('audit.entry-written')
        written(): string {
          return 'written';
        }
      }
      @ClearProto({ decorators: [OnEvent] })
      abstract class MidBase extends RootBase {
        @OnEvent('audit.entry-kept')
        kept(): string {
          return 'kept';
        }
      }
      @Listener()
      class AuditListener extends MidBase {
        @OnEvent('audit.entry-read')
        read(): string {
          return 'read';
        }
      }
      testMatch.same(
        lazyRecords.hostDataOf(AuditListener, { host: Listener, method: OnEvent }),
        record,
      );
    },
  );

  /** A package `@acme/sales` with the given package.json fields and files under `src`. */
  const makeEntries = (
    json: Readonly<Record<string, unknown>>,
    files: Readonly<Record<string, string>>,
  ): string =>
    testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3', ...json }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      ...Object.fromEntries(Object.entries(files).map(([f, c]) => [`src/${f}`, c])),
    }).path;
  /** A controller serving `GET /orders`, lazy or not. */
  const ordersController = (name: string, isLazy: boolean): string =>
    `import { Fqn${isLazy ? ', Lazy' : ''} } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { FQN } from '../leyyo/namespace.ts';

@Fqn(FQN)
${isLazy ? '@Lazy()\n' : ''}@Controller({ path: '/orders' })
export class ${name} {
  @Get()
  list(): void {}
}
`;
  /** Two entries: `main` imports its lazy module, `eager-main` the eager controller. */
  const twoEntries = {
    exports: { '.': './dist/main.js', './eager': './dist/eager-main.js' },
  };
  const rows = {
    'records/orders.controller.ts': ordersController('OrderController', true),
    'eager/orders.controller.ts': ordersController('EagerOrderController', false),
    'eager-main.ts': "import './eager/orders.controller.ts';\n",
  };
  const conflictsOf = (dir: string): string[] =>
    generateTypes(dir, [])
      .lazy.problems.filter((p) => p.message.includes('is served by both'))
      .map((p) => `${p.class}.${String(p.member)}`);

  test(
    '[cli-t655] two entries serving one route get a module each, with the records each reaches, and no conflict',
    { timeout: 30_000 },
    () => {
      const dir = makeEntries(twoEntries, {
        ...rows,
        'main.ts': "import './leyyo/gen/lazy.main.ts';\n",
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems, []);
      testMatch.same(
        result.lazy.modules.map((m) => [m.entry, m.file, m.records.map((r) => r.className)]),
        [
          ['src/main.ts', 'src/leyyo/gen/lazy.main.ts', ['OrderController']],
          ['src/eager-main.ts', 'src/leyyo/gen/lazy.eager-main.ts', []],
        ],
      );
      const text = fs.readFileSync(path.join(dir, 'src/leyyo/gen/lazy.main.ts'), 'utf8');
      assert.ok(text.includes('// src/main.ts imports it before the start, and no other'));
      assert.ok(text.includes("load: () => import('../../records/orders.controller.ts'),"));
      // An entry without records and without a module gets none; the one module is never written.
      assert.equal(fs.existsSync(path.join(dir, 'src/leyyo/gen/lazy.eager-main.ts')), false);
      assert.equal(fs.existsSync(path.join(dir, projectLayout.paths.lazy)), false);
      assert.equal(generateTypes(dir, []).lazy.isStale, false);

      // The same files as one application: the route is served twice.
      const one = makeEntries({}, { ...rows, 'main.ts': "import './leyyo/gen/lazy.ts';\n" });
      testMatch.same(conflictsOf(one), ['OrderController.list']);
    },
  );

  test(
    '[cli-t656] a route served twice inside one entry is still refused',
    { timeout: 30_000 },
    () => {
      const dir = makeEntries(twoEntries, {
        ...rows,
        'main.ts': "import './leyyo/gen/lazy.main.ts';\n",
        // The eager entry reaches the lazy class too (a type import is enough) and imports its module.
        'eager-main.ts': `import './leyyo/gen/lazy.eager-main.ts';
import type { OrderController } from './records/orders.controller.ts';
import './eager/orders.controller.ts';
export type Rows = OrderController;
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(
        result.lazy.modules.map((m) => [m.entry, m.records.map((r) => r.className)]),
        [
          ['src/main.ts', []],
          ['src/eager-main.ts', ['OrderController']],
        ],
      );
      testMatch.same(conflictsOf(dir), ['OrderController.list']);
      assert.ok(
        result.lazy.problems.some((p) =>
          p.message.includes(
            'is served by both EagerOrderController.list and OrderController.list',
          ),
        ),
      );
    },
  );

  test(
    '[cli-t657] a package with one entry has one src/leyyo/gen/lazy.ts with every record',
    { timeout: 30_000 },
    () => {
      const files = { ...rows, 'main.ts': "import './leyyo/gen/lazy.ts';\n" };
      const named = makeEntries(
        { main: './dist/main.js', bin: { sales: './dist/main.js' } },
        files,
      );
      const plain = makeEntries({}, files);
      const result = generateTypes(named, [], { isWrite: true });
      const before = generateTypes(plain, [], { isWrite: true });
      testMatch.same(
        result.lazy.modules.map((m) => [m.entry, m.file]),
        [[undefined, projectLayout.paths.lazy]],
      );
      assert.equal(result.lazy.text, before.lazy.text);
      assert.equal(read(named), read(plain));
      assert.ok(
        read(named).startsWith(
          '// Generated by `leyyo extract` from the classes marked @Lazy(); never edit it by hand. The entry\n// imports it before the start:',
        ),
      );
      // The package is one application: the route served twice is refused as before.
      testMatch.same(conflictsOf(named), ['OrderController.list']);
    },
  );

  test(
    '[cli-t658] with several entries src/leyyo/gen/lazy.ts is removed, an import of it is a problem, and a record no entry takes is one',
    { timeout: 30_000 },
    () => {
      const old = makeEntries(twoEntries, {
        ...rows,
        'main.ts': "import './leyyo/gen/lazy.ts';\n",
        'leyyo/gen/lazy.ts': 'export {};\n',
      });
      const check = generateTypes(old, []);
      const removed = check.lazy.modules.find((m) => m.file === projectLayout.paths.lazy);
      assert.equal(removed?.text, undefined);
      assert.equal(removed?.isStale, true);
      assert.ok(
        check.lazy.problems.some(
          (p) =>
            p.file === 'src/main.ts' &&
            p.message.includes('imports ./leyyo/gen/lazy.ts') &&
            p.message.includes('Import ./leyyo/gen/lazy.main.ts instead'),
        ),
      );
      // The records no entry reaches still go to the entry that imports a lazy module.
      testMatch.same(
        check.lazy.modules.find((m) => m.entry === 'src/main.ts')?.records.map((r) => r.className),
        ['OrderController'],
      );
      generateTypes(old, [], { isWrite: true });
      assert.equal(fs.existsSync(path.join(old, projectLayout.paths.lazy)), false);
      assert.ok(fs.existsSync(path.join(old, 'src/leyyo/gen/lazy.main.ts')));

      // No entry imports a lazy module: the lazy class would never start.
      const none = makeEntries(twoEntries, { ...rows, 'main.ts': 'export {};\n' });
      const result = generateTypes(none, []);
      assert.ok(
        result.lazy.problems.some(
          (p) => p.class === 'OrderController' && p.message.includes('is in no lazy module'),
        ),
      );
      assert.ok(result.lazy.modules.every((m) => m.records.length === 0));
    },
  );

  test(
    '[cli-t779] writes the @BodyLimit of each route of a lazy or isolated controller, the method`s over the class`s, from a number or a const of one (server-633)',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'limits.ts': `export const MIB = 1024 * 1024;
export const LIMITS = { upload: 52_428_800 } as const;
`,
        'notes.controller.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { BodyLimit, Get, Post, Put } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';
import { LIMITS, MIB } from './limits.ts';

const SMALL = 4_096;

@Fqn(FQN)
@Lazy()
@Controller({ path: '/notes' })
@BodyLimit(SMALL)
export class NoteController {
  @Get()
  list(): void {}

  @Post()
  @BodyLimit(10 * MIB)
  create(): void {}

  @Put('/:noteId')
  @BodyLimit(LIMITS.upload)
  replace(): void {}
}
`,
        'report.controller.ts': `import { Fqn, Isolated, Lazy } from '@leyyo/core';
import { BodyLimit, Post } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN)
@Lazy()
@Isolated()
@Controller({ path: '/reports' })
export class ReportController {
  @Post()
  @BodyLimit((2 ** 10) as number)
  create(): void {}
}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems, []);
      const note = {
        options: { path: '/notes' },
        routes: [
          {
            member: 'create',
            method: 'POST',
            path: '/notes',
            version: 1,
            bodyLimitBytes: 10_485_760,
          },
          { member: 'list', method: 'GET', path: '/notes', version: 1, bodyLimitBytes: 4096 },
          {
            member: 'replace',
            method: 'PUT',
            path: '/notes/:noteId',
            version: 1,
            bodyLimitBytes: 52_428_800,
          },
        ],
      };
      const report = {
        options: { path: '/reports' },
        routes: [
          { member: 'create', method: 'POST', path: '/reports', version: 1, bodyLimitBytes: 1024 },
        ],
      };
      testMatch.same(
        result.lazy.records.map((r) => [r.className, r.data, r.hash]),
        [
          ['NoteController', note, lazyRecords.hashOf('controller', note)],
          ['ReportController', report, lazyRecords.hashOf('controller', report)],
        ],
      );
      assert.ok(read(dir).includes('"bodyLimitBytes":10485760'));
    },
  );

  test(
    '[cli-t780] a @BodyLimit of a lazy controller that leyyo extract cannot read as a whole number from 1 is a problem, and the controller gets no record',
    { timeout: 30_000 },
    () => {
      const controller = (name: string, limit: string, extra = ''): string =>
        `import { Fqn, Lazy } from '@leyyo/core';
import { BodyLimit, Post } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';
${extra}
@Fqn(FQN)
@Lazy()
@Controller({ path: '/${name.toLowerCase()}' })
export class ${name}Controller {
  @Post()
  @BodyLimit(${limit})
  create(): void {}
}
`;
      const dir = makePackage({
        'a.ts': controller('Config', "Number(process.env['LIMIT'])"),
        'b.ts': controller('Mutable', 'limit', 'let limit = 1024;'),
        'c.ts': controller('Fraction', '1.5'),
        'd.ts': controller('Zero', '0'),
        'e.ts': controller('Fine', '1_000'),
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems.map((p) => p.class).sort(), [
        'ConfigController',
        'FractionController',
        'MutableController',
        'ZeroController',
      ]);
      assert.ok(
        result.lazy.problems.every((p) =>
          p.message.includes('is not a whole number from 1 that leyyo extract can read'),
        ),
      );
      testMatch.same(
        result.lazy.records.map((r) => r.className),
        ['FineController'],
      );
    },
  );
});

/** A job marked `@Lazy(<lazy>)` named `<name>Scheduler`, with other decorators before the class. */
const groupedJob = (
  name: string,
  lazy: string,
  more = '',
): string => `import { Fqn, Isolated, Lazy } from '@leyyo/core';
import { BaseScheduler, Scheduler } from '@leyyo/scheduler';
import { FQN } from '../leyyo/namespace.ts';

export const SHARED = { unit: 'RentalsUnit' };

@Fqn(FQN)
@Lazy(${lazy})
${more}@Scheduler({ pattern: '0 3 * * *' })
export class ${name}Scheduler extends BaseScheduler {}
`;

describe('leyyo extract of @Lazy({ unit }) classes', () => {
  test(
    '[cli-t847] writes one defineUnit per unit name with the files of its classes, before their records',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'jobs/return.scheduler.ts': groupedJob('Return', "{ unit: 'RentalsUnit' }"),
        'jobs/pickup.scheduler.ts': groupedJob('Pickup', "{ unit: 'RentalsUnit' }"),
        'jobs/invoice.scheduler.ts': groupedJob('Invoice', "{ unit: 'velo.billing.InvoicesUnit' }"),
        'jobs/report.scheduler.ts': groupedJob('Report', ''),
        'jobs/audit.scheduler.ts': groupedJob('Audit', '{}'),
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.problems, []);
      testMatch.same(
        result.lazy.records.map((r) => [r.className, r.unit]),
        [
          ['AuditScheduler', undefined],
          ['InvoiceScheduler', 'velo.billing.InvoicesUnit'],
          ['PickupScheduler', 'velo.sales.RentalsUnit'],
          ['ReportScheduler', undefined],
          ['ReturnScheduler', 'velo.sales.RentalsUnit'],
        ],
      );
      testMatch.same(result.lazy.modules[0]?.units, [
        {
          fqn: 'velo.billing.InvoicesUnit',
          name: 'invoicesUnit',
          entries: ['velo.sales.InvoiceScheduler'],
        },
        {
          fqn: 'velo.sales.RentalsUnit',
          name: 'rentalsUnit',
          entries: ['velo.sales.PickupScheduler', 'velo.sales.ReturnScheduler'],
        },
      ]);
      const text = read(dir);
      assert.ok(
        text.includes("import { defineUnit, lazyRecords, type LazyEntry } from '@leyyo/core';"),
      );
      assert.ok(
        text.includes(
          [
            'export const rentalsUnit = defineUnit("velo.sales.RentalsUnit", {',
            '  entries: {',
            '    "velo.sales.PickupScheduler": () => import(\'../../jobs/pickup.scheduler.ts\'),',
            '    "velo.sales.ReturnScheduler": () => import(\'../../jobs/return.scheduler.ts\'),',
            '  },',
            '});',
          ].join('\n'),
        ),
      );
      // The units come before the records that name them.
      assert.ok(text.indexOf('defineUnit("velo.billing.InvoicesUnit"') < text.indexOf('register('));
      assert.equal(text.split('  unit: "velo.sales.RentalsUnit",').length - 1, 2);
      assert.equal(text.split('  unit: ').length - 1, 3);
      // A second run reads the module it wrote: its units are no clash, and nothing is stale.
      const again = generateTypes(dir, [], { isWrite: true });
      testMatch.same(again.problems, []);
      assert.equal(again.lazy.isStale, false);
      // Without the option nothing changes: no defineUnit, no unit in a record.
      const plain = makePackage({ 'jobs/report.scheduler.ts': groupedJob('Report', '') });
      generateTypes(plain, [], { isWrite: true });
      assert.ok(read(plain).includes("import { lazyRecords, type LazyEntry } from '@leyyo/core';"));
      assert.equal(read(plain).includes('unit'), false);
    },
  );

  test(
    '[cli-t848] a unit that is no literal name, of an isolated class, taken by a hand-written unit or named like an entry is a problem',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'jobs/a.scheduler.ts': groupedJob('NotLiteral', 'SHARED'),
        'jobs/b.scheduler.ts': groupedJob('BadName', "{ unit: 'rentals unit' }"),
        'jobs/c.scheduler.ts': groupedJob('Alone', "{ unit: 'RentalsUnit' }", '@Isolated()\n'),
        'jobs/d.scheduler.ts': groupedJob('Taken', "{ unit: 'ReportsUnit' }"),
        'jobs/e.scheduler.ts': groupedJob('Twin', "{ unit: 'velo.other.ReportsUnit' }"),
        'jobs/f.scheduler.ts': groupedJob('Named', "{ unit: 'TwinSchedulerEntry' }"),
        'units/reports.unit.ts': `import { defineUnit } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';
export const reportsUnit = defineUnit(FQN.of('ReportsUnit'), { entries: {} });
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      const messageOf = (className: string): string =>
        result.lazy.problems
          .filter((p) => p.class === className)
          .map((p) => p.message)
          .join('\n');
      assert.match(messageOf('NotLiteralScheduler'), /options of @Lazy .* are not literal values/);
      assert.match(messageOf('BadNameScheduler'), /is no name \("rentals unit"\)/);
      assert.match(
        messageOf('AloneScheduler'),
        /@Isolated\(\) AloneScheduler cannot share the unit/,
      );
      assert.match(
        messageOf('TakenScheduler'),
        /velo\.sales\.ReportsUnit .* is already the FQN of reportsUnit \(unit\) in src\/units\/reports\.unit\.ts/,
      );
      // Reported on the second of the two units, in the order of their FQNs.
      assert.match(
        messageOf('TakenScheduler'),
        /Two units of @Lazy\(\{ unit \}\) end in ReportsUnit/,
      );
      assert.match(messageOf('NamedScheduler'), /would both be exported as twinSchedulerEntry/);
      // The classes whose own option is wrong are left out; the others are recorded.
      testMatch.same(result.lazy.records.map((r) => r.className).sort(), [
        'NamedScheduler',
        'TakenScheduler',
        'TwinScheduler',
      ]);
      // A plain name needs the namespace of the package.
      const bare = testKit.tempFolder({
        'package.json': JSON.stringify({ name: '@acme/bare', version: '1.0.0' }),
        'src/job.scheduler.ts': groupedJob('Bare', "{ unit: 'RentalsUnit' }")
          .replace("import { FQN } from '../leyyo/namespace.ts';\n", '')
          .replace('@Fqn(FQN)', "@Fqn('velo.bare.BareScheduler')"),
      }).path;
      const problems = generateTypes(bare, [], { isWrite: true }).lazy.problems;
      assert.match(problems.map((p) => p.message).join('\n'), /needs the namespace of the package/);
    },
  );
});
