import { baggageCount } from './baggage.ts';
import { i18nDefinitions } from './i18n-definitions.ts';
import type {
  Manifest,
  ManifestEntry,
  ManifestField,
  ManifestHandler,
  ManifestLimits,
} from './manifest.ts';
import { manifestRef } from './manifest-ref.ts';

/**
 * The direction of an event handler in `leyyo list events`: brokers listen and publish, pub/sub
 * subscribes and emits, MQTT subscribes and publishes.
 */
const DIRECTIONS: Readonly<Record<string, string>> = {
  event: 'listen',
  publish: 'publish',
  channel: 'subscribe',
  emit: 'emit',
  topic: 'subscribe',
  'publish-topic': 'publish',
};
/** A table: its column names and its rows of text. */
export interface Listing {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/** How a listing is written: an aligned text table, JSON or a Markdown table. */
export type ListingFormat = 'table' | 'json' | 'md';

/** Whether a handler sends or takes its topic, by the word of `DIRECTIONS`. */
const PRODUCES: ReadonlySet<string> = new Set(['publish', 'emit']);

/**
 * The kinds `listOf` knows, by the word of `leyyo list <word>`: the one list of kind names of the
 * CLI, `leyyo sync` too. `tables` and `i18n` read more than one kind of entry, in `listOf`.
 */
const WORDS: Readonly<Record<string, readonly string[]>> = {
  errors: ['error'],
  literals: ['literal'],
  enums: ['enum'],
  types: ['type'],
  dtos: ['dto'],
  entities: ['entity'],
  schemas: ['dto', 'entity'],
  models: ['entity', 'literal', 'enum'],
  config: ['config'],
  secret: ['config'],
  i18n: [],
  settings: ['settings'],
  contracts: ['contract'],
  routes: ['contract', 'controller'],
  controllers: ['controller'],
  resolvers: ['resolver'],
  tables: [],
  collections: ['service'],
  topics: ['listener', 'producer', 'subscriber', 'publisher', 'mqtt-subscriber', 'mqtt-publisher'],
  events: ['listener', 'producer', 'subscriber', 'publisher', 'mqtt-subscriber', 'mqtt-publisher'],
  jobs: ['worker', 'dispatcher'],
  schedulers: ['scheduler'],
  commands: ['command'],
  sockets: ['ws-controller', 'ws-live'],
  grpc: ['grpc-controller'],
  remotes: ['remote'],
  services: ['service'],
  providers: ['provider', 'area', 'driver'],
  decorators: ['decorator'],
  validators: ['validator'],
  pipes: ['pipe'],
  middleware: ['enricher', 'check', 'interceptor'],
  rules: ['rule'],
  units: ['unit'],
  asl: ['asl'],
  views: ['view', 'group'],
  all: [],
};

/** The words of `leyyo list`. */
export const LIST_WORDS: readonly string[] = Object.keys(WORDS);

/**
 * The leyyo packages whose areas a listing reads (`prd.4.3`): a project with none of them gets an
 * empty listing and a note of why. A word not here reads what every project may have.
 */
export const LIST_COVERS: Readonly<Record<string, readonly string[]>> = {
  events: ['@leyyo/broker', '@leyyo/pubsub', '@leyyo/mqtt'],
  topics: ['@leyyo/broker', '@leyyo/pubsub', '@leyyo/mqtt'],
  tables: ['@leyyo/migrate'],
  collections: ['@leyyo/entity'],
  jobs: ['@leyyo/queue'],
  schedulers: ['@leyyo/scheduler'],
  sockets: ['@leyyo/websocket'],
  grpc: ['@leyyo/grpc'],
  resolvers: ['@leyyo/graphql'],
  entities: ['@leyyo/entity'],
  remotes: ['@leyyo/http'],
};

/**
 * Why a listing is empty, for a note beside it; `undefined` when it is not empty or the word
 * covers no package. `installed` are the packages the project has (its dependencies of every
 * kind and its own names).
 */
export function emptyNoteOf(
  word: string,
  listing: Listing,
  installed: ReadonlySet<string>,
): string | undefined {
  const covers = LIST_COVERS[word];
  if (covers === undefined || listing.rows.length > 0) {
    return undefined;
  }
  const present = covers.filter((p) => installed.has(p));
  return present.length === 0
    ? `list ${word}: this project has none of ${covers.join(', ')}; nothing to list`
    : `list ${word}: ${present.join(', ')} ${present.length === 1 ? 'is' : 'are'} installed, but nothing of ${present.length === 1 ? 'it' : 'them'} is defined`;
}

const where = (e: ManifestEntry): string => `${e.file}:${String(e.line)}`;

/** What `leyyo list` shows for a value the manifest could not read. */
const UNKNOWN = '(unknown)';

/** The name of a handler; `(unknown)` with what the source says for one that could not be read. */
const nameOf = (h: ManifestHandler): string =>
  h.unread === undefined ? h.name : `${UNKNOWN} ${h.unread}`;

/**
 * The rows of a Live plug in `leyyo list sockets`: the reserved types it takes (`message`: `http`
 * with the calls, `subscribe` and `unsubscribe` with the events) and what it sends (`event`:
 * `resync` and the topics, with their permission and isolation). A type whose plug part could
 * not be read is marked `(unknown)`, as is a topic list that could not be read in full.
 */
function liveRows(e: ManifestEntry, pkg: string): string[][] {
  const live = e.live ?? {};
  const handler = `wsLive (${where(e)})`;
  const row = (kind: string, message: string, permission = '', isolation = ''): string[] => [
    pkg,
    kind,
    message,
    handler,
    permission,
    isolation,
  ];
  const marked = (type: string, isOn: boolean | undefined): string[] =>
    isOn === false ? [] : [isOn === true ? type : `${type} ${UNKNOWN}`];
  const rows = [
    ...marked('http', live.calls).map((t) => row('message', t)),
    ...['subscribe', 'unsubscribe'].flatMap((t) =>
      marked(t, live.hasEvents).map((m) => row('message', m)),
    ),
    ...marked('resync', live.hasEvents).map((t) => row('event', t)),
    ...(live.topics ?? []).map((t) =>
      row(
        'event',
        t.name,
        t.permission === undefined
          ? UNKNOWN
          : [t.permission.action, t.permission.resource].filter((p) => p !== undefined).join(' '),
        t.isolation === undefined ? UNKNOWN : t.isolation.join(', '),
      ),
    ),
  ];
  return live.hasEvents !== false && (live.topics === undefined || live.hasUnknownTopics === true)
    ? [...rows, row('event', UNKNOWN, UNKNOWN, UNKNOWN)]
    : rows;
}

/** How `listOf` lists: `leyyo list asl --expand --propagated`. */
export interface ListOptions {
  /** Opens the DTO type of a context field into rows of its fields, from the manifests. */
  readonly isExpanded?: boolean;
  /** Lists only the context fields that go into the `baggage` header, with their worst case. */
  readonly isPropagatedOnly?: boolean;
  /**
   * More manifests the types are read from but not listed (the dependencies, for `--expand`
   * without `--deps`).
   */
  readonly lookup?: readonly Manifest[];
  /** Lists only the topics the packages send to, or only those they take from. */
  readonly direction?: 'produced' | 'consumed';
}

/** The bounds of a field as `maxLength=64, items.maxItems=5`. */
function limitsText(limits: ManifestLimits | undefined, prefix = ''): string {
  if (limits === undefined) {
    return '';
  }
  const parts = [
    ...(limits.maxLength === undefined ? [] : [`${prefix}maxLength=${String(limits.maxLength)}`]),
    ...(limits.maxItems === undefined ? [] : [`${prefix}maxItems=${String(limits.maxItems)}`]),
    ...(['items', 'keys', 'values'] as const).flatMap((part) => {
      const text = limitsText(limits[part], `${prefix}${part}.`);
      return text === '' ? [] : [text];
    }),
  ];
  return parts.join(', ');
}

/** The flags of a context field: `propagate, set-once, attribute=http.route, kinds=http|event`. */
function flagsText(f: ManifestField): string {
  return [
    ...(f.isPropagated === true ? ['propagate'] : []),
    ...(f.isPii === true ? ['pii'] : []),
    ...(f.isRendered === true ? ['render'] : []),
    ...(f.isSetOnce === true ? ['set-once'] : []),
    ...(f.attribute === undefined ? [] : [`attribute=${f.attribute}`]),
    ...(f.kinds === undefined ? [] : [`kinds=${f.kinds.join('|')}`]),
  ].join(', ');
}

/** A DTO with the manifest that defines it. */
interface FoundDto {
  readonly dto: ManifestEntry;
  readonly home: Manifest;
}

/**
 * The DTO a type written in the manifest `home` names: by its FQN, else by its reference there,
 * else by its name in another manifest. A name of several classes names none of them.
 */
function dtoOf(
  type: string | undefined,
  home: Manifest,
  lookup: readonly Manifest[],
): FoundDto | undefined {
  const name = type?.replace(/\s*\|\s*undefined$/, '').trim();
  if (name === undefined || manifestRef.parse(name).kind === 'expression') {
    return undefined;
  }
  const find = (
    manifests: readonly Manifest[],
    isIt: (e: ManifestEntry, m: Manifest) => boolean,
  ): FoundDto | undefined => {
    for (const m of manifests) {
      const dto = m.entries.find((e) => e.fields !== undefined && isIt(e, m));
      if (dto !== undefined) {
        return { dto, home: m };
      }
    }
    return undefined;
  };
  const found =
    find(lookup, (e) => e.fqn === name) ??
    find([home], (e, m) => e.kind !== 'asl' && manifestRef.ofObject(m, e) === name) ??
    find(
      lookup,
      (e, m) => e.kind !== 'asl' && e.name === name && manifestRef.ofObject(m, e) === name,
    );
  return found !== undefined && ['dto', 'entity', 'settings'].includes(found.dto.kind)
    ? found
    : undefined;
}

/** The rows of the fields of a DTO under a context field (`--expand`), nested DTOs too. */
function expandedRows(
  pkg: string,
  key: string,
  type: string | undefined,
  from: Manifest,
  lookup: readonly Manifest[],
  seen: ReadonlySet<ManifestEntry>,
  width: number,
): string[][] {
  const found = dtoOf(type, from, lookup);
  if (found === undefined || seen.has(found.dto)) {
    return [];
  }
  const { dto, home } = found;
  const inner = new Set([...seen, dto]);
  return (dto.fields ?? []).flatMap((f) => [
    [
      pkg,
      `${key}.${f.name}`,
      f.type ?? '',
      ...(width === 6
        ? ['', limitsText(f.limits), dto.fqn ?? label(home, dto)]
        : [limitsText(f.limits), '', '']),
    ],
    ...expandedRows(pkg, `${key}.${f.name}`, f.type, home, lookup, inner, width),
  ]);
}

/** The rows of a `defineAslRules` set: one per field, with its flags, bounds and travel. */
function aslRows(
  e: ManifestEntry,
  m: Manifest,
  options: ListOptions,
  lookup: readonly Manifest[],
): string[][] {
  const pkg = m.package.name;
  const set = e.fqn ?? e.name;
  return (e.fields ?? [])
    .filter((f) => options.isPropagatedOnly !== true || f.isPropagated === true)
    .flatMap((f) => {
      const key = f.propagation?.key ?? `${set}.${f.name}`;
      const row =
        options.isPropagatedOnly === true
          ? [
              pkg,
              key,
              f.type ?? '',
              limitsText(f.limits),
              String(baggageCount.sizeOf(f, pkg, key, lookup).bytes ?? 'unbounded'),
              'machine token, PROPAGATION_TRUSTED_KINDS',
            ]
          : [pkg, key, f.type ?? '', flagsText(f), limitsText(f.limits), set];
      return [
        row,
        ...(options.isExpanded === true
          ? expandedRows(pkg, key, f.type, m, lookup, new Set(), row.length)
          : []),
      ];
    });
}

/** `dryRun` → `--dry-run`. */
const flagOf = (field: string): string =>
  `--${field.replaceAll(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

/**
 * The options of a command as its help writes them, from the fields of its DTO in the manifests:
 * `--file <leyyo.core.PlainText>, [--batch-size <leyyo.core.Integer>=100], [--dry-run]`; an
 * optional one (or one with a default) in brackets, a boolean without a value. The name of the DTO
 * as written when the manifests do not have it.
 */
function commandOptions(e: ManifestEntry, m: Manifest, lookup: readonly Manifest[]): string {
  if (e.options === undefined) {
    return '';
  }
  const found = dtoOf(e.options, m, lookup);
  if (found === undefined) {
    return e.options;
  }
  return (found.dto.fields ?? [])
    .map((f) => {
      const type = (f.type ?? '').replace(/\s*\|\s*undefined$/, '').trim();
      const isFlag = /(^|\.)boolean$/i.test(type);
      const text = `${flagOf(f.name)}${isFlag ? '' : ` <${type === '' ? 'value' : type}>`}${f.initial === undefined ? '' : `=${f.initial}`}`;
      return f.isOptional || f.initial !== undefined ? `[${text}]` : text;
    })
    .join(', ');
}

/** The row of a command in `leyyo list commands`. */
function commandRows(e: ManifestEntry, m: Manifest, lookup: readonly Manifest[]): string[][] {
  return [
    [
      m.package.name,
      e.command ?? UNKNOWN,
      e.description ?? '',
      commandOptions(e, m, lookup),
      label(m, e),
      where(e),
    ],
  ];
}

/** The name of an entry in a listing: with its file when another class of the package has it too. */
function label(m: Manifest, e: ManifestEntry): string {
  return manifestRef.ofObject(m, e);
}

/**
 * A reference as a listing shows it: the name of the object (`BadRequestError` of
 * `leyyo.core.BadRequestError`, `SqlDriverBase` of `@leyyo/sql/SqlDriverBase`), a class whose name
 * another one of its package has by its file too (`billing/address#Address`); what is no reference
 * as it is written.
 */
function shown(value: string | undefined): string {
  if (value === undefined) {
    return '';
  }
  const parsed = manifestRef.parse(value);
  return parsed.kind === 'local' && parsed.file !== undefined
    ? `${parsed.file}#${parsed.name}`
    : manifestRef.nameOf(value);
}

/**
 * The rows of `leyyo list topics`: one per topic, with the handlers that send to it and the ones
 * that take from it (`leyyo list events` has a row per handler).
 */
function topicRows(manifests: readonly Manifest[], options: ListOptions): string[][] {
  const topics = new Map<string, { producers: string[]; consumers: string[] }>();
  for (const m of manifests) {
    for (const e of m.entries.filter((one) => WORDS['topics']?.includes(one.kind) === true)) {
      for (const h of e.handlers ?? []) {
        const topic = topics.get(nameOf(h)) ?? { producers: [], consumers: [] };
        topics.set(nameOf(h), topic);
        const isProduced = PRODUCES.has(DIRECTIONS[h.kind] ?? h.kind);
        (isProduced ? topic.producers : topic.consumers).push(
          `${m.package.name} ${label(m, e)}.${h.member}`,
        );
      }
    }
  }
  return [...topics]
    .filter(
      ([, t]) =>
        options.direction === undefined ||
        (options.direction === 'produced' ? t.producers : t.consumers).length > 0,
    )
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([topic, t]) => [topic, t.producers.join(', '), t.consumers.join(', ')]);
}

/** The rows of one entry in the listing of `word`. */
function rowsOf(word: string, e: ManifestEntry, m: Manifest): string[][] {
  const pkg = m.package.name;
  const name = label(m, e);
  switch (word) {
    case 'errors':
      return [[pkg, name, shown(e.parent), e.message ?? '', e.fqn ?? '']];
    case 'literals':
    case 'enums':
    case 'views':
      return [[pkg, name, (e.values ?? []).join(', '), e.fqn ?? '']];
    case 'config':
      return (e.fields ?? []).map((f) => [
        pkg,
        f.env ?? f.name,
        f.type ?? '',
        f.initial ?? (f.isOptional ? '(optional)' : '(required)'),
        f.isSecret ? 'secret' : '',
        name,
      ]);
    case 'secret':
      return (e.fields ?? [])
        .filter((f) => f.isSecret)
        .map((f) => [
          pkg,
          f.env ?? f.name,
          f.type ?? '',
          f.isOptional || f.initial !== undefined ? 'optional' : 'required',
          name,
        ]);
    case 'collections':
      return e.collection === undefined
        ? []
        : [[pkg, e.collection.name, e.collection.store ?? 'main', name, where(e)]];
    case 'settings':
      return (e.fields ?? []).map((f) => [pkg, name, f.name, f.type ?? '', f.initial ?? '']);
    case 'routes':
      return (e.routes ?? []).map((r) => [
        pkg,
        r.verb,
        r.path,
        `${name}.${r.member}`,
        shown(r.input),
        shown(r.output),
      ]);
    case 'events':
      return (e.handlers ?? []).map((h) => [
        pkg,
        DIRECTIONS[h.kind] ?? h.kind,
        nameOf(h),
        `${name}.${h.member}`,
        shown(h.input),
      ]);
    case 'jobs':
      return (e.handlers ?? []).map((h) => [
        pkg,
        h.kind === 'job' ? 'run' : 'enqueue',
        nameOf(h),
        `${name}.${h.member}`,
        shown(h.input),
      ]);
    case 'schedulers':
      return [[pkg, name, e.pattern ?? '', where(e)]];
    case 'sockets':
      return e.kind === 'ws-live'
        ? liveRows(e, pkg)
        : (e.handlers ?? []).map((h) => [pkg, h.kind, nameOf(h), `${name}.${h.member}`, '', '']);
    case 'grpc':
      return (e.handlers ?? []).map((h) => [
        pkg,
        e.service ?? '',
        nameOf(h),
        `${name}.${h.member}`,
      ]);
    case 'resolvers':
      return (e.operations ?? []).map((o) => [
        pkg,
        o.kind,
        o.kind === 'field' ? `${e.graphqlType ?? '?'}.${o.name}` : o.name,
        `${name}.${o.member}`,
        shown(o.input),
        shown(o.output),
        o.isBatch ? 'batch' : '',
      ]);
    case 'controllers':
    case 'remotes':
      return [[pkg, name, e.contract === undefined ? (e.path ?? '') : shown(e.contract), where(e)]];
    case 'providers':
      return [[pkg, e.kind, name, e.area ?? '', e.direction ?? '', where(e)]];
    case 'decorators':
      return [[pkg, name, (e.targets ?? []).join(', '), e.repeat ?? '', e.fqn ?? '']];
    case 'middleware':
      return [[pkg, e.kind, name, (e.contexts ?? []).join(', '), e.fqn ?? '']];
    case 'validators':
      return [[pkg, name, e.message ?? '', e.fqn ?? '']];
    case 'services':
      return [[pkg, name, (e.hooks ?? []).join(', '), where(e)]];
    case 'entities': {
      const model = e.model;
      const lookup = Object.entries(model?.lookup ?? {})
        .map(([key, field]) =>
          field === null ? `${key} (computed)` : field === key ? key : `${key}=${field}`,
        )
        .join(', ');
      const search = [
        ...(model?.search.high ?? []).map((p) => `${p} (high)`),
        ...(model?.search.middle ?? []).map((p) => `${p} (middle)`),
      ].join(', ');
      return [
        [
          pkg,
          name,
          model?.crud?.path ?? '',
          lookup,
          (model?.ref ?? []).join(', '),
          search,
          e.fqn ?? '',
        ],
      ];
    }
    default:
      return [[pkg, e.kind, name, e.fqn ?? '', where(e)]];
  }
}

const COLUMNS: Readonly<Record<string, readonly string[]>> = {
  errors: ['package', 'error', 'extends', 'message', 'fqn'],
  literals: ['package', 'literal', 'values', 'fqn'],
  enums: ['package', 'enum', 'values', 'fqn'],
  views: ['package', 'set', 'keys', 'fqn'],
  config: ['package', 'key', 'type', 'default', 'secret', 'section'],
  secret: ['package', 'key', 'type', 'needed', 'section'],
  tables: ['package', 'table', 'tech', 'connection', 'file'],
  collections: ['package', 'collection', 'store', 'repository', 'file'],
  topics: ['topic', 'produced by', 'consumed by'],
  i18n: ['package', 'catalog', 'type', 'keys'],
  settings: ['package', 'settings', 'field', 'type', 'default'],
  routes: ['package', 'method', 'path', 'handler', 'input', 'output'],
  controllers: ['package', 'controller', 'contract / path', 'file'],
  resolvers: ['package', 'kind', 'field', 'resolver', 'input', 'output', 'batch'],
  events: ['package', 'direction', 'topic', 'handler', 'input'],
  jobs: ['package', 'direction', 'queue', 'handler', 'input'],
  schedulers: ['package', 'scheduler', 'pattern', 'file'],
  commands: ['package', 'command', 'description', 'options', 'handler', 'file'],
  sockets: ['package', 'kind', 'message', 'handler', 'permission', 'isolation'],
  grpc: ['package', 'service', 'method', 'handler'],
  remotes: ['package', 'remote', 'contract', 'file'],
  providers: ['package', 'kind', 'name', 'area', 'direction', 'file'],
  decorators: ['package', 'decorator', 'targets', 'repeat', 'fqn'],
  middleware: ['package', 'kind', 'name', 'contexts', 'fqn'],
  validators: ['package', 'validator', 'message', 'fqn'],
  services: ['package', 'service', 'hooks', 'file'],
  entities: ['package', 'entity', 'path', 'lookup', 'ref', 'search', 'fqn'],
  asl: ['package', 'field', 'type', 'flags', 'limits', 'rule set'],
};

/** The columns of `leyyo list asl --propagated`. */
const PROPAGATED_COLUMNS = ['package', 'baggage key', 'type', 'limits', 'max bytes', 'taken from'];

/**
 * The listing of `word` (`errors`, `config`, `routes`... see `LIST_WORDS`) over the manifests
 * of one or more packages. Routes come from the contracts and the controllers with their own path.
 */
export function listOf(
  word: string,
  manifests: readonly Manifest[],
  options: ListOptions = {},
): Listing | undefined {
  const kinds = WORDS[word];
  if (kinds === undefined) {
    return undefined;
  }
  if (word === 'topics') {
    return { columns: COLUMNS['topics'] ?? [], rows: topicRows(manifests, options) };
  }
  if (word === 'tables') {
    return {
      columns: COLUMNS['tables'] ?? [],
      rows: manifests.flatMap((m) =>
        (m.tables ?? []).map((t) => [
          m.package.name,
          t.name,
          t.tech,
          t.connection,
          `${t.file}:${String(t.line)}`,
        ]),
      ),
    };
  }
  if (word === 'i18n') {
    return {
      columns: COLUMNS['i18n'] ?? [],
      rows: manifests.flatMap((m) =>
        i18nDefinitions
          .of(m)
          .map((d) => [m.package.name, d.catalog, d.type, Object.keys(d.texts).join(', ')]),
      ),
    };
  }
  const lookup = [...manifests, ...(options.lookup ?? [])];
  const rows = manifests.flatMap((m) =>
    m.entries
      .filter((e) => kinds.length === 0 || kinds.includes(e.kind))
      // A schema is found by the FQN of its class, as leyyo sync registers it.
      .filter((e) => word !== 'schemas' || (e.isExported && e.fqn !== undefined))
      .filter((e) => word !== 'routes' || e.kind === 'contract' || e.path !== undefined)
      .flatMap((e) =>
        word === 'asl'
          ? aslRows(e, m, options, lookup)
          : word === 'commands'
            ? commandRows(e, m, lookup)
            : rowsOf(word, e, m),
      ),
  );
  const columns =
    word === 'asl' && options.isPropagatedOnly === true
      ? PROPAGATED_COLUMNS
      : (COLUMNS[word] ?? ['package', 'kind', 'name', 'fqn', 'file']);
  return { columns, rows };
}

/** The kinds with how many of each the manifests define (`leyyo list`); one without any is named too. */
export function kindCounts(manifests: readonly Manifest[]): Listing {
  return {
    columns: ['kind', 'count'],
    rows: LIST_WORDS.map((word) => [word, String(listOf(word, manifests)?.rows.length ?? 0)]),
  };
}

/** Writes a listing as text. */
export function renderListing(listing: Listing, format: ListingFormat = 'table'): string {
  if (format === 'json') {
    return `${JSON.stringify(
      listing.rows.map((r) => Object.fromEntries(listing.columns.map((c, i) => [c, r[i] ?? '']))),
      null,
      2,
    )}\n`;
  }
  if (format === 'md') {
    const line = (cells: readonly string[]): string =>
      `| ${cells.map((c) => c.replaceAll('|', '\\|')).join(' | ')} |`;
    return (
      [
        line(listing.columns),
        line(listing.columns.map(() => '---')),
        ...listing.rows.map(line),
      ].join('\n') + '\n'
    );
  }
  const widths = listing.columns.map((c, i) =>
    Math.max(c.length, ...listing.rows.map((r) => (r[i] ?? '').length)),
  );
  const line = (cells: readonly string[]): string =>
    cells
      .map((c, i) => c.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd();
  return (
    [line(listing.columns), line(widths.map((w) => '-'.repeat(w))), ...listing.rows.map(line)].join(
      '\n',
    ) + '\n'
  );
}
