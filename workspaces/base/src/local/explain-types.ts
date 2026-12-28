/**
 * The JSON of `leyyo explain --json`: what applies to a handler, a class or a field, read from
 * the registry and the container of the running application after the lock. `version` is raised
 * when a field changes its meaning or goes away; new optional fields keep it.
 */
export type Explanation = HandlerExplanation | ClassExplanation | FieldExplanation;

/** A JSON value: the options of a decorator, made safe to write (classes and functions by name). */
export type ExplainValue =
  | string
  | number
  | boolean
  | null
  | readonly ExplainValue[]
  | { readonly [key: string]: ExplainValue };

/** One use of a decorator on a class or a member. */
export interface ExplainDecorator {
  /** The FQN of its definition as written (an alias keeps its own: `leyyo.http.Get`). */
  readonly fqn: string;
  /** The last part of the FQN: `Get`. */
  readonly name: string;
  /** `class`, `method`, `field`, `accessor`, `getter`, `setter`. */
  readonly kind: string;
  /** The member it is on; missing on the class. */
  readonly member?: string;
  /** Its category (`endpoint`, `middleware`, `validator`, `pipe`, `policy`, ...). */
  readonly category: string;
  /** Its options; missing when it takes none. */
  readonly options?: ExplainValue;
  /** `assigned` when it was assigned from outside the source (`registry.assign`). */
  readonly origin: 'direct' | 'assigned';
  /** Where it is written, `src/orders.controller.ts:12`; filled by the CLI from the manifest. */
  readonly at?: string;
}

/** The stage of a middleware in the run order of a call. */
export type ExplainStage =
  | 'request-enricher'
  | 'request-check'
  | 'input-enricher'
  | 'input-check'
  | 'call-interceptor'
  | 'handler-interceptor';

/** One middleware of a handler, in the order it runs. */
export interface ExplainStep {
  readonly stage: ExplainStage;
  /** The FQN of the middleware's definition: `leyyo.security.Authenticate`. */
  readonly fqn: string;
  readonly name: string;
  /** Where it was put: `app` (`pipeline.use`), the class or the method. */
  readonly scope: 'app' | 'class' | 'method';
  /** Tagged `security`: dropped by `@Public`, never by `@Skip`. */
  readonly isSecurity: boolean;
  readonly options?: ExplainValue;
  /** Where it is written; filled by the CLI for a class or method use. */
  readonly at?: string;
}

/** A field of a type, as the input and output pipelines see it. */
export interface ExplainField {
  readonly name: string;
  /** Its type expression: of `@Field`, else of the record of `leyyo extract`. */
  readonly type?: string;
  /** Validators (category `validator`) and the rules of its record, in written order. */
  readonly rules: readonly ExplainRule[];
  /** Pipes (category `pipe`): what changes the value on its way. */
  readonly pipes: readonly ExplainRule[];
  /** `@Expose`, `@Exclude`, `@Groups`: which views and groups see it. */
  readonly views: readonly ExplainDecorator[];
  /** The options of `@Pii` (its mask) when the field holds personal data. */
  readonly pii?: ExplainValue;
  /** A `Secret<T>` or `@Secret`: masked in logs, never sent in answers. */
  readonly isSecret: boolean;
  /** A `ServerSet<T>` or `@ServerSet`: ignored in input. */
  readonly isServerSet: boolean;
  /** The other decorators of the field. */
  readonly others: readonly ExplainDecorator[];
}

/** A rule or a pipe of a field: from a decorator or from the record of `leyyo extract`. */
export interface ExplainRule {
  readonly fqn: string;
  readonly name: string;
  readonly options?: ExplainValue;
  /** `decorator` (written on the field) or `record` (a tag of its type in `types.json`). */
  readonly source: 'decorator' | 'record';
  readonly at?: string;
}

/** A type of an input or an output with its fields. */
export interface ExplainType {
  /** The name or FQN as the type expression gives it. */
  readonly name: string;
  readonly fqn?: string;
  /** Without a class or a record (a primitive, a type no module defines): none. */
  readonly fields: readonly ExplainField[];
}

/** The input or the output of a handler. */
export interface ExplainIo {
  /** The type expression: `OrderDto`, `OrderDto[]`, `undefined`. */
  readonly type: string;
  /** Where the type comes from: `@Input` / `@Output`, or the signature `leyyo extract` recorded. */
  readonly source: 'decorator' | 'record';
  /** The options of `@Input` / `@Output` (groups, view). */
  readonly options?: ExplainValue;
  /** The classes and records the expression names, with their fields. */
  readonly types: readonly ExplainType[];
}

/** A key the class takes from the container. */
export interface ExplainDependency {
  /** The FQN or name of the class or token. */
  readonly key: string;
  /** Its scope in the container; missing when the container does not provide it. */
  readonly scope?: 'singleton' | 'transient' | 'call';
  /**
   * How the class reads it: `container` (its factory or what its instance read when it was
   * made), `inject` (an `inject()` read `leyyo extract` recorded), `accessor` (an `@Inject` field).
   */
  readonly via: readonly ('container' | 'inject' | 'accessor')[];
}

/** An error class a handler may answer with (`@Throws`). */
export interface ExplainThrows {
  readonly name: string;
  readonly fqn?: string;
}

/** What `leyyo explain OrdersController.create` answers. */
export interface HandlerExplanation {
  readonly version: 1;
  readonly kind: 'handler';
  readonly target: string;
  /** The host class: its name, FQN and the classes it extends (nearest first). */
  readonly class: string;
  readonly fqn?: string;
  readonly parents: readonly string[];
  readonly member: string;
  /** The context the host class puts its handlers in: `http`, `event`, `grpc`, ... */
  readonly transport: string;
  /** The host decorator: `@Controller({ path: '/orders' })`. */
  readonly host?: ExplainDecorator;
  /** The endpoint decorators: the routes (`@Get('/:id')`), the events, ... */
  readonly endpoints: readonly ExplainDecorator[];
  /** Every middleware in the order it runs. */
  readonly pipeline: readonly ExplainStep[];
  readonly security: {
    /** `@Public` (a decorator tagged `opens-security`) on the method or the class. */
    readonly isPublic: boolean;
    readonly publicAt?: 'class' | 'method';
    /** The middleware tagged `security` that run, in order. */
    readonly checks: readonly ExplainStep[];
    /** The decorators of category `policy` on the class and the method. */
    readonly policies: readonly ExplainDecorator[];
    /** The FQNs of app or class security middleware `@Public` dropped. */
    readonly dropped: readonly string[];
  };
  readonly input?: ExplainIo;
  readonly output?: ExplainIo;
  /** The time limits merged from the app, the class and the method (`@Duration`). */
  readonly durationLimits: Readonly<Record<string, number>>;
  /** The method interceptors (retries, circuits, caches) of the method and the class. */
  readonly interceptors: readonly ExplainDecorator[];
  /** `@Throws` of the method. */
  readonly throws: readonly ExplainThrows[];
  /** What the host class takes from the container; the call-scoped ones have `scope: 'call'`. */
  readonly dependencies: readonly ExplainDependency[];
  /** The other decorators of the method and the class (`@Version`, `@Status`, docs, ...). */
  readonly decorators: readonly ExplainDecorator[];
  /**
   * What the core refused while planning the handler (its message), when it did; the rest is then
   * planned without the checks of the input and the output.
   */
  readonly problems: readonly string[];
}

/** What `leyyo explain OrderService` answers. */
export interface ClassExplanation {
  readonly version: 1;
  readonly kind: 'class';
  readonly target: string;
  readonly class: string;
  readonly fqn?: string;
  readonly parents: readonly string[];
  /** Its role: `service`, `controller`, `dto`, ...; with its sub-kind when it has one. */
  readonly stereotype?: { readonly kind: string; readonly sub?: string };
  /** Its scope in the container; missing when the container does not provide it. */
  readonly scope?: 'singleton' | 'transient' | 'call';
  readonly dependencies: readonly ExplainDependency[];
  /** The decorators of the class itself. */
  readonly decorators: readonly ExplainDecorator[];
  /** Its handlers (members with an endpoint decorator), as `explain` takes them. */
  readonly handlers: readonly string[];
  /** Its fields with decorators or a record. */
  readonly fields: readonly string[];
  /**
   * Where the class is written (its declaration when the manifest gives it a role, else its first
   * decorator); filled by the CLI from the manifest.
   */
  readonly at?: string;
}

/** What `leyyo explain OrderDto.total` answers. */
export interface FieldExplanation {
  readonly version: 1;
  readonly kind: 'field';
  readonly target: string;
  /** The class or the record the field belongs to. */
  readonly owner: string;
  readonly fqn?: string;
  readonly field: ExplainField;
}

/** What the task writes for a target it cannot find: the targets close to it. */
export interface ExplainMiss {
  readonly version: 1;
  readonly kind: 'not-found';
  readonly target: string;
  readonly matches: readonly string[];
  /** Why it is not one when the name is found but is no handler, class or field. */
  readonly reason?: string;
}

/** What the task writes into `LEYYO_EXPLAIN_OUT`. */
export type ExplainOutcome = Explanation | ExplainMiss;
