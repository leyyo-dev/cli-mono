import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listOf, manifestProblems, readManifest } from '@leyyo/cli-manifest';

/** A package with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-transport-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/sales' }));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'src', file)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', file), content);
  }
  return dir;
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

describe('[7.1] transport hosts', () => {
  it('[7.1.1] the manifest reads listeners, producers, schedulers, WebSocket and gRPC controllers', () => {
    const manifest = readManifest(makePackage(FILES));
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    expect(manifest.entries.map((e) => `${e.kind} ${e.name}`).sort()).toEqual([
      'grpc-controller OrderGrpc',
      'listener OrderListener',
      'producer OrderProducer',
      'scheduler InvoiceScheduler',
      'ws-controller OrderSocket',
    ]);
    expect(byName['OrderListener']?.handlers).toEqual([
      { member: 'changed', kind: 'event', name: 'orders.order-created', input: 'OrderDto' },
      { member: 'changed', kind: 'event', name: 'orders.order-paid', input: 'OrderDto' },
    ]);
    expect(byName['InvoiceScheduler']?.pattern).toBe('0 3 * * *');
    expect(byName['OrderGrpc']).toMatchObject({
      service: 'OrderService',
      handlers: [{ member: 'getOrder', kind: 'grpc', name: 'getOrder', input: undefined }],
    });
    expect(byName['OrderSocket']?.handlers?.map((h) => `${h.kind}:${h.name}`)).toEqual([
      'message:orders.create',
      'connect:',
    ]);
  });

  it('[7.1.2] listings of events, schedulers, sockets and gRPC methods', () => {
    const manifest = readManifest(makePackage(FILES));
    expect(listOf('events', [manifest])?.rows.map((r) => r.slice(1, 4).join(' '))).toEqual([
      'listen orders.order-created OrderListener.changed',
      'listen orders.order-paid OrderListener.changed',
      'publish orders.order-created OrderProducer.created',
      'publish Orders_Bad OrderProducer.bad',
    ]);
    expect(listOf('schedulers', [manifest])?.rows).toEqual([
      ['@acme/sales', 'InvoiceScheduler', '0 3 * * *', 'src/invoice.scheduler.ts:1'],
    ]);
    expect(listOf('sockets', [manifest])?.rows.map((r) => r[1])).toEqual(['message', 'connect']);
    expect(listOf('grpc', [manifest])?.rows).toEqual([
      ['@acme/sales', 'OrderService', 'getOrder', 'OrderGrpc.getOrder'],
    ]);
  });

  it('[7.1.3] topics follow nam.9 and the files their stereotype', () => {
    const dir = makePackage(FILES);
    expect(
      manifestProblems(dir, readManifest(dir))
        .map((p) => `${p.rule} ${p.file}`)
        .sort(),
    ).toEqual(['g:fil.1.1 src/order.ts', 'g:nam.9.1 src/order.producer.ts']);
  });

  it('[7.1.4] pub/sub subscribers and publishers are events too; their channels follow nam.9', () => {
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
    expect(manifest.entries.map((e) => `${e.kind} ${e.name}`).sort()).toEqual([
      'publisher LocalCachePublisher',
      'subscriber LocalCacheSubscriber',
    ]);
    expect(
      listOf('events', [manifest])
        ?.rows.map((r) => r.slice(1, 4).join(' '))
        .sort(),
    ).toEqual([
      'emit caches.entry-changed LocalCachePublisher.changed',
      'subscribe Caches.Bad LocalCacheSubscriber.bad',
      'subscribe caches.entry-changed LocalCacheSubscriber.changed',
      'subscribe settings.* LocalCacheSubscriber.changed',
    ]);
    expect(manifestProblems(dir, manifest).map((p) => `${p.rule} ${p.file}`)).toEqual([
      'g:nam.9.1 src/local-cache.subscriber.ts',
    ]);
  });
  it('[7.1.5] MQTT subscribers and publishers are events too; their topics follow nam.2.1', () => {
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
    expect(manifest.entries.map((e) => `${e.kind} ${e.name}`).sort()).toEqual([
      'mqtt-publisher CommandPublisher',
      'mqtt-subscriber TelemetrySubscriber',
    ]);
    expect(
      listOf('events', [manifest])
        ?.rows.map((r) => r.slice(1, 4).join(' '))
        .sort(),
    ).toEqual([
      'publish devices/+/x CommandPublisher.bad',
      'publish devices/{deviceId}/commands CommandPublisher.send',
      'subscribe alerts/# TelemetrySubscriber.alert',
      'subscribe devices.bad TelemetrySubscriber.bad',
      'subscribe devices/+/telemetry TelemetrySubscriber.received',
      'subscribe meters/+/reading TelemetrySubscriber.alert',
    ]);
    expect(
      manifestProblems(dir, manifest)
        .map((p) => `${p.rule} ${p.file}`)
        .sort(),
    ).toEqual(['nam.2.1 src/command.publisher.ts', 'nam.2.1 src/telemetry.subscriber.ts']);
  });

  it('[7.1.6] queue workers and dispatchers are listed as jobs; their queues follow nam.9', () => {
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
    expect(manifest.entries.map((e) => `${e.kind} ${e.name}`).sort()).toEqual([
      'dispatcher MailDispatcher',
      'worker WelcomeMailWorker',
    ]);
    expect(
      listOf('jobs', [manifest])
        ?.rows.map((r) => r.slice(1).join(' '))
        .sort(),
    ).toEqual([
      'enqueue emails.send-welcome MailDispatcher.sendWelcome WelcomeDto',
      'run Emails_Bad WelcomeMailWorker.bad ',
      'run emails.send-welcome WelcomeMailWorker.send WelcomeDto',
    ]);
    expect(
      manifestProblems(dir, manifest)
        .map((p) => `${p.rule} ${p.file}`)
        .sort(),
    ).toEqual(['g:fil.1.1 src/mail.ts', 'g:nam.9.1 src/welcome-mail.worker.ts']);
  });

  it('[7.1.7] a decorator counts only when it comes from its leyyo package (prd.4.4)', () => {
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
    expect(listeners.sort()).toEqual(['FromProject', 'Ours']);
    const ours = manifest.entries.find((e) => e.name === 'Ours');
    expect(ours?.handlers).toEqual([
      { member: 'changed', kind: 'event', name: 'orders.order-created', input: undefined },
    ]);
  });
});
