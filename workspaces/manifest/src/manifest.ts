import type { ConnectionDirection } from '@leyyo/core';

/**
 * A reference to a class or a definition, in one of four forms, read with
 * `manifestRef`:
 *
 * | Form | Meaning | Example |
 * | --- | --- | --- |
 * | `Name` | an object of the same package | `OrderDto` |
 * | `file#Name` | a class of the same package whose name another class of it has too | `billing/address#Address` |
 * | `ns.Name` | another namespace: the target has an FQN | `leyyo.core.BadRequestError` |
 * | `@package/Name` | another package, the target has no FQN | `@leyyo/sql/SqlDriverBase`, `kafkajs/Kafka` |
 *
 * A value with a `#` is a class by its file, otherwise one with a `/` is a package reference,
 * otherwise a dotted one is an FQN, otherwise a local name; `@package/Name` is no FQN. The file is
 * the one of `ManifestEntry.file` without `src/` and `.ts`; `sameNames` of the manifest lists the
 * classes named so, and what the package exports each as. The name is the one the package exports, never the alias of
 * the import; a subpath stays (`@leyyo/core/testing/TestStage`: the object is what follows the
 * last `/`); a default export is `@package/default`. The `parent` of an entry keeps the type
 * arguments of `extends` after the reference, as written (`@leyyo/broker/BrokerBase<Client>`);
 * they are no part of it.
 * What is not a single class stays as it is written and is no reference: a call
 * (`PartialType(OrderDto)`, `HttpList.type(OrderDto)`), a type written as a string (`'unknown'`).
 */
export type ManifestReference = string;

/** A field of a DTO, a config section or settings. */
export interface ManifestField {
  readonly name: string;
  /**
   * The type expression of `@Field` (`text`, `integer | undefined`, a class name...). A class
   * whose name another class of the package has too is its FQN, `file#Name` without one.
   */
  readonly type: string | undefined;
  /** The initializer as written, e.g. `3000`, `'tr'`. */
  readonly initial: string | undefined;
  /**
   * It has an initializer that is not told: of a secret, or one that looks like a credential.
   * Missing on the others and in older manifests.
   */
  readonly isInitialHidden?: true;
  readonly isOptional: boolean;
  /** Marked `@Secret()`; of a context field (`defineAslRules`): its rule `secret`. */
  readonly isSecret: boolean;
  /** Where an HTTP input field comes from: `path`, `query`, `header`, `cookie`, `body`, `upload`. */
  readonly source?: string;
  /** The name of the source when it is not the field's (`@Header('Accept-Language')`). */
  readonly sourceName?: string;
  /** The environment key of a config field: `<PREFIX>_<FIELD>` (`env.3.3`). */
  readonly env?: string;
  /**
   * A config field marked `@ConfigKey`: a config file or a config server gives it under the
   * `configPath` of its section (`{ "mrp.work-orders": { "timeout": 34 } }`). Missing on the others
   * and in older manifests.
   */
  readonly isConfigKey?: true;
  /**
   * The key of such a field below the path when it is written (`@ConfigKey('max-batch')`,
   * `@ConfigKey({ name: 'max-batch' })`); without it the key is the field's name in the
   * `keyCase` of its section, else in the one of the application (`config.configure`).
   */
  readonly configKey?: string;
  /**
   * The other environment keys a config field is read from (`@Alias('PGHOST')`), as written.
   * Missing without any and in older manifests.
   */
  readonly aliases?: readonly string[];
  /**
   * The bounds of the value (cli-727). Of a context field (`defineAslRules`): its `maxLength` and
   * `maxItems`, which hold at every level outside a DTO. Of a DTO's field: its rules, by scope
   * (`@MaxLength(64)`, `@MaxItems.items(5)`, `PlainText<{ max: 64 }>`), as `baggageBudget` of
   * `@leyyo/core` reads them from their JSON Schema. Missing without any.
   */
  readonly limits?: ManifestLimits;
  /** A context field carried to remote calls in the `baggage` header (`propagate`). */
  readonly isPropagated?: true;
  /** A context field that is personal data (`pii`): masked wherever context values leave. */
  readonly isPii?: true;
  /** A context field templates may show (`render`). */
  readonly isRendered?: true;
  /** A context field set once per context (`setOnce`). */
  readonly isSetOnce?: true;
  /** The OpenTelemetry attribute a context field is written to (`attribute`). */
  readonly attribute?: string;
  /** The context kinds a context field may be set in (`kinds`); every kind when missing. */
  readonly kinds?: readonly string[];
  /** How a context field marked `propagate` travels; missing on the others. */
  readonly propagation?: ManifestPropagation;
}

/** The most a value takes: of a text, of a list or map, and of the parts of a collection. */
export interface ManifestLimits {
  /** The most UTF-16 units of a text. */
  readonly maxLength?: number;
  /** The most items of a list, set, map or record. */
  readonly maxItems?: number;
  /** The bounds of the items of a list (`@MaxLength.items(10)`). */
  readonly items?: ManifestLimits;
  /** The bounds of the keys of a map. */
  readonly keys?: ManifestLimits;
  /** The bounds of the values of a map. */
  readonly values?: ManifestLimits;
}

/**
 * How a propagated context field travels between services (`propagation` of `@leyyo/core`): one
 * entry of the W3C `baggage` header, its FQN as the key and its value as percent-encoded JSON.
 */
export interface ManifestPropagation {
  /** The header: `baggage`. */
  readonly header: 'baggage';
  /** The key of its entry: the field's FQN (`leyyo.core.Call.locale`). */
  readonly key: string;
  /** How the value is written: JSON, then percent-encoded. */
  readonly encoding: 'percent-encoded-json';
  /**
   * When an incoming value is taken, as a suggestion a local set replaces: from a call that
   * carries a machine token (`@RequireM2m` of `@leyyo/security`, `propagation.trustCaller`), or
   * from a call whose kind `PROPAGATION_TRUSTED_KINDS` trusts (its network is inside the
   * platform). Otherwise it is dropped.
   */
  readonly inbound: readonly ['machine-token', 'trusted-kinds'];
}

/** A route of an HTTP contract. */
export interface ManifestRoute {
  /** The method of the contract class. */
  readonly member: string;
  /** `GET`, `POST`... */
  readonly verb: string;
  /** The full path: the contract's path and the route's. */
  readonly path: string;
  /** The DTO of `@Input`, a reference; any other argument as it is written. */
  readonly input: ManifestReference | undefined;
  /** The DTO of `@Output`, a reference; any other argument as it is written. */
  readonly output: ManifestReference | undefined;
  /** The error classes of `@Throws`, references. */
  readonly throws: readonly ManifestReference[];
}

/** A field a GraphQL resolver gives: a root query or mutation, or a field of its type. */
export interface ManifestOperation {
  /** The method of the resolver class. */
  readonly member: string;
  /** `query`, `mutation` or `field`. */
  readonly kind: string;
  /** The field name in the schema: given, or the method name. */
  readonly name: string;
  /** A batch field (`@GraphqlField({ isBatch: true })`). */
  readonly isBatch: boolean;
  /** The DTO of `@Input`, a reference; any other argument as it is written. */
  readonly input: ManifestReference | undefined;
  /** The DTO of `@Output`, a reference; any other argument as it is written. */
  readonly output: ManifestReference | undefined;
}

/** A handler of a transport host: an event it listens to or publishes, a message, a gRPC method. */
export interface ManifestHandler {
  /** The method of the class. */
  readonly member: string;
  /** `event` (listened), `publish`, `message`, `connect`, `disconnect` or `grpc`. */
  readonly kind: string;
  /**
   * The topic, the message type or the gRPC method; empty for `connect` and `disconnect`, and when
   * it could not be read (`unread`).
   */
  readonly name: string;
  /**
   * The name as it is written in the source, when the reader cannot follow it (a constant of
   * another package, a call): the handler exists, its name is not known here. Missing otherwise.
   */
  readonly unread?: string;
  /** The DTO of `@Input`, when it has one: a reference. */
  readonly input: ManifestReference | undefined;
}

/**
 * A topic of the Live events (`wsLive({ events: { topics: { 'user.record-updated': { ... } } } })`).
 * A part that is not written as a literal is missing: the reader never guesses it.
 */
export interface ManifestLiveTopic {
  readonly name: string;
  /** The permission a subscriber needs; missing when it is not an object of string literals. */
  readonly permission?: { readonly action: string; readonly resource?: string };
  /** The isolation names (`[]` when left out); missing when they are not a list of string literals. */
  readonly isolation?: readonly string[];
}

/**
 * The Live plug of `@leyyo/websocket-live` (`wsLive(options)` in a `.ws({ plugs })`), as its
 * options are written. A value that is not a literal (a variable that is not a `const` literal, a
 * function call, a spread of one) is missing, never guessed; `leyyo list socket` shows it as
 * `(unknown)`.
 */
export interface ManifestLive {
  /** Whether the calls are on (`http` taken); `false` when left out, missing when not a literal. */
  readonly calls?: boolean;
  /** Whether `events` is given (`subscribe`, `unsubscribe` taken, `resync` sent); missing when unknown. */
  readonly hasEvents?: boolean;
  /** The declared topics; missing when they cannot be read. */
  readonly topics?: readonly ManifestLiveTopic[];
  /** Some topics could not be read (a spread of a call, a computed name); `topics` holds the rest. */
  readonly hasUnknownTopics?: true;
}

/**
 * A relation of an entity to another (`@Relation(() => Brand, { inRef, isMany, role })`), or the
 * side of one that is not stored (`@Inverse(() => Order, 'company')`); the shape of the
 * `EntityRelationInfo` that `@leyyo/entity` announces at run time, plus the target as written and
 * `isMany`.
 */
export interface ManifestRelation {
  /** The field of the entity. */
  readonly field: string;
  /**
   * The target class, a reference: `Brand` of the same package (its FQN is the one of its
   * entry), `velo.catalog.Brand` or `@acme/catalog/Brand` of another.
   */
  readonly target: ManifestReference;
  /** The field holds many: `isMany: true`, or an inverse of a `one-to-many` or `many-to-many` side. */
  readonly isMany: boolean;
  /**
   * The kind, derived from the decorators as `@leyyo/entity` derives it: `@Relation` alone
   * `many-to-one`, with a field-level `@Unique()` (without `with`) `one-to-one`, with
   * `isMany: true` `many-to-many`; an inverse mirrors the relation it names (`one-to-many` for a
   * `many-to-one`). Missing in older manifests and on an inverse whose relation is not in the
   * package.
   */
  readonly kind?: 'many-to-one' | 'one-to-one' | 'many-to-many' | 'one-to-many';
  /**
   * What the target is to the record that holds the relation (`role` of `@Relation`, `peer` by
   * default); an inverse takes the role of the relation it names. Missing like `kind`.
   */
  readonly role?: 'peer' | 'parent';
  /** The target's field of the relation this side mirrors (`@Inverse`); missing on a stored relation. */
  readonly inverseOf?: string;
}

/** An enum field of an entity (`@Enum(OrderStatusItems, { inRef, isMany })`). */
export interface ManifestEnumField {
  /** The field of the entity. */
  readonly field: string;
  /** The literal of the keys: `OrderStatusItems` → `OrderStatus`; the keys as written otherwise. */
  readonly literal: string;
  readonly isMany: boolean;
}

/** The standard routes of an entity (`@HttpApi('/products') class ProductApi extends EntityApi(Product)`). */
export interface ManifestCrud {
  /** The contract class, a reference of the package. */
  readonly contract: string;
  /** The path of the contract. */
  readonly path: string;
  /**
   * The controller that serves it (`extends EntityController(ProductApi, Product)`), when there is
   * one: a reference of the package.
   */
  readonly controller?: string;
}

/**
 * A model of leyyo/entity-mono (`@Entity`), as its decorators define it; the shape of the
 * `EntityModelInfo` that `@leyyo/entity` announces at run time.
 */
export interface ManifestModel {
  /** The isolation dimensions (`@Entity(fqn, { isolation: ['tenant'] })`). */
  readonly isolation: readonly string[];
  /**
   * The lookup keys and the field each comes from (`@InLookup('name')`, the `name` field when
   * nothing else gives the name); `null` for a key computed by `@Entity(fqn, { lookup })`.
   */
  readonly lookup: Readonly<Record<string, string | null>>;
  /** The fields of the ref other entities embed: relations and enums with `inRef`. */
  readonly ref: readonly string[];
  readonly relations: readonly ManifestRelation[];
  readonly enums: readonly ManifestEnumField[];
  /** The search paths by level (`@Search('high' | 'middle')`); a relation is searched by `<field>.name`. */
  readonly search: { readonly high: readonly string[]; readonly middle: readonly string[] };
  /** The fields marked `@Filterable()`. */
  readonly filterable: readonly string[];
  /** The fields marked `@Sortable()`. */
  readonly sortable: readonly string[];
  /**
   * The fields whose values go in the lifecycle events (`@InEvent()`): a contract with their
   * subscribers, so removing one is breaking. Missing without one and in older manifests.
   */
  readonly inEvent?: readonly string[];
  /**
   * What a history gets of the fields that say so, as `EntityModelInfo.history` of
   * `@leyyo/entity`: `never` (`@IgnoreHistory()`, a `@Secret()` without a mark), `masked`
   * (`@MaskHistory()`) or `kept` with the developer's reason (`@KeepHistory({ reason })`). Missing
   * without one and in older manifests.
   */
  readonly history?: Readonly<
    Record<string, { readonly mode: 'never' | 'masked' | 'kept'; readonly reason?: string }>
  >;
  /** The standard routes, when the package defines its contract. */
  readonly crud?: ManifestCrud;
}

/**
 * A check of the caller that a class, a method or a field carries, by a decorator of
 * `@leyyo/security`: what an administrator can grant. A running service tells its own list on the
 * hub (`security.declared`), with what `pipeline.use` adds and `@Public` drops.
 */
export interface ManifestCheck {
  /** `permission`, `role`, `group`, `scope` or `gate`. */
  readonly kind: string;
  /** The name asked; a `this:` permission as it is written. Empty when it could not be read. */
  readonly name: string;
  /** The name as it is written, when the reader cannot follow it (as of `ManifestHandler`). */
  readonly unread?: string;
  /** The decorator: `HasPermission`, `DenyRole`, `CanView`. */
  readonly rule: string;
  /** The method or the field; missing on the class itself, whose check holds for all its methods. */
  readonly member?: string;
  /** The resource of a permission: the `@Resource` of the class. */
  readonly resource?: string;
}

/** A channel of an area of the hub. */
export interface ManifestHubChannel {
  /** `logger.levels-changed`; empty when it could not be read. */
  readonly name: string;
  /** The name as it is written, when the reader cannot follow it (as of `ManifestHandler`). */
  readonly unread?: string;
  /**
   * `upstream`: the service sends it; `downstream`: the service listens to it; `request`: the
   * service asks it and gets an answer.
   */
  readonly direction: 'upstream' | 'downstream' | 'request';
  /** Of a downstream one: every pod takes it (`broadcast`) or one of them (`shared`). */
  readonly mode?: string;
}

/**
 * An area of the hub (`HubArea` of `@leyyo/core`) a package defines. Whether it is on, and over what
 * it goes (HTTP, a broker), is said by the application that attaches the hub, never here.
 */
export interface ManifestHubArea {
  /** The name of the area as it is written, when the reader cannot follow it. */
  readonly unread?: string;
  readonly channels: readonly ManifestHubChannel[];
}

/** One thing the package defines: a class with a role, or a definition (`defineX`). */
export interface ManifestEntry {
  /**
   * The stereotype: `error`, `dto`, `entity`, `config`, `literal`, `contract`, `provider`,
   * `driver` (a driver of a data source: a class with `create` and a `static direction`),
   * `host` (an injectable class named `*Host`, or a class under a decorator of `defineHost`),
   * `area` (a provider area, `provider.defineArea`), `type` (a type of `defineType`),
   * `hub-area` (an area of the hub, named by the area)...
   */
  readonly kind: string;
  /** The name in the code: the class or the exported constant. */
  readonly name: string;
  /** Its FQN when it has one. */
  readonly fqn: string | undefined;
  /**
   * The first sentence of its JSDoc, on one line (`{@link X}` as `X`): of the class, of the
   * statement of a definition (`export const X = defineY(...)`), else of what a definition names
   * (the type of a literal, the enum, the variable of a type). Missing without a JSDoc.
   */
  readonly doc?: string;
  /** The file, relative to the package (`src/errors/order-locked.error.ts`). */
  readonly file: string;
  readonly line: number;
  readonly isExported: boolean;
  /**
   * The class it extends, a reference (`OrderDto`, `leyyo.core.ConflictError`,
   * `@leyyo/sql/SqlDriverBase`) with its type arguments as written after it
   * (`@leyyo/broker/BrokerBase<KafkaClient>`); a call as it is written
   * (`PartialType(OrderDto)`). Of a forked config section: the class of its fields.
   */
  readonly parent?: ManifestReference;
  /** The HTTP status an error class sets itself (`@ErrorDef({ status })`, core's HTTP classes). */
  readonly status?: number;
  /** An error's or a validator's default message. */
  readonly message?: string;
  /** The params of the message (`{{orderId}}` → `orderId`). */
  readonly params?: readonly string[];
  /** The values of a literal or an enum, the keys of a view or a group. */
  readonly values?: readonly string[];
  /** The prefix of a config section. */
  readonly prefix?: string;
  /**
   * The path of a config section (`@Config(..., { path: 'mrp.work-orders' })`): the root key of
   * its `@ConfigKey` fields in a config file and a config server. Missing without one and in
   * older manifests.
   */
  readonly configPath?: string;
  /**
   * How a config section turns the name of a `@ConfigKey()` field without a name into its key
   * (`keyCase` of `@Config`: `as-is`, `kebab`, `snake`, `upper-snake`), when it is written.
   */
  readonly keyCase?: string;
  /**
   * The prefix whose keys the section's fall back to, except a secret's (`fallback` of `@Config`
   * and `forkConfig`): `VECTOR_REDIS_URL`, then `CACHE_REDIS_URL`.
   */
  readonly fallback?: string;
  /** A config section read only when something asks for it (`onDemand` of `@Config`, `forkConfig`). */
  readonly isOnDemand?: true;
  /** A config section made by `forkConfig` over the fields of `parent`, not a `@Config` class. */
  readonly isFork?: boolean;
  readonly fields?: readonly ManifestField[];
  /** The path of a contract or of a controller without one. */
  readonly path?: string;
  readonly routes?: readonly ManifestRoute[];
  /** The handlers of a listener, producer, WebSocket or gRPC controller. */
  readonly handlers?: readonly ManifestHandler[];
  /** The pattern of a scheduler (`0 3 * * *`), when it is written as a string. */
  readonly pattern?: string;
  /** The generated gRPC service a gRPC controller serves. */
  readonly service?: string;
  /**
   * The type a GraphQL resolver gives fields of (`@GraphqlResolver(OrderDto)`), as written; a class
   * whose name another class of the package has too is a reference (`file#Name`).
   */
  readonly graphqlType?: string;
  /** The fields of a GraphQL resolver. */
  readonly operations?: readonly ManifestOperation[];
  /**
   * Of a command of the application's command line (`@Command({ name, description, options })` of
   * `@leyyo/core`): the word that selects it, `node dist/main.js import-users`. Missing when it is
   * not written as a string literal.
   */
  readonly command?: string;
  /** The description of a command, for `--help`; missing when it is not a string literal. */
  readonly description?: string;
  /**
   * The DTO class of the options of a command, as written, or `file#Name` like `graphqlType`;
   * missing for a command without options.
   */
  readonly options?: string;
  /** The contract a controller serves or a remote calls: a reference, or a call as written. */
  readonly contract?: ManifestReference;
  /**
   * Where a remote reads its address when `baseUrl` of `@Remote` is written as a read of a config
   * section, `() => config.get(OrderRemoteConfig).baseUrl` (cli-22): the section as written, or
   * `file#Name` like `graphqlType`, and its field. Missing for any other form (a literal, a function of its own).
   */
  readonly baseUrlConfig?: { readonly section: string; readonly field: string };
  /** The targets, `repeat` and `inherit` of a decorator definition. */
  readonly targets?: readonly string[];
  readonly repeat?: string;
  /** The contexts of middleware. */
  readonly contexts?: readonly string[];
  /** The mode of a pipe. */
  readonly mode?: string;
  /** The modes of a pipe that runs in several (`definePipe({ modes })`), in their written order. */
  readonly modes?: readonly string[];
  /** The area of a provider. */
  readonly area?: string;
  /**
   * What a driver or a provider does with its server, from the `static direction` of its class or
   * of the class it extends (broker-308): `inbound`, `outbound` or `mixed`. Missing when none says
   * it, or when it is not written as one of these literals.
   */
  readonly direction?: ConnectionDirection;
  /** The lifecycle hooks of a service. */
  readonly hooks?: readonly string[];
  /**
   * The collection a repository keeps its records in and the store of it, as its constructor names
   * them: `super(Note, { collection: 'notes', store: 'main' })`; a table in a SQL store.
   */
  readonly collection?: { readonly name: string; readonly store?: string };
  /** The public methods a service declares itself (not `_x`, `$x`, accessors), for `sty.3.2`. */
  readonly methods?: readonly string[];
  /**
   * A decorator defined by `defineEndpoint`: the methods it is on are handlers, recorded by
   * `leyyo extract` like routes.
   */
  readonly endpoint?: true;
  /**
   * An interceptor that writes the result of its handler itself (`tags: ['answers-result']`, the
   * `ANSWERS_RESULT_TAG` of `@leyyo/core`: `@Download`): its handler needs no `@Output`.
   */
  readonly answersResult?: true;
  /**
   * The stereotype a class decorator gives the classes it is on: `host` of `defineHost`, the
   * `stereotype` of `registry.define({ ... })` written as a literal (cli-30). A class with such a
   * decorator of the package (`@MyHost()`, `@hostDef.decorate()`) gets it as its kind.
   */
  readonly stereotype?: string;
  /**
   * The decorators a decorator factory puts on its method, as their exported names, when it makes
   * a handler (`ChunkedUpload`: `Delete`, `Get`, `Input`, `Patch`, `Post`): `leyyo extract` reads the
   * method as if they were written on it.
   */
  readonly applies?: readonly string[];
  /** The variable that holds a decorator definition (`injectableDef`), for references to it. */
  readonly defVar?: string;
  /** Decorators one of which the class must carry (`requiresClass`), as written. */
  readonly requiresClass?: readonly string[];
  /** Decorators it conflicts with (`def.conflicts(...)`), as written: names or FQNs. */
  readonly conflicts?: readonly string[];
  /** The model of an entity (kind `entity`). */
  readonly model?: ManifestModel;
  /** The checks of the caller on the class, its methods and its fields; missing without one. */
  readonly checks?: readonly ManifestCheck[];
  /** The options of a Live plug (kind `ws-live`, a `wsLive(...)` call). */
  readonly live?: ManifestLive;
  /** The channels of an area of the hub (kind `hub-area`). */
  readonly hub?: ManifestHubArea;
}

/** One use of a decorator on a class or a member. */
export interface ManifestUsage {
  /** The decorator as used: `Field`, `Injectable` (`MinLength.items` → `MinLength`). */
  readonly decorator: string;
  /** The package it is imported from; `undefined` when it is the package's own. */
  readonly from: string | undefined;
  readonly class: string;
  /**
   * The class it extends, when it extends one: a reference without its type arguments, or a
   * call as it is written.
   */
  readonly parent?: ManifestReference;
  /** The member; `undefined` on the class itself. */
  readonly member: string | undefined;
  /** `class`, `method`, `getter`, `setter`, `field` or `accessor`. */
  readonly target: string;
  readonly file: string;
  readonly line: number;
}

/**
 * A deprecated object of the package, as `deprecations.list()` of `@leyyo/core` names it at run
 * time (common-230): a class or a public member marked `@Deprecated({ since, removeIn, ... })`, a
 * value of a literal or an enum (`defineLiteral(..., { deprecated })`), an old config key of
 * `@Alias(..., { deprecated })`. A class or a member with only the JSDoc `@deprecated` tag is
 * recorded too (`isDecorated: false`), so the build warns that the two disagree. A part that is
 * not written as a string literal is missing, never guessed.
 */
export interface ManifestDeprecation {
  /**
   * The FQN of the class or of its member (`<class FQN>.<member>`), its reference in the package
   * without one (`Address`, or `billing/address#Address` when two classes have the name);
   * `<literal FQN>#<value>` for a value, `<config FQN>.<field>#<KEY>` for an old config key.
   */
  readonly fqn: string;
  /** `class`, `method`, `getter`, `setter`, `accessor`, `field`, `literal-value` or `config-alias`. */
  readonly kind: string;
  /** The first version that deprecates it. */
  readonly since?: string;
  /** The first version without it. */
  readonly removeIn?: string;
  /** What to use instead. */
  readonly use?: string;
  /** The day it was deprecated (`YYYY-MM-DD`), sent by a route as `Deprecation`. */
  readonly deprecatedAt?: string;
  /** The day it stops working (`YYYY-MM-DD`), sent by a route as `Sunset`. */
  readonly sunset?: string;
  /** The file, relative to the package. */
  readonly file: string;
  readonly line: number;
  /** Marked by `@Deprecated`, `defineLiteral`'s `deprecated` or `@Alias`'s `deprecated`. */
  readonly isDecorated: boolean;
  /**
   * A class or a member that carries the JSDoc `@deprecated` tag; missing for a literal value
   * and a config key, which have no JSDoc of their own.
   */
  readonly isTagged?: boolean;
}

/** The static manifest of a package: what its sources define, read without running them. */
export interface Manifest {
  /** The format of the manifest; raised when it changes. */
  readonly version: 1;
  readonly package: { readonly name: string; readonly version: string | undefined };
  /**
   * The project group of the package (`readProject` of `@leyyo/core`): `leyyo.project` of its
   * package.json, else `{name}` of the `{name}-mono` it is built in. A running service reads it
   * from here (`systemInfo.project`), since its image has no monorepo; missing when none is given.
   */
  readonly project?: string;
  /** The FQN prefix of `src/leyyo/namespace.ts`. */
  readonly fqnPrefix: string | undefined;
  /**
   * The namespace and where it comes from: `derivedFrom` names the package name a
   * `defineNamespace()` derived it from (common-220). `@leyyo/core` reads it as the lock of the
   * package (`namespaceTool.lockOf`); missing in older manifests and without a namespace.
   */
  readonly namespace?: { readonly prefix: string; readonly derivedFrom?: string };
  readonly entries: readonly ManifestEntry[];
  /**
   * The tables the migrations of the package create (`src/assets/migrations/<tech>/<connection>/`),
   * in the order of the files; missing in a package without any and in older manifests.
   */
  readonly tables?: readonly ManifestTable[];
  /** The number of classes of each source file, relative to the package (`fil.1.4`). */
  readonly classes: Readonly<Record<string, number>>;
  /**
   * The classes a name alone does not tell apart, sorted by name and file: every top-level class
   * whose name another one of the package has too, exported or not, an entry or not. Missing in a
   * package without any, which is most of them.
   */
  readonly sameNames?: readonly ManifestSameName[];
  /**
   * What each entry point exports (`@acme/kit`, `@acme/kit/testing`), as types and as code
   * (cli-792); missing in a package without an entry point and in older manifests.
   */
  readonly exports?: Readonly<Record<string, ManifestExports>>;
  /** The decorators used on the classes and members of the package; missing in older manifests. */
  readonly usages?: readonly ManifestUsage[];
  /**
   * The relations between rules the package declares (`covers`, `coveredBy`, `sameAs` of its rule
   * specs, `ruleRelations.cover` / `equate` calls), for the warnings on what is said twice.
   */
  readonly ruleRelations?: readonly ManifestRuleRelation[];
  /** The deprecated objects of the package, sorted by FQN; missing in older manifests. */
  readonly deprecations?: readonly ManifestDeprecation[];
  /**
   * The version that first defined each object of `PackageObjects.fqns` (common-1296), by FQN, as
   * `major.minor.0` (`2.0.0`, `2.1.0`), sorted by FQN. `leyyo build` fills it from the
   * package's `leyyo.since.json`; missing in older manifests and in a package without such objects.
   */
  readonly since?: Readonly<Record<string, string>>;
}

/**
 * The names an entry point exports, by what importing them costs. A name another package defines,
 * exported on without `type`, is in neither list: its sources are not read.
 */
export interface ManifestExports {
  /** Interfaces, types and the types of literals: `import type` erases them. Sorted. */
  readonly typeOnly: readonly string[];
  /** Classes, enums, functions and constants: code the importer loads. Sorted. */
  readonly runtime: readonly string[];
  /** The classes exported with their interface (`SlugToolImpl` → `SlugTool`); missing without any. */
  readonly interfaces?: Readonly<Record<string, string>>;
}

/** A table a migration creates (`CREATE TABLE`). */
export interface ManifestTable {
  /** As written, without its quotes: `bikes`, `sales.orders`. */
  readonly name: string;
  /** The technology and the connection, the folders of the file: `postgres`, `main`. */
  readonly tech: string;
  readonly connection: string;
  /** The migration, relative to the package, and the line of the statement. */
  readonly file: string;
  readonly line: number;
}

/**
 * A class of a package whose name does not say which class it is: another top-level class of the
 * package has the name too (`src/billing/address.ts` and `src/shipping/address.ts`, each with an
 * `Address`), or the package exports it under the name of another class of it.
 */
export interface ManifestSameName {
  /** The name of the class: `Address`. */
  readonly name: string;
  /** How the manifest refers to it: `billing/address#Address`. */
  readonly ref: string;
  /** The file, relative to the package, and the line of the class. */
  readonly file: string;
  readonly line: number;
  /**
   * What another package writes for it, by the entry points of the package.json:
   * `@acme/kit/Address`, `@acme/kit/billing/Address` of a subpath, `@acme/kit/ShippingAddress` of
   * `export { Address as ShippingAddress }`. Missing for a class no entry point exports.
   */
  readonly exports?: readonly string[];
}

/**
 * The objects of a package that a deprecation can name (`ManifestDeprecation.fqn`), read with its
 * manifest (`scanPackage`) and not written into it: `leyyo build` tells by them whether a
 * deprecated object was removed or is only no longer deprecated (common-230).
 */
export interface PackageObjects {
  /**
   * Whether the package still defines `fqn`: a class, a public member, an old key of an
   * `@Alias`, a value of a literal or an enum (any value of one whose values cannot be read).
   */
  has(fqn: string): boolean;
  /**
   * The objects of the package that carry an FQN, sorted: every class with an FQN (of its entry
   * or its `@Fqn`) and its public members (`acme.orders.OrderService.place`), every literal and
   * enum with an FQN and its values (`acme.orders.OrderStatus#draft`). `leyyo build`
   * gives each its `since` by them (common-1296).
   */
  readonly fqns: readonly string[];
}

/** A relation between rules: what a rule covers, or two rules that are the same. */
export type ManifestRuleRelation =
  | {
      readonly kind: 'cover';
      readonly rule: string;
      readonly rules?: readonly string[];
      readonly options?: Readonly<Record<string, string>>;
    }
  | { readonly kind: 'equate'; readonly rule: string; readonly other: string };
