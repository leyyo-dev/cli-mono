import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { basicKinds, findClass } from './basic.kinds.ts';
import { addTest, docOf, folderOf, needs, type Kind, type KindInput } from './kind.ts';
import { baseWordsOf, camelOf, kebabOf, pascalOf, wordsOf } from './names.ts';

/** A topic (`nam.9.1`): `<domain>.<event-name>`, kebab-case segments, never a `.dlq` of its own. */
const TOPIC = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/;
/** A pub/sub channel a subscriber takes: a topic whose segments may be `*` (one segment). */
const CHANNEL = /^(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|\*)(?:\.(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|\*))+$/;
/** A WebSocket message type: dotted kebab-case segments (`orders.create`). */
const MESSAGE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*$/;
/** A GraphQL or gRPC method name. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A comma list of a flag. */
function listOf(input: KindInput, key: string): string[] {
  return (input.options[key] ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '');
}

/** Checks every value of a list against a pattern. */
function check(values: readonly string[], pattern: RegExp, what: string, example: string): void {
  const wrong = values.filter((v) => !pattern.test(v) || v.endsWith('.dlq'));
  if (wrong.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.generate.invalid-value',
      `Not ${what}: ${wrong.join(', ')}; e.g. ${example}`,
      { values: wrong },
    );
  }
}

/** The method of a topic or a message type: its last segment in camelCase (`orders.order-created` → `orderCreated`). */
function methodOf(name: string): string {
  return camelOf(wordsOf(name.split('.').at(-1) ?? name));
}

/** The DTO of `--dto`, found in `src` or written as an empty DTO next to the file. */
function dtoOf(
  input: KindInput,
  file: string,
): { readonly name: string; readonly line: string } | undefined {
  const given = input.options['dto'];
  if (given === undefined) {
    return undefined;
  }
  const name = `${pascalOf(baseWordsOf(given, 'dto'))}Dto`;
  let dtoFile: string;
  try {
    dtoFile = findClass(input, name);
  } catch {
    basicKinds['dto']?.run({ ...input, name, options: { dir: input.options['dir'] } });
    dtoFile = findClass(input, name);
  }
  return { name, line: `import { ${name} } from '${input.workspace.specifier(file, dtoFile)}';` };
}

/** A method that is not written yet: it fails with a developer error naming it. */
function stub(
  input: KindInput,
  cls: string,
  member: string,
  signature: string,
  doc: string,
): string[] {
  const prefix = input.workspace.fqnPrefix(input.draft);
  return [
    `  /** ${doc} */`,
    `  ${signature} {`,
    '    return Promise.reject(',
    `      new DeveloperError('${prefix}.${kebabOf(wordsOf(cls))}.not-implemented', '${cls}.${member} is not written yet'),`,
    '    );',
    '  }',
  ];
}

/** Writes a host class with its test of the stereotype. */
function emitHost(
  input: KindInput,
  file: string,
  cls: string,
  kind: string,
  lines: readonly string[],
): void {
  input.draft.create(file, `${lines.join('\n')}\n`);
  input.workspace.addExport(input.draft, file, [cls]);
  addTest(
    input,
    file,
    cls,
    [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
    [[`is a ${kind}`, [`expect(stereotypes.of(${cls})?.kind).toBe('${kind}');`]]],
  );
}

/** A listener of broker events: `leyyo generate listener Order --events orders.order-created --dto OrderCreated`. */
const listener: Kind = {
  description:
    'A listener of broker events (@Listener, @OnEvent): --events a.b,c.d [--dto X] [--purpose billing] [--broker main]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'listener');
    const cls = `${pascalOf(words)}Listener`;
    const events = listOf(input, 'events');
    if (events.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-events',
        'A listener needs its topics: --events orders.order-created',
      );
    }
    check(events, TOPIC, 'topics (nam.9)', 'orders.order-created');
    const file = path.join(folderOf(input), `${kebabOf(words)}.listener.ts`);
    const dto = dtoOf(input, file);
    const options = [
      ...(input.options['purpose'] === undefined ? [] : [`purpose: '${input.options['purpose']}'`]),
      ...(input.options['broker'] === undefined ? [] : [`broker: '${input.options['broker']}'`]),
    ];
    const methods = events.flatMap((topic) => [
      `  /** Handles \`${topic}\`. */`,
      `  @OnEvent('${topic}')`,
      ...(dto === undefined ? [] : [`  @Input(${dto.name})`]),
      ...stub(input, cls, methodOf(topic), `${methodOf(topic)}(): Promise<void>`, '').slice(1),
      '',
    ]);
    methods.pop();
    emitHost(input, file, cls, 'listener', [
      `import { DeveloperError${dto === undefined ? '' : ', Input'} } from '@leyyo/core';`,
      `import { Listener, OnEvent } from '@leyyo/broker';`,
      ...(dto === undefined ? [] : [dto.line]),
      '',
      `/** ${docOf(input, [...words, 'events']).replace(/\.$/, '')}: ${events.map((e) => `\`${e}\``).join(', ')}. */`,
      `@Listener(${options.length === 0 ? '' : `{ ${options.join(', ')} }`})`,
      `export class ${cls} {`,
      ...methods,
      '}',
    ]);
    needs(input, '@leyyo/broker');
  },
};

/** A producer of broker events: `leyyo generate producer Order --events orders.order-created --dto OrderCreated`. */
const producer: Kind = {
  description:
    'A producer of broker events (@Producer, @Publish): --events a.b,c.d [--dto X] [--broker main]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'producer');
    const cls = `${pascalOf(words)}Producer`;
    const events = listOf(input, 'events');
    if (events.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-events',
        'A producer needs its topics: --events orders.order-created',
      );
    }
    check(events, TOPIC, 'topics (nam.9)', 'orders.order-created');
    const file = path.join(folderOf(input), `${kebabOf(words)}.producer.ts`);
    const dto = dtoOf(input, file);
    const broker = input.options['broker'];
    const methods = events.flatMap((topic) => [
      `  /** Publishes \`${topic}\`. */`,
      `  @Publish('${topic}')`,
      ...(dto === undefined ? [] : [`  @Input(${dto.name})`]),
      `  ${methodOf(topic)}(data: ${dto?.name ?? 'unknown'}, options?: ProduceOptions): Promise<void> {`,
      '    return published(data, options);',
      '  }',
      '',
    ]);
    methods.pop();
    emitHost(input, file, cls, 'producer', [
      ...(dto === undefined ? [] : [`import { Input } from '@leyyo/core';`]),
      `import { Producer, Publish, published, type ProduceOptions } from '@leyyo/broker';`,
      ...(dto === undefined ? [] : [dto.line]),
      '',
      `/** ${docOf(input, [...words, 'events']).replace(/\.$/, '')}: ${events.map((e) => `\`${e}\``).join(', ')}. */`,
      `@Producer(${broker === undefined ? '' : `{ broker: '${broker}' }`})`,
      `export class ${cls} {`,
      ...methods,
      '}',
    ]);
    needs(input, '@leyyo/broker');
  },
};

/** The method of a channel: its last segment that is not `*` (`settings.*` → `settings`). */
function channelMethodOf(channel: string): string {
  return methodOf(
    channel
      .split('.')
      .filter((s) => s !== '*')
      .join('.'),
  );
}

/** A subscriber of pub/sub channels: `leyyo generate subscriber LocalCache --channels caches.entry-changed`. */
const subscriber: Kind = {
  description:
    'A subscriber of pub/sub channels (@Subscriber, @OnChannel): --channels a.b,c.* [--dto X] [--pubsub events]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'subscriber');
    const cls = `${pascalOf(words)}Subscriber`;
    const channels = listOf(input, 'channels');
    if (channels.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-channels',
        'A subscriber needs its channels: --channels caches.entry-changed',
      );
    }
    check(channels, CHANNEL, 'channels (nam.9, * for one segment)', 'caches.entry-changed');
    const file = path.join(folderOf(input), `${kebabOf(words)}.subscriber.ts`);
    const dto = dtoOf(input, file);
    const pubsub = input.options['pubsub'];
    const methods = channels.flatMap((channel) => [
      `  /** Handles \`${channel}\`. */`,
      `  @OnChannel('${channel}')`,
      ...(dto === undefined ? [] : [`  @Input(${dto.name})`]),
      ...stub(
        input,
        cls,
        channelMethodOf(channel),
        `${channelMethodOf(channel)}(): Promise<void>`,
        '',
      ).slice(1),
      '',
    ]);
    methods.pop();
    emitHost(input, file, cls, 'subscriber', [
      `import { DeveloperError${dto === undefined ? '' : ', Input'} } from '@leyyo/core';`,
      `import { OnChannel, Subscriber } from '@leyyo/pubsub';`,
      ...(dto === undefined ? [] : [dto.line]),
      '',
      `/** ${docOf(input, [...words, 'messages']).replace(/\.$/, '')}: ${channels.map((c) => `\`${c}\``).join(', ')}. */`,
      `@Subscriber(${pubsub === undefined ? '' : `{ pubsub: '${pubsub}' }`})`,
      `export class ${cls} {`,
      ...methods,
      '}',
    ]);
    needs(input, '@leyyo/pubsub');
  },
};

/** A publisher to pub/sub channels: `leyyo generate publisher LocalCache --channels caches.entry-changed`. */
const publisher: Kind = {
  description:
    'A publisher to pub/sub channels (@Publisher, @Emit): --channels a.b,c.d [--dto X] [--pubsub events]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'publisher');
    const cls = `${pascalOf(words)}Publisher`;
    const channels = listOf(input, 'channels');
    if (channels.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-channels',
        'A publisher needs its channels: --channels caches.entry-changed',
      );
    }
    check(channels, TOPIC, 'channels (nam.9)', 'caches.entry-changed');
    const file = path.join(folderOf(input), `${kebabOf(words)}.publisher.ts`);
    const dto = dtoOf(input, file);
    const pubsub = input.options['pubsub'];
    const methods = channels.flatMap((channel) => [
      `  /** Publishes to \`${channel}\`. */`,
      `  @Emit('${channel}')`,
      ...(dto === undefined ? [] : [`  @Input(${dto.name})`]),
      `  ${methodOf(channel)}(data: ${dto?.name ?? 'unknown'}, options?: EmitOptions): Promise<void> {`,
      '    return emitted(data, options);',
      '  }',
      '',
    ]);
    methods.pop();
    emitHost(input, file, cls, 'publisher', [
      ...(dto === undefined ? [] : [`import { Input } from '@leyyo/core';`]),
      `import { Emit, emitted, Publisher, type EmitOptions } from '@leyyo/pubsub';`,
      ...(dto === undefined ? [] : [dto.line]),
      '',
      `/** ${docOf(input, [...words, 'messages']).replace(/\.$/, '')}: ${channels.map((c) => `\`${c}\``).join(', ')}. */`,
      `@Publisher(${pubsub === undefined ? '' : `{ pubsub: '${pubsub}' }`})`,
      `export class ${cls} {`,
      ...methods,
      '}',
    ]);
    needs(input, '@leyyo/pubsub');
  },
};

/** A scheduled job: `leyyo generate scheduler Invoice --pattern "0 3 * * *"`. */
const scheduler: Kind = {
  description:
    'A job run on a schedule (@Scheduler, BaseScheduler): [--pattern "0 3 * * *"] [--on-start]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'scheduler');
    const cls = `${pascalOf(words)}Scheduler`;
    const file = path.join(folderOf(input), `${kebabOf(words)}.scheduler.ts`);
    const options = [
      ...(input.options['pattern'] === undefined ? [] : [`pattern: '${input.options['pattern']}'`]),
      ...(input.options['on-start'] === 'true' ? ['shouldRunOnStart: true'] : []),
    ];
    emitHost(input, file, cls, 'scheduler', [
      `import { DeveloperError } from '@leyyo/core';`,
      `import { BaseScheduler, Scheduler, type SchedulerResult } from '@leyyo/scheduler';`,
      '',
      `/** ${docOf(input, [...words, 'job'])} */`,
      `@Scheduler(${options.length === 0 ? '' : `{ ${options.join(', ')} }`})`,
      `export class ${cls} extends BaseScheduler {`,
      ...stub(
        input,
        cls,
        'run',
        'override run(): Promise<SchedulerResult>',
        'One run of the job; answers what it did.',
      ),
      '}',
    ]);
    needs(input, '@leyyo/scheduler');
  },
};

/** A WebSocket controller: `leyyo generate socket Order --messages orders.create,orders.cancel`. */
const socket: Kind = {
  description:
    'A WebSocket controller (@WsController, @OnMessage): --messages a.b,c [--connect] [--disconnect]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'socket');
    const cls = `${pascalOf(words)}Socket`;
    const messages = listOf(input, 'messages');
    check(messages, MESSAGE, 'message types', 'orders.create');
    const file = path.join(folderOf(input), `${kebabOf(words)}.socket.ts`);
    const isConnect = input.options['connect'] === 'true';
    const isDisconnect = input.options['disconnect'] === 'true';
    const members = [
      ...messages.map((m) => [
        `  /** Takes \`${m}\`; its result is the answer. */`,
        `  @OnMessage('${m}')`,
        ...stub(input, cls, methodOf(m), `${methodOf(m)}(): Promise<unknown>`, '').slice(1),
      ]),
      ...(isConnect
        ? [
            [
              `  /** Runs when a connection opens; what it sets reaches every message of the connection. */`,
              '  @OnConnect()',
              ...stub(input, cls, 'connected', 'connected(): Promise<void>', '').slice(1),
            ],
          ]
        : []),
      ...(isDisconnect
        ? [
            [
              `  /** Runs when a connection closed. */`,
              '  @OnDisconnect()',
              ...stub(input, cls, 'disconnected', 'disconnected(): Promise<void>', '').slice(1),
            ],
          ]
        : []),
    ];
    const used = [
      'WsController',
      ...(messages.length > 0 ? ['OnMessage'] : []),
      ...(isConnect ? ['OnConnect'] : []),
      ...(isDisconnect ? ['OnDisconnect'] : []),
    ];
    emitHost(input, file, cls, 'ws-controller', [
      ...(members.length === 0 ? [] : [`import { DeveloperError } from '@leyyo/core';`]),
      `import { ${used.sort().join(', ')} } from '@leyyo/websocket';`,
      '',
      `/** ${docOf(input, [...words, 'messages'])} */`,
      '@WsController()',
      members.length === 0
        ? `export class ${cls} {}`
        : [`export class ${cls} {`, members.map((m) => m.join('\n')).join('\n\n'), '}'].join('\n'),
    ]);
    needs(input, '@leyyo/websocket');
  },
};

/** A gRPC controller: `leyyo generate grpc Order --service OrderService --from gen/order_pb.ts --methods getOrder`. */
const grpc: Kind = {
  description:
    'A gRPC controller (@GrpcController, @GrpcMethod) of a service generated from its .proto: --service OrderService --from gen/order_pb.ts --methods getOrder,listOrders',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'grpc');
    const cls = `${pascalOf(words)}Grpc`;
    const service = input.options['service'];
    const from = input.options['from'];
    if (service === undefined || from === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-service',
        'A gRPC controller needs its generated service: --service OrderService --from gen/order_pb.ts',
      );
    }
    const methods = listOf(input, 'methods');
    check(methods, NAME, 'gRPC method names', 'getOrder');
    const file = path.join(folderOf(input), `${kebabOf(words)}.grpc.ts`);
    const serviceFile = input.workspace.src(from);
    if (!input.draft.exists(serviceFile)) {
      input.notes.push(`${from} is not in src yet; generate it from the .proto (buf generate)`);
    }
    const members = methods.map((m) => [
      `  /** Serves \`${m}\` of \`${service}\`. */`,
      `  @GrpcMethod('${m}')`,
      ...stub(input, cls, m, `${m}(): Promise<unknown>`, '').slice(1),
    ]);
    emitHost(input, file, cls, 'grpc-controller', [
      ...(members.length === 0 ? [] : [`import { DeveloperError } from '@leyyo/core';`]),
      `import { GrpcController${members.length === 0 ? '' : ', GrpcMethod'} } from '@leyyo/grpc';`,
      `import { ${service} } from '${input.workspace.specifier(file, serviceFile)}';`,
      '',
      `/** Serves \`${service}\`. */`,
      `@GrpcController(${service})`,
      members.length === 0
        ? `export class ${cls} {}`
        : [`export class ${cls} {`, members.map((m) => m.join('\n')).join('\n\n'), '}'].join('\n'),
    ]);
    needs(input, '@leyyo/grpc');
  },
};

/** The kinds of the transports: broker events, jobs, WebSocket and gRPC (GraphQL: `graphqlKinds`). */
export const transportKinds: Readonly<Record<string, Kind>> = {
  listener,
  producer,
  subscriber,
  publisher,
  scheduler,
  socket,
  grpc,
};
