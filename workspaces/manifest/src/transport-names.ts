import { kebabCase } from './kebab-case.ts';

/** A kebab-case name: a segment of a topic, a purpose, a group. */
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** A topic (`g:nam.9.1`): `<domain>.<event-name>`, kebab-case segments. */
const TOPIC = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/;
/** A pub/sub channel a subscriber listens to: a topic whose segments may be `*` (one segment). */
const CHANNEL = /^(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|\*)(?:\.(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|\*))+$/;
/** A level of an MQTT topic after its domain: it may hold ids, so only what MQTT forbids is refused. */
// eslint-disable-next-line no-control-regex -- MQTT forbids NUL in topics
const MQTT_LEVEL = /^[^\s/+#\u0000]+$/;
/** The end of a dead letter topic (`g:nam.9.4`); only the broker library makes and writes one. */
const DLQ = '.dlq';
/** The start of the topics of Leyyo itself (the hook transport); an application names none. */
const LEYYO = 'leyyo.';
/** A segment of a topic that is a version (`v1`, `v2`, `v02`). */
const VERSION_SEGMENT = /^v[0-9]+$/;
/** The version a topic may end with (leyyo `nam.9.1`): `v2`, `v3`, ...; the first has none. */
const TOPIC_VERSION = /^v(?:[2-9]|[1-9][0-9]+)$/;

/** The handler kinds whose name is a dotted topic of `g:nam.9`, and how each is said. */
const TOPIC_WORDS: Readonly<Record<string, string>> = {
  event: 'topic',
  publish: 'topic',
  emit: 'channel',
  channel: 'channel',
  job: 'queue',
  enqueue: 'queue',
};

/** The rule a name of a transport breaks. */
export type TransportNameRule =
  'g:nam.9.1' | 'g:nam.9.4' | 'g:nam.9.6' | 'nam.2.1' | 'nam.2.3' | 'nam.9.1';

/** A name of a transport that breaks its rule, with the fix and, when it can be derived, the right name. */
export interface TopicProblem {
  /** The rule: `g:` for a global one, else leyyo's (`nam.2` for MQTT, `nam.9.1` for versions). */
  readonly rule: TransportNameRule;
  /** `topic`, `channel`, `queue`, `filter` (an MQTT filter), `MQTT topic`, `purpose` or `group`. */
  readonly what: string;
  /** The form the rule asks for. */
  readonly expected: string;
  /** What to do, as a sentence. */
  readonly fix: string;
  /** The name in that form, when it can be derived. */
  readonly suggestion?: string;
}

/**
 * The names a transport takes, checked as `leyyo generate`, ESLint (`leyyo/topic-name`) and
 * `leyyo doctor` check them (cli-10). A check reads the logical name, the one written in the
 * code, by the rule of its transport: a broker topic, a pub/sub channel and a queue are dotted
 * (`g:nam.9.1`), an MQTT topic has `/` levels (`nam.2.1`). The wire form is the driver's: a
 * consumer group `<service-name>.<purpose>` is built by the broker library from the purpose, and
 * a driver writes it as its platform asks (a subscription of Google Pub/Sub per group and topic,
 * a `$share/<group>/...` filter of MQTT), so no check here knows a driver. The checks are those
 * of the base packages (`@leyyo/broker`, `@leyyo/pubsub`, `@leyyo/mqtt`, `@leyyo/queue`), which
 * refuse the same names at start; a version out of place is only warned about there.
 */
export interface TransportNames {
  /**
   * The problem of the name a transport handler takes, by its kind (`event`, `publish`, `emit`,
   * `channel`, `job`, `enqueue`, `topic`, `publish-topic`); `undefined` when it is fine or the
   * kind names no topic. A listener may name a `<topic>.dlq` to handle its dead letters; nothing
   * publishes to one.
   */
  topicProblem(kind: string, name: string): TopicProblem | undefined;
  /**
   * The problem of the name that tells the readers of a topic apart: the `purpose` of a broker
   * listener, the second part of its consumer group `<service-name>.<purpose>` (`g:nam.9.6`; the
   * subscription of Pub/Sub is made from it), or the `group` of an MQTT shared subscription
   * (`nam.2.3`); `undefined` when it is fine.
   */
  groupProblem(kind: 'purpose' | 'group', name: string): TopicProblem | undefined;
}

class TransportNamesImpl implements TransportNames {
  topicProblem(kind: string, name: string): TopicProblem | undefined {
    if (kind === 'topic' || kind === 'publish-topic') {
      return this._mqttProblem(name, kind === 'topic');
    }
    const what = TOPIC_WORDS[kind];
    if (what === undefined) {
      return undefined;
    }
    if (what !== 'topic') {
      return this._dottedProblem(kind, what, name);
    }
    // Dead letters are read like any topic (`@OnEvent('orders.order-created.dlq')`), never written.
    const isDlq = name.endsWith(DLQ);
    const base = isDlq ? name.slice(0, -DLQ.length) : name;
    if (isDlq && kind === 'publish' && TOPIC.test(base)) {
      return {
        rule: 'g:nam.9.4',
        what,
        expected: '<domain>.<event-name> in kebab-case (and never .dlq)',
        fix: `Publish to the topic itself ('${base}'); the broker library moves failed messages to its .dlq, and a listener handles them there.`,
      };
    }
    return (
      this._dottedProblem(kind, what, base) ??
      this._leyyoProblem(what, base) ??
      this._versionProblem(what, base)
    );
  }

  groupProblem(kind: 'purpose' | 'group', name: string): TopicProblem | undefined {
    if (NAME.test(name)) {
      return undefined;
    }
    // A whole group written as the purpose (`billing-service.invoice-generator`): its last part.
    const derived = kebabCase.of(name.slice(name.lastIndexOf('.') + 1));
    const suggestion = NAME.test(derived) ? { suggestion: derived } : {};
    return kind === 'purpose'
      ? {
          rule: 'g:nam.9.6',
          what: 'purpose',
          expected:
            'one kebab-case name, the second part of the consumer group <service-name>.<purpose>',
          fix: "Give only the purpose in kebab-case ('invoice-generator'): the broker library puts the service name before it, and the driver names its group, queue or subscription from both.",
          ...suggestion,
        }
      : {
          rule: 'nam.2.3',
          what: 'group',
          expected: 'one kebab-case name, the shared subscription of MQTT',
          fix: "Name the group in kebab-case ('telemetry-writer'); the driver writes the $share/<group>/... filter itself.",
          ...suggestion,
        };
  }

  /** A dotted name (a topic, a channel, a queue) that is not `<domain>.<name>` in kebab-case. */
  private _dottedProblem(kind: string, what: string, name: string): TopicProblem | undefined {
    const pattern = kind === 'channel' ? CHANNEL : TOPIC;
    if (pattern.test(name)) {
      return undefined;
    }
    const second = what === 'queue' ? 'command' : 'event-name';
    const expected =
      what === 'topic'
        ? '<domain>.<event-name> in kebab-case (and never .dlq)'
        : `<domain>.<${second}> in kebab-case`;
    const derived = name
      .split('.')
      .map((s) => (s === '*' && kind === 'channel' ? s : kebabCase.of(s)))
      .join('.');
    const isGood = pattern.test(derived) && !derived.endsWith(DLQ) && derived !== name;
    const sample =
      what === 'queue'
        ? 'emails.send-welcome'
        : what === 'channel'
          ? 'caches.entry-changed'
          : 'orders.order-created';
    return {
      rule: 'g:nam.9.1',
      what,
      expected,
      fix: `Name the ${what} <domain>.<${second}>: two or more segments in lowercase kebab-case joined with dots, never _ or /: '${isGood ? derived : sample}'.`,
      ...(isGood ? { suggestion: derived } : {}),
    };
  }

  /** A topic of Leyyo's own (`leyyo.`), which the broker library refuses from an application. */
  private _leyyoProblem(what: string, name: string): TopicProblem | undefined {
    if (!name.startsWith(LEYYO)) {
      return undefined;
    }
    const rest = name.slice(LEYYO.length);
    return {
      rule: 'g:nam.9.1',
      what,
      expected: "<domain>.<event-name> of your own domain (leyyo. topics are Leyyo's)",
      fix: `Name the topic after your own domain; topics starting with leyyo. carry the hooks of Leyyo itself${TOPIC.test(rest) ? `: '${rest}'` : ''}.`,
      ...(TOPIC.test(rest) ? { suggestion: rest } : {}),
    };
  }

  /**
   * A version segment out of place (leyyo `nam.9.1`): any but a last `v2`, `v3`, ... after
   * `<domain>.<event-name>`, as the broker library reads it.
   */
  private _versionProblem(what: string, name: string): TopicProblem | undefined {
    const segments = name.split('.');
    const last = segments.length - 1;
    const isMisplaced = (segment: string, index: number): boolean =>
      VERSION_SEGMENT.test(segment) &&
      !(index === last && index >= 2 && TOPIC_VERSION.test(segment));
    if (!segments.some(isMisplaced)) {
      return undefined;
    }
    const derived = segments.filter((s, index) => !isMisplaced(s, index)).join('.');
    const isGood = TOPIC.test(derived);
    return {
      rule: 'nam.9.1',
      what,
      expected:
        '<domain>.<event-name> without a version (only a last v2, v3, ... may stand; never v0 or v1)',
      fix: `Give the version as dataVersion on the same topic${isGood ? ` ('${derived}')` : ''}; end the topic with v2, v3, ... only for a breaking change that consumers cannot read side by side on the old topic.`,
      ...(isGood ? { suggestion: derived } : {}),
    };
  }

  /**
   * An MQTT filter (`isFilter`: `+` for a level, `#` last) or a topic to publish to: at least
   * two levels separated by `/`, the first one a kebab-case domain (`nam.2.1`); the other levels
   * may hold ids (`devices/AB12/telemetry`, a `{deviceId}` the call fills), as `mqttTopic` of
   * `@leyyo/mqtt` takes them.
   */
  private _mqttProblem(name: string, isFilter: boolean): TopicProblem | undefined {
    const [domain = '', ...rest] = name.split('/');
    const isRestGood =
      rest.length > 0 &&
      rest.every(
        (level, index) =>
          (isFilter && level === '+') ||
          (isFilter && level === '#' && index === rest.length - 1) ||
          MQTT_LEVEL.test(level),
      );
    if (NAME.test(domain) && isRestGood) {
      return undefined;
    }
    const kebab = kebabCase.of(domain);
    const isGood = isRestGood && NAME.test(kebab);
    // A dotted topic written for MQTT: its levels are separated by `/` there.
    const slashed = name.replaceAll('.', '/');
    const isDotted = !isGood && !name.includes('/') && TOPIC.test(name);
    const suggestion = isGood ? [kebab, ...rest].join('/') : isDotted ? slashed : undefined;
    return {
      rule: 'nam.2.1',
      what: isFilter ? 'filter' : 'MQTT topic',
      expected: isFilter
        ? '<domain>/<segment>/... with a kebab-case domain (+ for a segment, # last)'
        : '<domain>/<segment>/... with a kebab-case domain, without + or #',
      fix: isFilter
        ? `Separate the levels with / and start with a kebab-case domain; + stands alone for one level, # alone for the last ones: '${suggestion ?? 'devices/+/telemetry'}'.`
        : `Separate the levels with / and start with a kebab-case domain; + and # are only for the filters of a subscriber: '${suggestion ?? 'devices/{deviceId}/commands'}'.`,
      ...(suggestion === undefined ? {} : { suggestion }),
    };
  }
}

/** The names a transport takes: topics, channels, queues, MQTT topics, purposes and groups. */
export const transportNames: TransportNames = new TransportNamesImpl();
