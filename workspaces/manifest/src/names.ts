/**
 * The naming checks of single source files, without ts-morph: the file a class of a stereotype
 * lives in (`g:fil.1.1`, `env.3.1`), the names of topics, channels and queues (`g:nam.9.1`,
 * `nam.2.1`), the keys of developer errors and warnings (`err.2.2`, `err.9.2`) and FQNs written by
 * hand. The ESLint rules of `@leyyo/cli-eslint` run them on the AST of a file, and `leyyo doctor`
 * runs those rules, so the editor, the doctor and CI say the same
 * (`@leyyo/cli-manifest/names`). It imports nothing.
 */

/** The dotted suffix of the file of each stereotype that has one (`service` → `*.service.ts`). */
export const FILE_SUFFIXES: Readonly<Record<string, string>> = {
  service: 'service',
  dto: 'dto',
  config: 'config',
  settings: 'settings',
  error: 'error',
  command: 'command',
  asl: 'ctx',
  controller: 'controller',
  remote: 'remote',
  contract: 'api',
  resolver: 'resolver',
  listener: 'listener',
  producer: 'producer',
  subscriber: 'subscriber',
  publisher: 'publisher',
  'mqtt-subscriber': 'subscriber',
  'mqtt-publisher': 'publisher',
  worker: 'worker',
  dispatcher: 'dispatcher',
  scheduler: 'scheduler',
  'ws-controller': 'socket',
  'grpc-controller': 'grpc',
};

/** The stereotypes given to classes; the others (`asl`, `literal`, ...) are definitions. */
const CLASS_STEREOTYPES = new Set([
  'resolver',
  'listener',
  'producer',
  'subscriber',
  'publisher',
  'mqtt-subscriber',
  'mqtt-publisher',
  'worker',
  'dispatcher',
  'scheduler',
  'ws-controller',
  'grpc-controller',
  'service',
  'dto',
  'entity',
  'config',
  'settings',
  'error',
  'command',
  'controller',
  'remote',
  'contract',
]);

/**
 * The definers whose call is an entry of the manifest, by the kind of entry, and whether the call
 * must be assigned to a constant to count (`const IsEven = defineValidator(...)`).
 */
export const DEFINER_KINDS: Readonly<
  Record<string, { readonly kind: string; readonly isNamed: boolean }>
> = {
  defineValidator: { kind: 'validator', isNamed: true },
  definePipe: { kind: 'pipe', isNamed: true },
  defineEnricher: { kind: 'enricher', isNamed: true },
  defineCheck: { kind: 'check', isNamed: true },
  defineInterceptor: { kind: 'interceptor', isNamed: true },
  'registry.define': { kind: 'decorator', isNamed: true },
  'registry.$leyyo.defineSystem': { kind: 'decorator', isNamed: true },
  defineHost: { kind: 'decorator', isNamed: true },
  defineEndpoint: { kind: 'decorator', isNamed: true },
  defineLiteral: { kind: 'literal', isNamed: false },
  defineEnum: { kind: 'enum', isNamed: false },
  defineType: { kind: 'type', isNamed: false },
  defineRule: { kind: 'rule', isNamed: true },
  defineUnit: { kind: 'unit', isNamed: true },
  defineAslRules: { kind: 'asl', isNamed: true },
  defineView: { kind: 'view', isNamed: true },
  defineGroup: { kind: 'group', isNamed: true },
  'provider.defineArea': { kind: 'area', isNamed: false },
};

/**
 * The calls and decorators whose arguments give an FQN (`@Fqn('…')`, `@Config(FQN.of('…'))`,
 * `defineEnum(X, FQN.of('X'))`, ...); with an `fqn:` property they are the places where an FQN is
 * given. `leyyo/prefer-fqn-of` of `@leyyo/cli-eslint` and the FQN features of `@leyyo/cli-ts` read
 * the same places.
 */
export const FQN_CALLEES: ReadonlySet<string> = new Set([
  'Fqn',
  'ErrorDef',
  'Config',
  'Settings',
  'Entity',
  'defineLiteral',
  'defineEnum',
  'defineRule',
  'defineUnit',
  'defineAslRules',
  'defineView',
  'defineGroup',
  'builtin',
  'token',
]);

/** What a source file holds, as the file-name check sees it. */
export interface FileContent {
  /** The file, relative to its package (`src/orders/order.ts`). */
  readonly file: string;
  /** The number of classes it declares, with a role or not. */
  readonly classes: number;
  /** Its classes with a stereotype and its definitions, in the order of the file. */
  readonly entries: readonly { readonly kind: string; readonly name: string }[];
}

/** A file named against its stereotype, or a config section outside `src/config`. */
export interface FileNameProblem {
  /** `g:fil.1.1` (the suffix) or `env.3.1` (the folder of a config section). */
  readonly rule: 'g:fil.1.1' | 'env.3.1';
  readonly kind: string;
  /** The class or definition it is about. */
  readonly name: string;
  /** The suffix the file should have (`service`), for `g:fil.1.1`. */
  readonly suffix: string;
}

/** The two forms of a key with a fix: one safe enough to apply, one only offered. */
export interface KeyFix {
  /** A fix that changes only the case or the separators the rule names. */
  readonly fix?: string;
  /** A fix that changes more of the key (words split): offered, never applied on its own. */
  readonly suggestion?: string;
}

/** A topic (`g:nam.9.1`): `<domain>.<event-name>`, kebab-case segments. */
const TOPIC = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/;
/** A pub/sub channel a subscriber listens to: a topic whose segments may be `*` (one segment). */
const CHANNEL = /^(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|\*)(?:\.(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|\*))+$/;
/** The first segment of an MQTT topic or filter, its domain (`nam.2.1`): kebab-case. */
const MQTT_DOMAIN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** A segment after it: it may hold ids, so only what MQTT forbids is refused. */
// eslint-disable-next-line no-control-regex -- MQTT forbids NUL in topics
const MQTT_SEGMENT = /^[^\s/+#\u0000]+$/;
/** The key of a developer error (`err.2.2`): dotted kebab-case segments, the package first. */
const ERROR_KEY = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/;
/** The key of a developer warning (`err.9.2`): dot case, as `DeveloperWarning.isKey`. */
const WARNING_KEY = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/;
/** The FQN prefix of `src/namespace.ts`: `export const FQN = defineNamespace('<prefix>')`. */
const NAMESPACE_CALL = /defineNamespace\(\s*['"]([^'"]+)['"]\s*\)/;
/** A namespace derived from the package name: `export const FQN = defineNamespace()`. */
const NAMESPACE_DERIVED = /defineNamespace\(\s*\)/;
/** A derived prefix: dotted identifier segments (`namespaceTool.derive` of `@leyyo/core`). */
const DERIVED_PREFIX = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
/** What `FQN.of('…')` takes: dotted lowercase groups, then a PascalCase name. */
const FQN_REST = /^(?:[a-z][a-z0-9-]*\.)*[A-Z][A-Za-z0-9]*$/;

/** The handler kinds whose name is a topic of `nam.9`, and how each is said. */
const TOPIC_WORDS: Readonly<Record<string, string>> = {
  event: 'topic',
  publish: 'topic',
  emit: 'channel',
  channel: 'channel',
  job: 'queue',
  enqueue: 'queue',
};

/** A topic, channel or queue name that breaks its rule, with a fix when one can be derived. */
export interface TopicProblem {
  /** `g:nam.9.1`, or `nam.2.1` for MQTT. */
  readonly rule: 'g:nam.9.1' | 'nam.2.1';
  /** `topic`, `channel`, `queue`, `filter` (an MQTT filter) or `MQTT topic`. */
  readonly what: string;
  /** The form the rule asks for. */
  readonly expected: string;
  /** The name in that form, when it can be derived. */
  readonly suggestion?: string;
}

/** The naming checks of single source files, shared by ESLint and `leyyo doctor`. */
export interface SourceNames {
  /**
   * The file-name problems of one file: a file whose one class (or, for a definition with a
   * suffix, which has no class) has a stereotype with a suffix is named `<name>.<suffix>.ts`
   * (`g:fil.1.1`), a service also after its role word (`ApiKeyGuard` in `api-key.guard.ts`); a
   * class next to the main class of its file stays (`g:fil.1.4`) and a file of
   * several classes of one kind (`errors.ts`) is left alone. A config section lives in
   * `src/config/` (`env.3.1`). Test helpers shipped in `src/testing/` keep their names.
   */
  fileProblems(content: FileContent): FileNameProblem[];
  /**
   * The problem of the name a transport handler takes, by its kind (`event`, `publish`, `emit`,
   * `channel`, `job`, `enqueue`, `topic`, `publish-topic`); `undefined` when it is fine or the
   * kind names no topic.
   */
  topicProblem(kind: string, name: string): TopicProblem | undefined;
  /** Whether `key` is the key of a developer error (`leyyo.core.dto.no-type`). */
  isErrorKey(key: string): boolean;
  /**
   * The fixes of a developer error key: the kebab-case form as the fix when only the case changes
   * (`Leyyo.Core.No-Type`), as a suggestion when words are split (`leyyo.core.noType`).
   */
  errorKeyFix(key: string): KeyFix;
  /** Whether `key` is the key of a developer warning (`leyyo.core.settings.unmatched`). */
  isWarningKey(key: string): boolean;
  /** The fixes of a developer warning key: `-` to `.` as the fix, lower dot case as a suggestion. */
  warningKeyFix(key: string): KeyFix;
  /**
   * The prefix of `defineNamespace('<prefix>')` in the text of a `src/namespace.ts`; for
   * `defineNamespace()` the one derived from `packageName` (common-220), when it is given.
   */
  fqnPrefixOf(text: string, packageName?: string): string | undefined;
  /** Whether the text of a `src/namespace.ts` derives its prefix: `defineNamespace()`. */
  isNamespaceDerived(text: string): boolean;
  /**
   * The namespace derived from a package name, the rule of `namespaceTool.derive` of
   * `@leyyo/core`: the scope and the name without `@` and dashes (`@acme/sales-api` →
   * `acme.salesapi`, `sales-api` → `salesapi`); `undefined` when the result is no valid prefix.
   * This module imports nothing, so the rule is written here too; a test compares both.
   */
  derivedNamespaceOf(packageName: string): string | undefined;
  /**
   * The argument of `FQN.of(...)` that makes `value` when the package's prefix is `prefix`
   * (`leyyo.sales.OrderStatus` → `OrderStatus`); `undefined` when `value` is no FQN of it.
   */
  fqnRestOf(value: string, prefix: string): string | undefined;
  /**
   * The FQN `fqn` named after `name`, the class or definition it is given to, when its last
   * segment is another name (`velo.orders.Ordr` of `Order` → `velo.orders.Order`, `Ordr` →
   * `Order`); `undefined` when the last segment is `name` already.
   */
  fqnRenamed(fqn: string, name: string): string | undefined;
  /** Words to kebab-case: `OrderCreated` → `order-created`, `Orders_Bad` → `orders-bad`. */
  kebabOf(text: string): string;
}

class SourceNamesImpl implements SourceNames {
  fileProblems(content: FileContent): FileNameProblem[] {
    const { file, entries } = content;
    if (!file.startsWith('src/') || file.startsWith('src/testing/')) {
      return [];
    }
    const kinds = new Set(entries.map((e) => e.kind));
    const problems: FileNameProblem[] = [];
    for (const kind of kinds) {
      const suffix = FILE_SUFFIXES[kind];
      const ofKind = entries.filter((e) => e.kind === kind);
      const main = ofKind[0];
      if (suffix === undefined || main === undefined || ofKind.length > 1 || kinds.size > 1) {
        continue;
      }
      // Only a file whose one class is this one (or, for a definition, a file without classes)
      // is named by it.
      const isAlone = CLASS_STEREOTYPES.has(kind) ? content.classes === 1 : content.classes === 0;
      if (isAlone && !file.endsWith(`.${suffix}.ts`) && !this._isRoleFile(kind, file, main.name)) {
        problems.push({ rule: 'g:fil.1.1', kind, name: main.name, suffix });
      }
    }
    for (const e of entries) {
      if (e.kind === 'config' && !file.startsWith('src/config/')) {
        problems.push({ rule: 'env.3.1', kind: e.kind, name: e.name, suffix: 'config' });
      }
    }
    return problems;
  }

  topicProblem(kind: string, name: string): TopicProblem | undefined {
    if (kind === 'topic' || kind === 'publish-topic') {
      return this._mqttProblem(name, kind === 'topic');
    }
    const what = TOPIC_WORDS[kind];
    if (what === undefined) {
      return undefined;
    }
    const pattern = kind === 'channel' ? CHANNEL : TOPIC;
    const isDlq = (kind === 'event' || kind === 'publish') && name.endsWith('.dlq');
    if (pattern.test(name) && !isDlq) {
      return undefined;
    }
    const expected =
      what === 'queue'
        ? '<domain>.<command> in kebab-case'
        : what === 'channel'
          ? '<domain>.<event-name> in kebab-case'
          : '<domain>.<event-name> in kebab-case (and never .dlq)';
    const derived = name
      .split('.')
      .map((s) => (s === '*' && kind === 'channel' ? s : this.kebabOf(s)))
      .join('.');
    const isGood = pattern.test(derived) && !(isDlq || derived.endsWith('.dlq'));
    return {
      rule: 'g:nam.9.1',
      what,
      expected,
      ...(isGood && derived !== name ? { suggestion: derived } : {}),
    };
  }

  isErrorKey(key: string): boolean {
    return ERROR_KEY.test(key);
  }

  errorKeyFix(key: string): KeyFix {
    const kebab = key
      .split('.')
      .map((s) => this.kebabOf(s))
      .join('.');
    if (!ERROR_KEY.test(kebab)) {
      return {};
    }
    // Only the case changes: no word is split or joined.
    return kebab === key.toLowerCase() ? { fix: kebab } : { suggestion: kebab };
  }

  isWarningKey(key: string): boolean {
    return WARNING_KEY.test(key);
  }

  warningKeyFix(key: string): KeyFix {
    const dotted = key.replaceAll('-', '.');
    if (WARNING_KEY.test(dotted)) {
      return { fix: dotted };
    }
    const lower = key
      .split('.')
      .map((s) => this.kebabOf(s).replaceAll('-', '.'))
      .join('.');
    return WARNING_KEY.test(lower) ? { suggestion: lower } : {};
  }

  fqnPrefixOf(text: string, packageName?: string): string | undefined {
    const given = NAMESPACE_CALL.exec(text)?.[1];
    if (given !== undefined || packageName === undefined || !this.isNamespaceDerived(text)) {
      return given;
    }
    return this.derivedNamespaceOf(packageName);
  }

  isNamespaceDerived(text: string): boolean {
    return NAMESPACE_DERIVED.test(text);
  }

  derivedNamespaceOf(packageName: string): string | undefined {
    const name = packageName.startsWith('@') ? packageName.slice(1) : packageName;
    const prefix = name.replace('/', '.').replaceAll('-', '');
    return DERIVED_PREFIX.test(prefix) ? prefix : undefined;
  }

  fqnRestOf(value: string, prefix: string): string | undefined {
    if (!value.startsWith(`${prefix}.`)) {
      return undefined;
    }
    const rest = value.slice(prefix.length + 1);
    return FQN_REST.test(rest) ? rest : undefined;
  }

  fqnRenamed(fqn: string, name: string): string | undefined {
    const at = fqn.lastIndexOf('.');
    return fqn.slice(at + 1) === name ? undefined : `${fqn.slice(0, at + 1)}${name}`;
  }

  /**
   * Whether a service lives in a file named after its class with its role word as the dotted
   * suffix (`g:fil.1.1`): `ApiKeyGuard` in `api-key.guard.ts`, `OrderRepository` in
   * `order.repository.ts`. `@Injectable` names any role, so `*.service.ts` is not the only right
   * name of a service (cli-546).
   */
  private _isRoleFile(kind: string, file: string, name: string): boolean {
    if (kind !== 'service') {
      return false;
    }
    const words = this.kebabOf(name).split('-');
    const role = words.pop();
    const base = file.slice(file.lastIndexOf('/') + 1);
    return role !== undefined && words.length > 0 && base === `${words.join('-')}.${role}.ts`;
  }

  kebabOf(text: string): string {
    return text
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
      .replace(/[\s_]+/g, '-')
      .toLowerCase()
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  }

  /**
   * An MQTT filter (`isFilter`: `+` for a segment, `#` last) or a topic to publish to: at least
   * two segments separated by `/`, the first one a kebab-case domain (`nam.2.1`).
   */
  private _mqttProblem(name: string, isFilter: boolean): TopicProblem | undefined {
    const segments = name.split('/');
    const [domain = '', ...rest] = segments;
    const isRestGood =
      rest.length > 0 &&
      rest.every(
        (segment, index) =>
          (isFilter && segment === '+') ||
          (isFilter && segment === '#' && index === rest.length - 1) ||
          MQTT_SEGMENT.test(segment),
      );
    if (MQTT_DOMAIN.test(domain) && isRestGood) {
      return undefined;
    }
    const kebab = this.kebabOf(domain);
    return {
      rule: 'nam.2.1',
      what: isFilter ? 'filter' : 'MQTT topic',
      expected: isFilter
        ? '<domain>/<segment>/... with a kebab-case domain (+ for a segment, # last)'
        : '<domain>/<segment>/... with a kebab-case domain, without + or #',
      ...(isRestGood && MQTT_DOMAIN.test(kebab) ? { suggestion: [kebab, ...rest].join('/') } : {}),
    };
  }
}

/** The naming checks of single source files, shared by ESLint and `leyyo doctor`. */
export const sourceNames: SourceNames = new SourceNamesImpl();
