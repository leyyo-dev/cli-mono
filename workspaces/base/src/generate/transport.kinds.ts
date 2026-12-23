import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { transportNames, type TopicProblem } from '@leyyo/cli-manifest/names';
import { basicKinds, findClass } from './basic.kinds.ts';
import { protoImport } from './proto-import.ts';
import { addTest, docOf, folderOf, needs, type Kind, type KindInput, withFqn } from './kind.ts';
import { baseWordsOf, camelOf, kebabOf, pascalOf, wordsOf } from './names.ts';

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
  const wrong = values.filter((v) => !pattern.test(v));
  if (wrong.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.generate.invalid-value',
      `Not ${what}: ${wrong.join(', ')}; e.g. ${example}`,
      {
        values: wrong,
        hint: `Names of ${what} follow the naming rules.`,
        fix: `Write them like ${example}, comma-separated.`,
      },
    );
  }
}

/**
 * Checks the names a transport takes (`transportNames` of `@leyyo/cli-manifest/names`, cli-10): the
 * topics, channels, queues or MQTT topics of a handler kind, each by the rule of its transport.
 * The first wrong name is refused with its rule and its fix.
 */
function checkNames(kind: string, values: readonly string[]): void {
  for (const value of values) {
    refuse(value, transportNames.topicProblem(kind, value));
  }
}

/** Checks a `--purpose` (a broker listener) or a `--group` (an MQTT shared subscription). */
function checkGroup(kind: 'purpose' | 'group', value: string | undefined): void {
  if (value !== undefined) {
    refuse(value, transportNames.groupProblem(kind, value));
  }
}

/** Refuses a name with the problem the check found. */
function refuse(value: string, problem: TopicProblem | undefined): void {
  if (problem === undefined) {
    return;
  }
  throw new DeveloperError(
    'leyyo.cli.generate.invalid-value',
    `The ${problem.what} '${value}' is not ${problem.expected} (${problem.rule})`,
    {
      value,
      rule: problem.rule,
      ...(problem.suggestion === undefined ? {} : { suggestion: problem.suggestion }),
      hint: 'The name is checked as it is written in the code, by the rule of its transport: dotted kebab-case segments for a broker, a pub/sub channel and a queue, / levels for MQTT. The driver writes the name of its platform from it (a subscription, a queue, a $share filter).',
      fix: problem.fix,
    },
  );
}

/** The method of a topic or a message type: its last segment in camelCase (`orders.order-created` → `orderCreated`). */
function methodOf(name: string): string {
  return camelOf(wordsOf(name.split('.').at(-1) ?? name));
}

/**
 * The DTO of `--dto`: an interface of `src` by its name (`BikeRented` or `BikeRentedDto`), checked
 * by its FQN from types.json (`@Input('velo.rentals.BikeRented')`); else a DTO class of `src`, or an
 * empty one written next to the file.
 */
function dtoOf(
  input: KindInput,
  file: string,
): { readonly name: string; readonly line: string; readonly input: string } | undefined {
  const given = input.options['dto'];
  if (given === undefined) {
    return undefined;
  }
  const name = `${pascalOf(baseWordsOf(given, 'dto'))}Dto`;
  for (const candidate of [pascalOf(wordsOf(given)), name]) {
    const found = findInterface(input, candidate);
    if (found !== undefined) {
      return {
        name: candidate,
        line: `import type { ${candidate} } from '${input.workspace.specifier(file, found)}';`,
        input: `'${input.workspace.fqnPrefix(input.draft)}.${candidate}'`,
      };
    }
  }
  let dtoFile: string;
  try {
    dtoFile = findClass(input, name);
  } catch {
    basicKinds['dto']?.run({ ...input, name, options: { dir: input.options['dir'] } });
    dtoFile = findClass(input, name);
  }
  return {
    name,
    line: `import { ${name} } from '${input.workspace.specifier(file, dtoFile)}';`,
    input: name,
  };
}

/** The file in `src` that exports interface `name`, if any. */
function findInterface(input: KindInput, name: string): string | undefined {
  const pattern = new RegExp(`export interface ${name}\\b`);
  return input.workspace.sources(input.draft).find((f) => pattern.test(input.draft.read(f) ?? ''));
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

/** The host kinds whose handlers a security layer guards (`leyyo.core.security.none`). */
const RECEIVERS: ReadonlySet<string> = new Set([
  'listener',
  'subscriber',
  'mqtt-subscriber',
  'worker',
  'scheduler',
  'ws-controller',
  'grpc-controller',
]);

/** Writes a host class, named from the namespace, with its test of the stereotype. */
function emitHost(
  input: KindInput,
  file: string,
  cls: string,
  kind: string,
  lines: readonly string[],
): void {
  input.draft.create(file, `${withFqn(input, file, lines).join('\n')}\n`);
  input.workspace.addExport(input.draft, file, [cls]);
  if (RECEIVERS.has(kind) && !input.workspace.uses('@leyyo/security')) {
    input.notes.push(
      `no security layer yet: ${cls} gets the warning leyyo.core.security.none at start; mark it @Public() of @leyyo/security when it is open on purpose, or attach a security provider`,
    );
  }
  addTest(
    input,
    file,
    cls,
    [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
    [[`is a ${kind}`, [`assert.equal(stereotypes.of(${cls})?.kind, '${kind}');`]]],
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
        {
          hint: 'A listener subscribes to its topics; the generator writes one handler per --events entry.',
          fix: `Name them: leyyo generate listener ${input.name} --events orders.order-created`,
        },
      );
    }
    checkNames('event', events);
    checkGroup('purpose', input.options['purpose']);
    const file = path.join(folderOf(input), `${kebabOf(words)}.listener.ts`);
    const dto = dtoOf(input, file);
    const options = [
      ...(input.options['purpose'] === undefined ? [] : [`purpose: '${input.options['purpose']}'`]),
      ...(input.options['broker'] === undefined ? [] : [`broker: '${input.options['broker']}'`]),
    ];
    const methods = events.flatMap((topic) => [
      `  /** Handles \`${topic}\`. */`,
      `  @OnEvent('${topic}')`,
      ...(dto === undefined ? [] : [`  @Input(${dto.input})`]),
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
        {
          hint: 'A producer sends to its topics; the generator writes one send method per --events entry.',
          fix: `Name them: leyyo generate producer ${input.name} --events orders.order-created`,
        },
      );
    }
    checkNames('publish', events);
    const file = path.join(folderOf(input), `${kebabOf(words)}.producer.ts`);
    const dto = dtoOf(input, file);
    const broker = input.options['broker'];
    const methods = events.flatMap((topic) => [
      `  /** Publishes \`${topic}\`. */`,
      `  @Publish('${topic}')`,
      ...(dto === undefined ? [] : [`  @Input(${dto.input})`]),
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
        {
          hint: 'A subscriber listens to its channels; the generator writes one handler per --channels entry.',
          fix: `Name them: leyyo generate subscriber ${input.name} --channels caches.entry-changed`,
        },
      );
    }
    checkNames('channel', channels);
    const file = path.join(folderOf(input), `${kebabOf(words)}.subscriber.ts`);
    const dto = dtoOf(input, file);
    const pubsub = input.options['pubsub'];
    const methods = channels.flatMap((channel) => [
      `  /** Handles \`${channel}\`. */`,
      `  @OnChannel('${channel}')`,
      ...(dto === undefined ? [] : [`  @Input(${dto.input})`]),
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
        {
          hint: 'A publisher sends to its channels; the generator writes one publish method per --channels entry.',
          fix: `Name them: leyyo generate publisher ${input.name} --channels caches.entry-changed`,
        },
      );
    }
    checkNames('emit', channels);
    const file = path.join(folderOf(input), `${kebabOf(words)}.publisher.ts`);
    const dto = dtoOf(input, file);
    const pubsub = input.options['pubsub'];
    const methods = channels.flatMap((channel) => [
      `  /** Publishes to \`${channel}\`. */`,
      `  @Emit('${channel}')`,
      ...(dto === undefined ? [] : [`  @Input(${dto.input})`]),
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

/** The method of an MQTT topic: its last segment that is not `+`, `#` or `{name}` (`devices/+/telemetry` → `telemetry`). */
function topicMethodOf(topic: string): string {
  const segment =
    topic
      .split('/')
      .filter((s) => s !== '+' && s !== '#' && !s.startsWith('{'))
      .at(-1) ?? topic;
  return camelOf(wordsOf(segment.replaceAll(/[^A-Za-z0-9-]/g, '-')));
}

/** The options of a class decorator, from flags: `{ mqtt: 'main' }`, or nothing. */
function optionsOf(input: KindInput, keys: readonly string[]): string {
  const given = keys.filter((k) => input.options[k] !== undefined);
  return given.length === 0
    ? ''
    : `{ ${given.map((k) => `${k}: '${input.options[k] ?? ''}'`).join(', ')} }`;
}

/** An MQTT subscriber: `leyyo generate mqtt-subscriber Telemetry --topics devices/+/telemetry`. */
const mqttSubscriber: Kind = {
  description:
    'A subscriber of MQTT topics (@MqttSubscriber, @OnTopic): --topics a/+/b,c/# [--dto X] [--qos 1] [--group writers] [--mqtt devices]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'subscriber');
    const cls = `${pascalOf(words)}Subscriber`;
    const topics = listOf(input, 'topics');
    if (topics.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-topics',
        'An MQTT subscriber needs its filters: --topics devices/+/telemetry',
        {
          hint: 'An MQTT subscriber listens to its topic filters; the generator writes one handler per --topics entry.',
          fix: `Name them: leyyo generate mqtt-subscriber ${input.name} --topics devices/+/telemetry`,
        },
      );
    }
    checkNames('topic', topics);
    checkGroup('group', input.options['group']);
    const file = path.join(folderOf(input), `${kebabOf(words)}.subscriber.ts`);
    const dto = dtoOf(input, file);
    const qos = input.options['qos'];
    const group = input.options['group'];
    const spec = [
      ...(qos === undefined ? [] : [`qos: ${qos}`]),
      ...(group === undefined ? [] : [`group: '${group}'`]),
    ];
    const methods = topics.flatMap((topic) => [
      `  /** Handles \`${topic}\`. */`,
      `  @OnTopic('${topic}'${spec.length === 0 ? '' : `, { ${spec.join(', ')} }`})`,
      ...(dto === undefined ? [] : [`  @Input(${dto.input})`]),
      ...stub(
        input,
        cls,
        topicMethodOf(topic),
        `${topicMethodOf(topic)}(): Promise<void>`,
        '',
      ).slice(1),
      '',
    ]);
    methods.pop();
    emitHost(input, file, cls, 'mqtt-subscriber', [
      `import { DeveloperError${dto === undefined ? '' : ', Input'} } from '@leyyo/core';`,
      `import { MqttSubscriber, OnTopic } from '@leyyo/mqtt';`,
      ...(dto === undefined ? [] : [dto.line]),
      '',
      `/** ${docOf(input, [...words, 'messages']).replace(/\.$/, '')}: ${topics.map((t) => `\`${t}\``).join(', ')}. */`,
      `@MqttSubscriber(${optionsOf(input, ['mqtt'])})`,
      `export class ${cls} {`,
      ...methods,
      '}',
    ]);
    needs(input, '@leyyo/mqtt');
  },
};

/** An MQTT publisher: `leyyo generate mqtt-publisher Command --topics devices/{deviceId}/commands`. */
const mqttPublisher: Kind = {
  description:
    'A publisher to MQTT topics (@MqttPublisher, @PublishTopic): --topics a/{id}/b [--dto X] [--qos 1] [--retain] [--mqtt devices]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'publisher');
    const cls = `${pascalOf(words)}Publisher`;
    const topics = listOf(input, 'topics');
    if (topics.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-topics',
        'An MQTT publisher needs its topics: --topics devices/{deviceId}/commands',
        {
          hint: 'An MQTT publisher sends to its topics; the generator writes one publish method per --topics entry.',
          fix: `Name them: leyyo generate mqtt-publisher ${input.name} --topics devices/{deviceId}/commands`,
        },
      );
    }
    checkNames('publish-topic', topics);
    const file = path.join(folderOf(input), `${kebabOf(words)}.publisher.ts`);
    const dto = dtoOf(input, file);
    const qos = input.options['qos'];
    const spec = [
      ...(qos === undefined ? [] : [`qos: ${qos}`]),
      ...(input.options['retain'] === 'true' ? ['retain: true'] : []),
    ];
    const methods = topics.flatMap((topic) => [
      `  /** Publishes to \`${topic}\`. */`,
      `  @PublishTopic('${topic}'${spec.length === 0 ? '' : `, { ${spec.join(', ')} }`})`,
      ...(dto === undefined ? [] : [`  @Input(${dto.input})`]),
      `  ${topicMethodOf(topic)}(data: ${dto?.name ?? 'unknown'}, options?: PublishTopicOptions): Promise<void> {`,
      '    return publishedTopic(data, options);',
      '  }',
      '',
    ]);
    methods.pop();
    emitHost(input, file, cls, 'mqtt-publisher', [
      ...(dto === undefined ? [] : [`import { Input } from '@leyyo/core';`]),
      `import { MqttPublisher, PublishTopic, publishedTopic, type PublishTopicOptions } from '@leyyo/mqtt';`,
      ...(dto === undefined ? [] : [dto.line]),
      '',
      `/** ${docOf(input, [...words, 'messages']).replace(/\.$/, '')}: ${topics.map((t) => `\`${t}\``).join(', ')}. */`,
      `@MqttPublisher(${optionsOf(input, ['mqtt'])})`,
      `export class ${cls} {`,
      ...methods,
      '}',
    ]);
    needs(input, '@leyyo/mqtt');
  },
};

/** A queue worker: `leyyo generate worker WelcomeMail --queues emails.send-welcome --dto SendWelcome`. */
const worker: Kind = {
  description:
    'A worker of queue jobs (@Worker, @OnJob): --queues a.b,c.d [--dto X] [--concurrency 5] [--connection jobs]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'worker');
    const cls = `${pascalOf(words)}Worker`;
    const queues = listOf(input, 'queues');
    if (queues.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-queues',
        'A worker needs its queues: --queues emails.send-welcome',
        {
          hint: 'A worker takes jobs from its queues; the generator writes one handler per --queues entry.',
          fix: `Name them: leyyo generate worker ${input.name} --queues emails.send-welcome`,
        },
      );
    }
    checkNames('job', queues);
    const file = path.join(folderOf(input), `${kebabOf(words)}.worker.ts`);
    const dto = dtoOf(input, file);
    const concurrency = input.options['concurrency'];
    const methods = queues.flatMap((queue) => [
      `  /** Runs the jobs of \`${queue}\`. */`,
      `  @OnJob('${queue}'${concurrency === undefined ? '' : `, { concurrency: ${concurrency} }`})`,
      ...(dto === undefined ? [] : [`  @Input(${dto.input})`]),
      ...stub(input, cls, methodOf(queue), `${methodOf(queue)}(): Promise<void>`, '').slice(1),
      '',
    ]);
    methods.pop();
    emitHost(input, file, cls, 'worker', [
      `import { DeveloperError${dto === undefined ? '' : ', Input'} } from '@leyyo/core';`,
      `import { OnJob, Worker } from '@leyyo/queue';`,
      ...(dto === undefined ? [] : [dto.line]),
      '',
      `/** ${docOf(input, [...words, 'jobs']).replace(/\.$/, '')}: ${queues.map((q) => `\`${q}\``).join(', ')}. */`,
      `@Worker(${optionsOf(input, ['connection'])})`,
      `export class ${cls} {`,
      ...methods,
      '}',
    ]);
    needs(input, '@leyyo/queue');
  },
};

/** A queue dispatcher: `leyyo generate dispatcher Mail --queues emails.send-welcome --dto SendWelcome`. */
const dispatcher: Kind = {
  description:
    'A dispatcher of queue jobs (@Dispatcher, @Enqueue): --queues a.b,c.d [--dto X] [--connection jobs]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'dispatcher');
    const cls = `${pascalOf(words)}Dispatcher`;
    const queues = listOf(input, 'queues');
    if (queues.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-queues',
        'A dispatcher needs its queues: --queues emails.send-welcome',
        {
          hint: 'A dispatcher adds jobs to its queues; the generator writes one method per --queues entry.',
          fix: `Name them: leyyo generate dispatcher ${input.name} --queues emails.send-welcome`,
        },
      );
    }
    checkNames('enqueue', queues);
    const file = path.join(folderOf(input), `${kebabOf(words)}.dispatcher.ts`);
    const dto = dtoOf(input, file);
    const methods = queues.flatMap((queue) => [
      `  /** Adds a job to \`${queue}\`; answers its id. */`,
      `  @Enqueue('${queue}')`,
      ...(dto === undefined ? [] : [`  @Input(${dto.input})`]),
      `  ${methodOf(queue)}(data: ${dto?.name ?? 'unknown'}, options?: DispatchOptions): Promise<string> {`,
      '    return enqueued(data, options);',
      '  }',
      '',
    ]);
    methods.pop();
    emitHost(input, file, cls, 'dispatcher', [
      ...(dto === undefined ? [] : [`import { Input } from '@leyyo/core';`]),
      `import { Dispatcher, Enqueue, enqueued, type DispatchOptions } from '@leyyo/queue';`,
      ...(dto === undefined ? [] : [dto.line]),
      '',
      `/** ${docOf(input, [...words, 'jobs']).replace(/\.$/, '')}: ${queues.map((q) => `\`${q}\``).join(', ')}. */`,
      `@Dispatcher(${optionsOf(input, ['connection'])})`,
      `export class ${cls} {`,
      ...methods,
      '}',
    ]);
    needs(input, '@leyyo/queue');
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

/**
 * A gRPC controller: of a service generated from its .proto (`--service OrderService --from
 * gen/order_pb.ts --methods getOrder`), or of a code-first contract (`--contract OrderGrpcApi`).
 */
const grpc: Kind = {
  description:
    'A gRPC controller (@GrpcController) of a service generated from its .proto: --service OrderService --from gen/order_pb.ts --methods getOrder,listOrders; or of a code-first contract: --contract OrderGrpcApi',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'grpc');
    const cls = `${pascalOf(words)}Grpc`;
    const file = path.join(folderOf(input), `${kebabOf(words)}.grpc.ts`);
    const contract = input.options['contract'];
    if (contract !== undefined) {
      const contractFile = findClass(input, contract);
      emitHost(input, file, cls, 'grpc-controller', [
        `import { GrpcController } from '@leyyo/grpc';`,
        `import { ${contract} } from '${input.workspace.specifier(file, contractFile)}';`,
        '',
        `/** Serves \`${contract}\`: override its @Rpc methods; they take and give its DTOs. */`,
        `@GrpcController(${contract})`,
        `export class ${cls} extends ${contract} {}`,
      ]);
      input.notes.push(`override the @Rpc methods of ${contract} in ${cls}`);
      needs(input, '@leyyo/grpc');
      return;
    }
    const service = input.options['service'];
    const from = input.options['from'];
    if (service === undefined || from === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-service',
        'A gRPC controller needs its generated service (--service OrderService --from gen/order_pb.ts) or its contract (--contract OrderGrpcApi)',
        {
          hint: 'A gRPC controller serves a service generated from a .proto (--service names it, --from is its file in src) or a code-first contract (--contract).',
          fix: `Give one of them: leyyo generate grpc ${input.name} --service OrderService --from gen/order_pb.ts, or --contract OrderGrpcApi`,
        },
      );
    }
    const methods = listOf(input, 'methods');
    check(methods, NAME, 'gRPC method names', 'getOrder');
    const serviceFile = input.workspace.src(from);
    if (!input.draft.exists(serviceFile)) {
      input.notes.push(`${from} is not in src yet; generate it from the .proto (leyyo proto)`);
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

/** A gRPC package: dotted lower-case parts with a version (`orders.v1`). */
const PACKAGE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
/** How a method streams: the suffix of `--methods watch:server`. */
const STREAMS = ['server', 'client', 'bidi'];

/**
 * A code-first gRPC contract: `leyyo generate grpc-api Order --package orders.v1 --methods
 * getOrder,watchOrders:server`; its test writes the .proto and the numbers (`npm run test:fix`).
 */
const grpcApi: Kind = {
  description:
    'A code-first gRPC contract (@GrpcApi, @Rpc) whose .proto its test writes: --package orders.v1 --methods getOrder,watchOrders:server; or one bound to the service of another .proto, with its DTOs and literals: --from-proto proto/x.proto --service-from gen/x_pb.ts [--service X]',
  /**
   *
   */
  run: (input) => {
    if (input.options['from-proto'] !== undefined) {
      protoImport.run(input);
      return;
    }
    const words = baseWordsOf(input.name, 'grpc-api');
    const cls = `${pascalOf(words)}GrpcApi`;
    const pkg = input.options['package'];
    if (pkg === undefined || !PACKAGE.test(pkg)) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-package',
        'A gRPC contract needs its package with a version: --package orders.v1',
        {
          package: pkg,
          hint: 'The package of the .proto names the service everywhere (orders.v1.OrderService); its last part is its version, so a breaking change gets a new one.',
          fix: `Give it: leyyo generate grpc-api ${input.name} --package orders.v1`,
        },
      );
    }
    const methods = listOf(input, 'methods').map((m) => {
      const [name = '', stream] = m.split(':');
      return { name, stream };
    });
    check(
      methods.map((m) => m.name),
      NAME,
      'gRPC method names',
      'getOrder',
    );
    const service = `${pkg}.${pascalOf(words)}Service`;
    const file = path.join(folderOf(input), `${kebabOf(words)}.grpc-api.ts`);
    const members = methods.map(({ name, stream }) => {
      const isStream = stream !== undefined && STREAMS.includes(stream);
      const options = isStream ? `{ stream: '${stream}' }` : '';
      const inType =
        stream === 'client' || stream === 'bidi' ? 'AsyncIterable<unknown>' : 'unknown';
      const outType =
        stream === 'server' || stream === 'bidi' ? 'AsyncIterable<unknown>' : 'Promise<unknown>';
      return [
        `  /** TODO: what ${name} does (its comment in the .proto). */`,
        `  @Rpc(${options})`,
        `  ${name}(input: ${inType}): ${outType} {`,
        '    return rpcContract(input);',
        '  }',
      ].join('\n');
    });
    input.draft.create(
      file,
      `${withFqn(input, file, [
        `import { GrpcApi, Rpc, rpcContract } from '@leyyo/grpc';`,
        '',
        `/**`,
        ` * The gRPC contract of ${service}, code first: its .proto is written by its test`,
        ` * (\`npm run test:fix\`); add @Input and @Output DTOs to the methods, then pass the`,
        ` * generated numbers: @GrpcApi('${service}', { numbers }).`,
        ` */`,
        `@GrpcApi('${service}')`,
        members.length === 0
          ? `export class ${cls} {}`
          : [`export class ${cls} {`, members.join('\n\n'), '}'].join('\n'),
      ]).join('\n')}\n`,
    );
    input.workspace.addExport(input.draft, file, [cls]);
    addTest(
      input,
      file,
      cls,
      [`import { grpcContract } from '@leyyo/grpc';`, `import { ${cls} } from '<self>';`],
      [
        [
          'its .proto and numbers are up to date',
          [
            `const files = grpcContract.files(${cls});`,
            'await expect(files.proto).toMatchFileSnapshot(`../proto/${files.protoPath}`);',
            'await expect(files.numbers).toMatchFileSnapshot(`../src/gen/${files.numbersPath}`);',
          ],
        ],
      ],
    );
    input.notes.push(
      'run npm run test:fix to write the .proto into proto/ and its numbers into src/gen/; publish proto/ with the package (leyyo rule mon.2.2.8)',
    );
    needs(input, '@leyyo/grpc');
  },
};

/** The kinds of the transports: broker events, pub/sub, MQTT, queue jobs, schedules, WebSocket and gRPC (GraphQL: `graphqlKinds`). */
export const transportKinds: Readonly<Record<string, Kind>> = {
  listener,
  producer,
  subscriber,
  publisher,
  'mqtt-subscriber': mqttSubscriber,
  'mqtt-publisher': mqttPublisher,
  worker,
  dispatcher,
  scheduler,
  socket,
  grpc,
  'grpc-api': grpcApi,
};
