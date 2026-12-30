import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { listOf, manifestProblems, readManifest } from '@leyyo/cli-manifest';

/** A package with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const sources = Object.entries(files).map(([file, content]): [string, string] => [
    `src/${file}`,
    content,
  ]);
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales' }),
    ...Object.fromEntries(sources),
  }).path;
}

const FILES: Readonly<Record<string, string>> = {
  'order.listener.ts': `
@Listener({ purpose: 'billing' })
export class OrderListener {
  @OnEvent('orders.order-created', 'orders.order-paid') @Input(OrderDto) changed(): Promise<void> { return x(); }
}
`,
  'order.producer.ts': `
@Producer()
export class OrderProducer {
  @Publish('orders.order-created') @Input(OrderDto) created(d: OrderDto): Promise<void> { return published(d); }
  @Publish('Orders_Bad') bad(d: unknown): Promise<void> { return published(d); }
}
`,
  'invoice.scheduler.ts':
    "@Scheduler({ pattern: '0 3 * * *' })\nexport class InvoiceScheduler extends BaseScheduler {}\n",
  'order.ts': `
@WsController()
export class OrderSocket {
  @OnMessage('orders.create') create(): Promise<unknown> { return x(); }
  @OnConnect() connected(): Promise<void> { return x(); }
}
`,
  'order.grpc.ts':
    "@GrpcController(OrderService)\nexport class OrderGrpc {\n  @GrpcMethod('getOrder') getOrder(): Promise<unknown> { return x(); }\n}\n",
};

describe('transport hosts', () => {
  test('[cli-t350] the manifest reads listeners, producers, schedulers, WebSocket and gRPC controllers', () => {
    const manifest = readManifest(makePackage(FILES));
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    testMatch.same(manifest.entries.map((e) => `${e.kind} ${e.name}`).sort(), [
      'grpc-controller OrderGrpc',
      'listener OrderListener',
      'producer OrderProducer',
      'scheduler InvoiceScheduler',
      'ws-controller OrderSocket',
    ]);
    testMatch.same(byName['OrderListener']?.handlers, [
      { member: 'changed', kind: 'event', name: 'orders.order-created', input: 'OrderDto' },
      { member: 'changed', kind: 'event', name: 'orders.order-paid', input: 'OrderDto' },
    ]);
    assert.equal(byName['InvoiceScheduler']?.pattern, '0 3 * * *');
    testMatch.like(byName['OrderGrpc'], {
      service: 'OrderService',
      handlers: [{ member: 'getOrder', kind: 'grpc', name: 'getOrder', input: undefined }],
    });
    testMatch.same(
      byName['OrderSocket']?.handlers?.map((h) => `${h.kind}:${h.name}`),
      ['message:orders.create', 'connect:'],
    );
  });

  test('[cli-t351] listings of events, schedulers, sockets and gRPC methods', () => {
    const manifest = readManifest(makePackage(FILES));
    testMatch.same(
      listOf('event', [manifest])?.rows.map((r) => r.slice(1, 4).join(' ')),
      [
        'listen orders.order-created OrderListener.changed',
        'listen orders.order-paid OrderListener.changed',
        'publish orders.order-created OrderProducer.created',
        'publish Orders_Bad OrderProducer.bad',
      ],
    );
    testMatch.same(listOf('scheduler', [manifest])?.rows, [
      ['@acme/sales', 'InvoiceScheduler', '0 3 * * *', 'src/invoice.scheduler.ts:1'],
    ]);
    testMatch.same(
      listOf('socket', [manifest])?.rows.map((r) => r[1]),
      ['message', 'connect'],
    );
    testMatch.same(listOf('grpc', [manifest])?.rows, [
      ['@acme/sales', 'OrderService', 'getOrder', 'OrderGrpc.getOrder'],
    ]);
  });

  test('[cli-t352] topics and file names are rules of @leyyo/cli-eslint, not of the manifest', () => {
    const dir = makePackage(FILES);
    testMatch.same(manifestProblems(dir, readManifest(dir)), []);
  });

  test('[cli-t353] pub/sub subscribers and publishers are events too; their channels follow nam.9', () => {
    const dir = makePackage({
      'local-cache.subscriber.ts': `
@Subscriber()
export class LocalCacheSubscriber {
  @OnChannel('caches.entry-changed', 'settings.*') @Input(EntryDto) changed(): Promise<void> { return x(); }
  @OnChannel('Caches.Bad') bad(): Promise<void> { return x(); }
}
`,
      'local-cache.publisher.ts': `
@Publisher()
export class LocalCachePublisher {
  @Emit('caches.entry-changed') @Input(EntryDto) changed(d: EntryDto): Promise<void> { return emitted(d); }
}
`,
    });
    const manifest = readManifest(dir);
    testMatch.same(manifest.entries.map((e) => `${e.kind} ${e.name}`).sort(), [
      'publisher LocalCachePublisher',
      'subscriber LocalCacheSubscriber',
    ]);
    testMatch.same(
      listOf('event', [manifest])
        ?.rows.map((r) => r.slice(1, 4).join(' '))
        .sort(),
      [
        'emit caches.entry-changed LocalCachePublisher.changed',
        'subscribe Caches.Bad LocalCacheSubscriber.bad',
        'subscribe caches.entry-changed LocalCacheSubscriber.changed',
        'subscribe settings.* LocalCacheSubscriber.changed',
      ],
    );
    testMatch.same(manifestProblems(dir, manifest), []);
  });
  test('[cli-t354] MQTT subscribers and publishers are events too; their topics follow nam.2.1', () => {
    const dir = makePackage({
      'telemetry.subscriber.ts': `
@MqttSubscriber({ mqtt: 'devices' })
export class TelemetrySubscriber {
  @OnTopic('devices/+/telemetry', { group: 'writer' }) @Input(TelemetryDto) received(): Promise<void> { return x(); }
  @OnTopic(['alerts/#', 'meters/+/reading']) alert(): Promise<void> { return x(); }
  @OnTopic('devices.bad') bad(): Promise<void> { return x(); }
}
`,
      'command.publisher.ts': `
@MqttPublisher()
export class CommandPublisher {
  @PublishTopic('devices/{deviceId}/commands', { qos: 1 }) @Input(CommandDto) send(d: CommandDto): Promise<void> { return publishedTopic(d); }
  @PublishTopic('devices/+/x') bad(d: unknown): Promise<void> { return publishedTopic(d); }
}
`,
    });
    const manifest = readManifest(dir);
    testMatch.same(manifest.entries.map((e) => `${e.kind} ${e.name}`).sort(), [
      'mqtt-publisher CommandPublisher',
      'mqtt-subscriber TelemetrySubscriber',
    ]);
    testMatch.same(
      listOf('event', [manifest])
        ?.rows.map((r) => r.slice(1, 4).join(' '))
        .sort(),
      [
        'publish devices/+/x CommandPublisher.bad',
        'publish devices/{deviceId}/commands CommandPublisher.send',
        'subscribe alerts/# TelemetrySubscriber.alert',
        'subscribe devices.bad TelemetrySubscriber.bad',
        'subscribe devices/+/telemetry TelemetrySubscriber.received',
        'subscribe meters/+/reading TelemetrySubscriber.alert',
      ],
    );
    testMatch.same(manifestProblems(dir, manifest), []);
  });

  test('[cli-t355] queue workers and dispatchers are listed as jobs; their queues follow nam.9', () => {
    const dir = makePackage({
      'welcome-mail.worker.ts': `
@Worker({ connection: 'jobs' })
export class WelcomeMailWorker {
  @OnJob('emails.send-welcome', { concurrency: 5 }) @Input(WelcomeDto) send(): Promise<void> { return x(); }
  @OnJob('Emails_Bad') bad(): Promise<void> { return x(); }
}
`,
      'mail.ts': `
@Dispatcher()
export class MailDispatcher {
  @Enqueue('emails.send-welcome') @Input(WelcomeDto) sendWelcome(d: WelcomeDto): Promise<string> { return enqueued(d); }
}
`,
    });
    const manifest = readManifest(dir);
    testMatch.same(manifest.entries.map((e) => `${e.kind} ${e.name}`).sort(), [
      'dispatcher MailDispatcher',
      'worker WelcomeMailWorker',
    ]);
    testMatch.same(
      listOf('job', [manifest])
        ?.rows.map((r) => r.slice(1).join(' '))
        .sort(),
      [
        'enqueue emails.send-welcome MailDispatcher.sendWelcome WelcomeDto',
        'run Emails_Bad WelcomeMailWorker.bad ',
        'run emails.send-welcome WelcomeMailWorker.send WelcomeDto',
      ],
    );
    testMatch.same(manifestProblems(dir, manifest), []);
  });

  test('[cli-t356] a decorator counts only when it comes from its leyyo package (prd.4.4)', () => {
    const manifest = readManifest(
      makePackage({
        'other.ts': `
import { Listener, OnEvent } from 'some-other-events';
@Listener()
export class NotOurs {
  @OnEvent('orders.order-created') changed(): Promise<void> { return x(); }
}
`,
        'ours.ts': `
import { Listener as BrokerListener, OnEvent as On } from '@leyyo/broker';
@BrokerListener()
export class Ours {
  @On('orders.order-created') changed(): Promise<void> { return x(); }
}
`,
        'shared.ts': `
import { Listener, OnEvent } from './events.ts';
@Listener()
export class FromProject {
  @OnEvent('orders.order-paid') paid(): Promise<void> { return x(); }
}
`,
      }),
    );
    const listeners = manifest.entries.filter((e) => e.kind === 'listener').map((e) => e.name);
    testMatch.same(listeners.sort(), ['FromProject', 'Ours']);
    const ours = manifest.entries.find((e) => e.name === 'Ours');
    testMatch.same(ours?.handlers, [
      { member: 'changed', kind: 'event', name: 'orders.order-created', input: undefined },
    ]);
  });
  test('[cli-t484] the manifest reads the wsLive(...) calls: calls, topics, permission and isolation', () => {
    const manifest = readManifest(
      makePackage({
        'main.ts': `
import { wsLive as live } from '@leyyo/websocket-live';
import { wsLive } from 'another-live';
const ISOLATION = ['tenant'] as const;
const ORDER_TOPICS = {
  'order.record-created': { permission: { action: 'list' }, isolation: [...ISOLATION, 'region'] },
};
export async function start(): Promise<void> {
  await WsLibProvider.create()
    .ws({
      path: '/ws',
      plugs: [
        live({
          calls: true,
          events: {
            topics: {
              ...ORDER_TOPICS,
              'user.record-updated': {
                permission: { action: 'list', resource: 'app.User' },
                isolation: ISOLATION,
              },
            },
            isolationOf: () => ({ tenant: 't1' }),
          },
        }),
      ],
    })
    .attach();
  wsLive({ calls: true });
}
`,
        'admin.ts':
          "import { wsLive } from '@leyyo/websocket-live';\nexport const plug = wsLive({ calls: false, events: undefined });\n",
      }),
    );
    const lives = manifest.entries.filter((e) => e.kind === 'ws-live');
    testMatch.same(
      lives.map((e) => `${e.name} ${e.file}:${String(e.line)} ${String(e.isExported)}`),
      ['wsLive src/admin.ts:2 false', 'wsLive src/main.ts:13 false'],
    );
    testMatch.same(lives[0]?.live, { calls: false, hasEvents: false, topics: [] });
    testMatch.same(lives[1]?.live, {
      calls: true,
      hasEvents: true,
      topics: [
        {
          name: 'order.record-created',
          permission: { action: 'list' },
          isolation: ['tenant', 'region'],
        },
        {
          name: 'user.record-updated',
          permission: { action: 'list', resource: 'app.User' },
          isolation: ['tenant'],
        },
      ],
    });
  });

  test('[cli-t485] what is not a literal stays unknown: options, calls, topics, permission, isolation', () => {
    const manifest = readManifest(
      makePackage({
        'main.ts': `
import { wsLive } from '@leyyo/websocket-live';
let topics = { 'user.record-updated': { permission: { action: 'list' } } };
const KEY = 'order.record-paid';
export const a = wsLive(liveOptions());
export const b = wsLive({ calls: env.isCalls, events: { topics } });
export const c = wsLive({
  events: {
    topics: {
      ...entityTopics('user'),
      [KEY]: { permission: { action: 'list', resource: User.fqn }, isolation: [TENANT] },
      [dynamicKey]: { permission: { action: 'list' } },
      'note.record-created': noteTopic(),
    },
  },
});
export const d = wsLive({ ...defaults, calls: true, events: makeEvents() });
export const e = wsLive({ calls: true, ...defaults });
`,
      }),
    );
    const byLine = Object.fromEntries(
      manifest.entries.filter((e) => e.kind === 'ws-live').map((e) => [e.line, e.live]),
    );
    testMatch.same(byLine[5], {});
    testMatch.same(byLine[6], { hasEvents: true });
    testMatch.same(byLine[7], {
      calls: false,
      hasEvents: true,
      topics: [{ name: 'order.record-paid' }, { name: 'note.record-created' }],
      hasUnknownTopics: true,
    });
    testMatch.same(byLine[17], { calls: true });
    testMatch.same(byLine[18], {});
  });

  test('[cli-t486] list sockets shows the reserved types of Live and its topics, unknowns marked', () => {
    const manifest = readManifest(
      makePackage({
        ...FILES,
        'main.ts': `
import { wsLive } from '@leyyo/websocket-live';
export const plugs = [
  wsLive({ calls: true, events: { topics: { 'user.record-updated': { permission: { action: 'list', resource: 'app.User' }, isolation: ['tenant'] }, ...more() } } }),
  wsLive({ calls: true }),
  wsLive(options),
];
`,
      }),
    );
    const at = (line: number): string => `wsLive (src/main.ts:${String(line)})`;
    testMatch.same(
      listOf('socket', [manifest])?.rows.map((r) => r.slice(1)),
      [
        ['message', 'orders.create', 'OrderSocket.create', '', ''],
        ['connect', '', 'OrderSocket.connected', '', ''],
        ['message', 'http', at(4), '', ''],
        ['message', 'subscribe', at(4), '', ''],
        ['message', 'unsubscribe', at(4), '', ''],
        ['event', 'resync', at(4), '', ''],
        ['event', 'user.record-updated', at(4), 'list app.User', 'tenant'],
        ['event', '(unknown)', at(4), '(unknown)', '(unknown)'],
        ['message', 'http', at(5), '', ''],
        ['message', 'http (unknown)', at(6), '', ''],
        ['message', 'subscribe (unknown)', at(6), '', ''],
        ['message', 'unsubscribe (unknown)', at(6), '', ''],
        ['event', 'resync (unknown)', at(6), '', ''],
        ['event', '(unknown)', at(6), '(unknown)', '(unknown)'],
      ],
    );
  });
});

describe('names of handlers that are not written as a string', () => {
  test('[cli-t1040] a const, a member of one, a policy and a list of them are read', () => {
    const dir = makePackage({
      'topics.ts': `
export const TOPICS = { created: 'orders.order-created', paid: 'orders.order-paid' } as const;
export const OrderShipped = {
  target: 'orders.order-shipped',
  owner: 'order-service',
} as const satisfies MessagingPolicy;
const BASE = ['devices/+/telemetry'] as const;
export const FILTERS = [...BASE, 'alerts/#'] as const;
`,
      'order.listener.ts': `
import { OrderShipped as Shipped, TOPICS } from './topics.ts';
const LOCAL = 'orders.order-closed';
@Listener()
export class OrderListener {
  @OnEvent(TOPICS.created, Shipped, LOCAL, 'orders.order-moved') changed(): Promise<void> { return x(); }
}
`,
      'mail.worker.ts': `
const QUEUE = 'emails.send-welcome';
@Worker()
export class MailWorker {
  @OnJob(QUEUE, { concurrency: 5 }) send(): Promise<void> { return x(); }
}
`,
      'device.subscriber.ts': `
import { FILTERS } from './topics.ts';
@MqttSubscriber()
export class DeviceSubscriber {
  @OnTopic(FILTERS, { qos: 1 }) received(): Promise<void> { return x(); }
}
`,
    });
    const { entries } = readManifest(dir);
    const namesOf = (name: string): unknown =>
      entries.find((e) => e.name === name)?.handlers?.map((h) => [h.name, h.unread]);
    testMatch.same(namesOf('OrderListener'), [
      ['orders.order-created', undefined],
      ['orders.order-shipped', undefined],
      ['orders.order-closed', undefined],
      ['orders.order-moved', undefined],
    ]);
    testMatch.same(namesOf('MailWorker'), [['emails.send-welcome', undefined]]);
    testMatch.same(namesOf('DeviceSubscriber'), [
      ['devices/+/telemetry', undefined],
      ['alerts/#', undefined],
    ]);
  });

  test('[cli-t1041] a name that cannot be followed is kept as unread and listed as (unknown)', () => {
    const dir = makePackage({
      'order.listener.ts': `
import { OrderCreated } from '@acme/orders-types';
let moved = 'orders.order-moved';
@Listener()
export class OrderListener {
  @OnEvent('orders.order-paid', OrderCreated, moved) changed(): Promise<void> { return x(); }
}
`,
      'mail.worker.ts': `
@Worker()
export class MailWorker {
  @OnJob(queueOf('welcome')) send(): Promise<void> { return x(); }
}
`,
      'device.subscriber.ts': `
@MqttSubscriber()
export class DeviceSubscriber {
  @OnTopic(['alerts/#', filter]) received(): Promise<void> { return x(); }
}
`,
      'order.ws.ts': `
@WsController()
export class OrderSocket {
  @OnConnect() connected(): Promise<void> { return x(); }
}
`,
    });
    const manifest = readManifest(dir);
    const handlers = manifest.entries.flatMap((e) => e.handlers ?? []);
    testMatch.same(
      handlers
        .filter((h) => h.unread !== undefined)
        .map((h) => [h.kind, h.name, h.unread])
        .sort(),
      [
        ['event', '', 'OrderCreated'],
        ['event', '', 'moved'],
        ['job', '', "queueOf('welcome')"],
        ['topic', '', 'filter'],
      ],
    );
    testMatch.same(
      handlers
        .filter((h) => h.unread === undefined)
        .map((h) => `${h.kind} ${h.name}`)
        .sort(),
      ['connect ', 'event orders.order-paid', 'topic alerts/#'],
    );
    testMatch.same(
      listOf('event', [manifest])
        ?.rows.map((r) => r[2])
        .sort(),
      [
        '(unknown) OrderCreated',
        '(unknown) filter',
        '(unknown) moved',
        'alerts/#',
        'orders.order-paid',
      ],
    );
    testMatch.same(
      listOf('job', [manifest])?.rows.map((r) => r[2]),
      ["(unknown) queueOf('welcome')"],
    );
  });

  test('[cli-t1209] the manifest names the areas of the hub and their channels, by direction', () => {
    const manifest = readManifest(
      makePackage({
        'areas.ts': `
import { hub, hubSigning, type HubArea } from '@leyyo/core';
import { hub as other } from 'another-hub';
const AREA = 'service';
/** The levels of the loggers. */
export const levels: HubArea = {
  name: 'logger',
  declare: () => ({ loggers: [] }),
  channels: [
    { channel: 'logger.levels-changed', mode: 'broadcast', apply: () => undefined },
    { channel: 'logger.levels-changed', mode: 'broadcast', apply: () => undefined },
    { channel: 'logger.levels-changed', mode: 'shared', apply: () => undefined },
  ],
  resync: { channel: 'logger.levels', isOn: () => true, request: () => ({}), apply: () => undefined },
};
export class ServiceArea {
  area(): HubArea {
    return { name: AREA, declare: () => this.made() };
  }
}
hub.area({
  name: 'calls',
  declare: () => {
    resume();
    return undefined;
  },
});
hub.area({
  name: \`\${area}-commands\`,
  channels: [{ channel: \`\${area}.pause\`, mode: 'broadcast', apply: () => undefined }],
});
other.area({ name: 'not-ours' });
export const plain = { name: 'not-an-area' };
`,
        'reports.ts': `
import { hubSigning } from '@leyyo/core';
export const send = (t: unknown): unknown => hubSigning.sendReport(t, 'logger.results', {});
export const sign = (): unknown => hubSigning.signReport('service.reported', {});
export const stray = (t: unknown): unknown => hubSigning.sendReport(t, 'elsewhere.told', {});
`,
      }),
    );
    const areas = manifest.entries.filter((e) => e.kind === 'hub-area');
    testMatch.same(Object.fromEntries(areas.map((e) => [e.name, e.hub])), {
      logger: {
        channels: [
          { name: 'logger.declared', direction: 'upstream' },
          { name: 'logger.levels-changed', direction: 'downstream', mode: 'broadcast' },
          { name: 'logger.levels-changed', direction: 'downstream', mode: 'shared' },
          { name: 'logger.levels', direction: 'request' },
          { name: 'logger.results', direction: 'upstream' },
        ],
      },
      service: {
        channels: [
          { name: 'service.declared', direction: 'upstream' },
          { name: 'service.reported', direction: 'upstream' },
        ],
      },
      calls: { channels: [] },
      '`${area}-commands`': {
        unread: '`${area}-commands`',
        channels: [
          { name: '', unread: '`${area}.pause`', direction: 'downstream', mode: 'broadcast' },
        ],
      },
    });
    assert.equal(areas.find((e) => e.name === 'logger')?.doc, 'The levels of the loggers.');
  });
});
