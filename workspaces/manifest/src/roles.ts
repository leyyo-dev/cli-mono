/**
 * The roles of classes as the sources show them, without ts-morph: which class decorator gives a
 * class its stereotype, which method decorators make an endpoint, which methods of a service are
 * public. The manifest reader (`readManifest`) and the ESLint rules of `@leyyo/cli-eslint`
 * (`leyyo/max-methods`, `leyyo/max-endpoints`) share it, so `leyyo doctor`, the editor and CI see
 * the same classes. It imports nothing, so an ESLint plugin loads it without ts-morph
 * (`@leyyo/cli-manifest/roles`).
 */

/**
 * The package each decorator of an area comes from (`prd.4.4`): a decorator of that name imported
 * from another package (a library with its own `@Listener`) is not counted. One imported from a
 * file of the project (a re-export) or defined in the package itself is taken as the area's.
 */
export const DECORATOR_PACKAGES: Readonly<Record<string, string>> = {
  Listener: '@leyyo/broker',
  Producer: '@leyyo/broker',
  OnEvent: '@leyyo/broker',
  Publish: '@leyyo/broker',
  Worker: '@leyyo/queue',
  Dispatcher: '@leyyo/queue',
  OnJob: '@leyyo/queue',
  Enqueue: '@leyyo/queue',
  Subscriber: '@leyyo/pubsub',
  Publisher: '@leyyo/pubsub',
  OnChannel: '@leyyo/pubsub',
  Emit: '@leyyo/pubsub',
  MqttSubscriber: '@leyyo/mqtt',
  MqttPublisher: '@leyyo/mqtt',
  OnTopic: '@leyyo/mqtt',
  PublishTopic: '@leyyo/mqtt',
  WsController: '@leyyo/websocket',
  OnMessage: '@leyyo/websocket',
  OnConnect: '@leyyo/websocket',
  OnDisconnect: '@leyyo/websocket',
  Scheduler: '@leyyo/scheduler',
  GrpcController: '@leyyo/grpc',
  GrpcMethod: '@leyyo/grpc',
  GraphqlResolver: '@leyyo/graphql',
  Entity: '@leyyo/entity',
  // A `@Command` of another package marks something else than a command of the command line.
  Command: '@leyyo/core',
};

/** The class decorators that give a class its stereotype. */
export const CLASS_KINDS: Readonly<Record<string, string>> = {
  Injectable: 'service',
  Controller: 'controller',
  HttpApi: 'contract',
  GraphqlResolver: 'resolver',
  Listener: 'listener',
  Producer: 'producer',
  Subscriber: 'subscriber',
  Publisher: 'publisher',
  MqttSubscriber: 'mqtt-subscriber',
  MqttPublisher: 'mqtt-publisher',
  Worker: 'worker',
  Dispatcher: 'dispatcher',
  Scheduler: 'scheduler',
  WsController: 'ws-controller',
  GrpcController: 'grpc-controller',
  Remote: 'remote',
  ErrorDef: 'error',
  Config: 'config',
  Settings: 'settings',
  Overrider: 'overrider',
  Command: 'command',
  Dto: 'dto',
  // `@Infer` implies the `dto` stereotype; its fields come from `types.json` (`leyyo extract`).
  Infer: 'dto',
  Entity: 'entity',
};
/** The route decorators and the HTTP method each stands for. */
export const VERBS: Readonly<Record<string, string>> = {
  Get: 'GET',
  Post: 'POST',
  Put: 'PUT',
  Patch: 'PATCH',
  Delete: 'DELETE',
};
/** The method decorators of the transport hosts, by the kind of handler they make. */
export const HANDLER_KINDS: Readonly<Record<string, string>> = {
  OnEvent: 'event',
  Publish: 'publish',
  OnChannel: 'channel',
  Emit: 'emit',
  OnTopic: 'topic',
  PublishTopic: 'publish-topic',
  OnJob: 'job',
  Enqueue: 'enqueue',
  OnMessage: 'message',
  OnConnect: 'connect',
  OnDisconnect: 'disconnect',
  GrpcMethod: 'grpc',
};

/** The method decorators of the lifecycle hooks of a service. */
export const HOOK_DECORATORS: readonly string[] = [
  'OnBootstrap',
  'OnReady',
  'OnVerify',
  'OnServe',
  'OnDrain',
  'OnShutdown',
];

/** The method decorators of a GraphQL resolver, by the kind of field they give. */
export const OPERATIONS: Readonly<Record<string, string>> = {
  GraphqlQuery: 'query',
  GraphqlMutation: 'mutation',
  GraphqlField: 'field',
};

/**
 * The stereotypes a class decorator may give, the first found wins: `config` and `settings` win
 * over `dto`, a host (controller, remote) over `service`.
 */
const KIND_ORDER = [
  'error',
  'entity',
  'config',
  'settings',
  'contract',
  'controller',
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
  'remote',
  'overrider',
];

/** The endpoint decorators of each class kind that holds endpoints. */
const ENDPOINTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  contract: VERBS,
  controller: VERBS,
  listener: HANDLER_KINDS,
  producer: HANDLER_KINDS,
  subscriber: HANDLER_KINDS,
  publisher: HANDLER_KINDS,
  'mqtt-subscriber': HANDLER_KINDS,
  'mqtt-publisher': HANDLER_KINDS,
  worker: HANDLER_KINDS,
  dispatcher: HANDLER_KINDS,
  'ws-controller': HANDLER_KINDS,
  'grpc-controller': HANDLER_KINDS,
  resolver: OPERATIONS,
};

/** A method of a class as the sources declare it. */
export interface RoleMethod {
  readonly name: string;
  readonly isStatic: boolean;
  /** `private` or `protected` (a TypeScript modifier or a `#name`). */
  readonly isHidden: boolean;
}

/** Tells the roles of classes from the names of their decorators. */
export interface ClassRoles {
  /**
   * The stereotype the class decorators give (`service`, `controller`, ...), or `undefined`.
   * @param decorators The names of the class decorators in their modules (`Listener` of
   * `Listener as BrokerListener`), only those that are the area's (`isOwn`).
   * @param className A class named `*Host` with `@Injectable` is a host, not a service.
   */
  kindOf(decorators: readonly string[], className: string): string | undefined;
  /**
   * Whether a decorator is the one of its area: not imported from another package. `from` is
   * the module it is imported from, `undefined` when it is not imported.
   */
  isOwn(decorator: string, from: string | undefined): boolean;
  /** The endpoint decorators of a class kind; `undefined` for a kind that holds none. */
  endpointsOf(kind: string): Readonly<Record<string, string>> | undefined;
  /** Whether a method of a service counts as public: not static, hidden, `_x`, `$x`. */
  isPublic(method: RoleMethod): boolean;
}

class ClassRolesImpl implements ClassRoles {
  kindOf(decorators: readonly string[], className: string): string | undefined {
    const kinds = decorators.map((d) => CLASS_KINDS[d]).filter((k) => k !== undefined);
    // A host (`defineHost`) is injectable, but its stereotype is `host`, not `service`.
    if (className.endsWith('Host') && kinds.includes('service')) {
      return 'host';
    }
    return KIND_ORDER.find((k) => kinds.includes(k)) ?? kinds[0];
  }

  isOwn(decorator: string, from: string | undefined): boolean {
    const own = DECORATOR_PACKAGES[decorator];
    return own === undefined || from === undefined || from.startsWith('.') || from === own;
  }

  endpointsOf(kind: string): Readonly<Record<string, string>> | undefined {
    return ENDPOINTS[kind];
  }

  isPublic(method: RoleMethod): boolean {
    return (
      !method.isStatic &&
      !method.isHidden &&
      !method.name.startsWith('_') &&
      !method.name.startsWith('$') &&
      !method.name.startsWith('#')
    );
  }
}

/** Tells the roles of classes from the names of their decorators. */
export const classRoles: ClassRoles = new ClassRolesImpl();

/** The kinds of manifest entries that are decorators. */
export const DECORATOR_KINDS: ReadonlySet<string> = new Set([
  'decorator',
  'validator',
  'pipe',
  'enricher',
  'check',
  'interceptor',
]);

/**
 * The targets a decorator definition of a manifest allows (`class`, `method`, `getter`, `setter`,
 * `field`, `accessor`), with the defaults of its definer: a validator or a pipe is for fields, an
 * enricher, a check or an interceptor for classes and methods. `undefined` when it does not say.
 * Shared by `leyyo doctor` and `leyyo/decorator-target` (cli-705).
 */
export function decoratorTargets(entry: {
  readonly kind: string;
  readonly targets?: readonly string[];
}): readonly string[] | undefined {
  if (entry.targets !== undefined) {
    return entry.targets;
  }
  if (entry.kind === 'validator' || entry.kind === 'pipe') {
    return ['field'];
  }
  return ['enricher', 'check', 'interceptor'].includes(entry.kind)
    ? ['class', 'method']
    : undefined;
}
