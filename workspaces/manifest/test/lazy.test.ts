import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { lazyRecords } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { generateTypes, LAZY_FILE } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `velo.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'namespace.ts':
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
import { FQN } from '../namespace.ts';

@Fqn(FQN)
@Lazy()
@Scheduler(${options})
${head} ReportScheduler extends BaseScheduler {}
`;

const read = (dir: string): string => fs.readFileSync(path.join(dir, LAZY_FILE), 'utf8');

describe('leyyo gen of @Lazy() classes', () => {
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
        text.includes("import type { ReportScheduler } from './jobs/report.scheduler.ts';"),
      );
      assert.ok(text.includes("load: () => import('./jobs/report.scheduler.ts'),"));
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
import { FQN } from './namespace.ts';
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
      assert.equal(fs.existsSync(path.join(dir, LAZY_FILE)), false);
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
      assert.equal(fs.existsSync(path.join(plain, LAZY_FILE)), false);
    },
  );

  test(
    '[cli-t516] the module of a new application is the one leyyo gen writes for it',
    { timeout: 30_000 },
    () => {
      const template = fs.readFileSync(
        path.join(
          import.meta.dirname,
          '../../base/src/assets/templates/app/src/leyyo.lazy.gen.ts.tpl',
        ),
        'utf8',
      );
      const dir = makePackage({ 'leyyo.lazy.gen.ts': template });
      const result = generateTypes(dir, []);
      assert.equal(result.lazy.text, template);
      assert.equal(result.lazy.isStale, false);
      const main = fs.readFileSync(
        path.join(import.meta.dirname, '../../base/src/assets/templates/app/src/main.ts.tpl'),
        'utf8',
      );
      // Imported before the classes of the application, so a lazy one is never imported first.
      assert.ok(
        main.indexOf("import './leyyo.lazy.gen.ts';") < main.indexOf("import './app-setup"),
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
import { FQN } from '../namespace.ts';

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
import { FQN } from '../namespace.ts';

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
      assert.ok(text.includes("load: () => import('./listeners/order.listener.ts'),"));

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
import { FQN } from './namespace.ts';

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
    '[cli-t519] records lazy workers, subscribers and MQTT subscribers with the arguments of their method decorators as written',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'report.worker.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { OnJob, Worker } from '@leyyo/queue';
import { FQN } from './namespace.ts';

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
import { FQN } from './namespace.ts';

@Fqn(FQN)
@Lazy()
@Subscriber()
export class CacheSubscriber {
  @OnChannel('caches.entry-changed', 'caches.entry-removed')
  async changed(): Promise<void> {}
}
`,
        'telemetry.subscriber.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { MqttSubscriber, OnTopic } from '@leyyo/mqtt';
import { FQN } from './namespace.ts';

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
          ['velo.sales.ReportWorker', 'worker', worker, lazyRecords.hashOf('worker', worker)],
          [
            'velo.sales.TelemetrySubscriber',
            'mqtt-subscriber',
            mqtt,
            lazyRecords.hashOf('mqtt-subscriber', mqtt),
          ],
        ],
      );
      assert.ok(read(dir).includes("load: () => import('./telemetry.subscriber.ts'),"));
    },
  );

  test(
    '[cli-t520] a lazy worker or subscriber with a queue, channel or filter that is not literal, or without a method of its area, is a problem',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'a.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { OnJob, Worker } from '@leyyo/queue';
import { FQN } from './namespace.ts';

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
import { FQN } from './namespace.ts';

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
import { FQN } from './namespace.ts';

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
});
