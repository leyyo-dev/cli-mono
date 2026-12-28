// Runs inside the application (the task `cli.explain`), on the `@leyyo/core` the application
// loaded: it imports nothing of the core itself, only its types, so it reads the registry and the
// container the application filled, never a second copy.
import type * as Core from '@leyyo/core';
import type {
  ExplainDecorator,
  ExplainDependency,
  ExplainField,
  ExplainIo,
  ExplainOutcome,
  ExplainRule,
  ExplainStage,
  ExplainStep,
  ExplainThrows,
  ExplainType,
  ExplainValue,
  ClassExplanation,
  FieldExplanation,
  HandlerExplanation,
} from './explain-types.ts';

/** The parts of `@leyyo/core` the explanation reads. */
export type ExplainCore = Pick<
  typeof Core,
  | 'registry'
  | 'container'
  | 'compileHandler'
  | 'getFqn'
  | 'findByFqn'
  | 'stereotypes'
  | 'typeRecords'
  | 'pipeline'
>;

type AnyClass = Core.AnyClass;
type Entry = Core.DecoratorEntry;
type Planned = Core.PlannedMiddleware;
type TypeNode = Core.HandlerPlan['input'] & object;
type TypeRecord = NonNullable<ReturnType<ExplainCore['typeRecords']['find']>>;

/** The run order of the stages of a call (`HandlerPlan.invoke` of the core). */
const STAGES: readonly ExplainStage[] = [
  'request-enricher',
  'request-check',
  'input-enricher',
  'input-check',
  'call-interceptor',
  'handler-interceptor',
];
const FIELD = 'leyyo.core.Field';
const PII = 'leyyo.core.Pii';
const SECRET = 'leyyo.core.Secret';
const SERVER_SET = 'leyyo.core.ServerSet';
const INJECT = 'leyyo.core.Inject';
const IO = new Set(['leyyo.core.Input', 'leyyo.core.Output']);
/** Tagged on a decorator that opens a handler or a class: `@Public` of a security package. */
const OPENS_SECURITY = 'opens-security';
/** The categories a handler shows in sections of their own, not among the other decorators. */
const SHOWN = new Set(['endpoint', 'host', 'middleware', 'policy', 'method-interceptor']);
/** How deep the options of a decorator are written. */
const MAX_DEPTH = 5;
/** The most close matches an unknown target lists. */
const MAX_MATCHES = 8;

/**
 * Explains a target of the running application from its registry and container: a handler
 * (`Class.method`), a class (`Class`, its name or FQN) or a field (`Type.field`, of a class or of
 * a record of `leyyo extract`).
 */
export interface ExplainCollector {
  /** The explanation of `target`, or the close matches when nothing is named so. */
  collect(core: ExplainCore, target: string): ExplainOutcome;
}

class ExplainCollectorImpl implements ExplainCollector {
  collect(core: ExplainCore, target: string): ExplainOutcome {
    const name = target.trim();
    const whole = this._findClass(core, name);
    if (whole.found !== undefined) {
      return this._class(core, name, whole.found);
    }
    if (whole.ambiguous.length > 0) {
      return this._miss(name, whole.ambiguous, `several classes are named ${name}`);
    }
    const at = name.lastIndexOf('.');
    if (at > 0 && at < name.length - 1) {
      const owner = name.slice(0, at);
      const member = name.slice(at + 1);
      const found = this._findClass(core, owner);
      if (found.found !== undefined) {
        return this._member(core, name, found.found, member);
      }
      if (found.ambiguous.length > 0) {
        return this._miss(
          name,
          found.ambiguous.map((n) => `${n}.${member}`),
          `several classes are named ${owner}`,
        );
      }
      const record = this._findRecord(core, owner);
      if (record?.record.fields?.[member] !== undefined) {
        return this._field(core, name, undefined, record, member);
      }
    }
    return this._miss(name, this._closest(core, name));
  }

  /** A member of a class: a handler, a field, or what it is not. */
  private _member(
    core: ExplainCore,
    target: string,
    cls: AnyClass,
    member: string,
  ): ExplainOutcome {
    const entries = core.registry.decoratorsOf(cls).filter((e) => e.member === member);
    if (entries.some((e) => e.def.category === 'endpoint')) {
      return this._handler(core, target, cls, member);
    }
    const record = this._recordOf(core, cls);
    if (entries.length > 0 || record?.record.fields?.[member] !== undefined) {
      if (this._isMethod(cls, member)) {
        return this._miss(
          target,
          this._handlersOf(core, cls),
          `${cls.name}.${member} is a method without an endpoint decorator`,
        );
      }
      return this._field(core, target, cls, record, member);
    }
    if (this._isMethod(cls, member)) {
      return this._miss(
        target,
        this._handlersOf(core, cls),
        `${cls.name}.${member} is a method without an endpoint decorator`,
      );
    }
    const members = [
      ...this._handlersOf(core, cls),
      ...this._fieldsOf(core, cls).map((f) => `${cls.name}.${f}`),
    ];
    const close = this._rank(target, members);
    return this._miss(
      target,
      close.length > 0 ? close : members.slice(0, MAX_MATCHES),
      `${cls.name} has no handler or field ${member}`,
    );
  }

  private _handler(
    core: ExplainCore,
    target: string,
    cls: AnyClass,
    member: string,
  ): HandlerExplanation {
    const all = core.registry.decoratorsOf(cls);
    const ofMethod = all.filter((e) => e.member === member);
    const ofClass = all.filter((e) => e.member === undefined);
    const problems: string[] = [];
    let plan: Core.HandlerPlan | undefined;
    try {
      plan = core.compileHandler(cls, member);
    } catch (e) {
      problems.push(this._messageOf(e));
      // Planned again without the checks of its input and output (as for a transport that types
      // them by a schema), so a handler the core refuses still shows its route and pipeline.
      plan = this._safe(() => core.compileHandler(cls, member, { typedBySchema: true }), undefined);
    }
    const pipeline = plan === undefined ? [] : this._steps(plan.middleware);
    const publicAt = ofMethod.some((e) => e.def.tags.includes(OPENS_SECURITY))
      ? 'method'
      : ofClass.some((e) => e.def.tags.includes(OPENS_SECURITY))
        ? 'class'
        : undefined;
    const ran = new Set(plan?.middleware.map((m) => m.def.fqn) ?? []);
    const dropped =
      publicAt === undefined
        ? []
        : [
            ...core.pipeline.middleware.map((m) => m.def.fqn),
            ...(publicAt === 'method'
              ? ofClass.filter((e) => e.def.category === 'middleware').map((e) => e.def.root.fqn)
              : []),
          ].filter(
            (fqn, index, list) =>
              !ran.has(fqn) &&
              list.indexOf(fqn) === index &&
              core.registry.findDefinition(fqn)?.tags.includes('security') === true,
          );
    const host = ofClass.find((e) => e.def.category === 'host');
    const both = [...ofMethod, ...ofClass];
    const limits: Record<string, number> = {};
    for (const [key, value] of Object.entries(plan?.durationLimits ?? {})) {
      if (typeof value === 'number') {
        limits[key] = value;
      }
    }
    const fqn = this._fqnOf(core, cls);
    const input =
      plan === undefined ? undefined : this._io(core, plan, ofMethod, 'input', problems);
    const output =
      plan === undefined ? undefined : this._io(core, plan, ofMethod, 'output', problems);
    return {
      version: 1,
      kind: 'handler',
      target,
      class: cls.name,
      ...(fqn === undefined ? {} : { fqn }),
      parents: this._parentsOf(cls),
      member,
      transport: plan?.context ?? host?.def.contexts?.[0] ?? 'unknown',
      ...(host === undefined ? {} : { host: this._decorator(host) }),
      endpoints: ofMethod
        .filter((e) => e.def.category === 'endpoint')
        .map((e) => this._decorator(e)),
      pipeline,
      security: {
        isPublic: publicAt !== undefined,
        ...(publicAt === undefined ? {} : { publicAt }),
        checks: pipeline.filter((s) => s.isSecurity),
        policies: both.filter((e) => e.def.category === 'policy').map((e) => this._decorator(e)),
        dropped,
      },
      ...(input === undefined ? {} : { input }),
      ...(output === undefined ? {} : { output }),
      durationLimits: limits,
      interceptors: both
        .filter((e) => e.def.category === 'method-interceptor')
        .map((e) => this._decorator(e)),
      throws: ofMethod.filter((e) => this._isThrows(e)).flatMap((e) => this._throwsOf(core, e)),
      dependencies: this._dependencies(core, cls),
      decorators: both
        .filter(
          (e) =>
            !SHOWN.has(e.def.category) &&
            !this._isThrows(e) &&
            !IO.has(e.def.root.fqn) &&
            !e.def.tags.includes(OPENS_SECURITY),
        )
        .map((e) => this._decorator(e)),
      problems,
    };
  }

  private _class(core: ExplainCore, target: string, cls: AnyClass): ClassExplanation {
    const fqn = this._fqnOf(core, cls);
    const role = core.stereotypes.of(cls);
    const scope = this._scopeOf(core, cls);
    return {
      version: 1,
      kind: 'class',
      target,
      class: cls.name,
      ...(fqn === undefined ? {} : { fqn }),
      parents: this._parentsOf(cls),
      ...(role === undefined
        ? {}
        : {
            stereotype: { kind: role.kind, ...(role.sub === undefined ? {} : { sub: role.sub }) },
          }),
      ...(scope === undefined ? {} : { scope }),
      dependencies: this._dependencies(core, cls),
      decorators: core.registry
        .decoratorsOf(cls)
        .filter((e) => e.member === undefined)
        .map((e) => this._decorator(e)),
      handlers: this._handlersOf(core, cls),
      fields: this._fieldsOf(core, cls),
    };
  }

  private _field(
    core: ExplainCore,
    target: string,
    cls: AnyClass | undefined,
    record: { readonly fqn: string; readonly record: TypeRecord } | undefined,
    member: string,
  ): FieldExplanation {
    const fqn = cls === undefined ? record?.fqn : this._fqnOf(core, cls);
    return {
      version: 1,
      kind: 'field',
      target,
      owner: cls?.name ?? this._lastOf(record?.fqn ?? target),
      ...(fqn === undefined ? {} : { fqn }),
      field: this._explainField(core, cls, record?.record, member),
    };
  }

  private _miss(target: string, matches: readonly string[], reason?: string): ExplainOutcome {
    return {
      version: 1,
      kind: 'not-found',
      target,
      matches,
      ...(reason === undefined ? {} : { reason }),
    };
  }

  /** The middleware of a plan in the order a call runs them. */
  private _steps(middleware: readonly Planned[]): ExplainStep[] {
    return middleware
      .map((m) => ({ m, stage: this._stageOf(m) }))
      .sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage))
      .map(({ m, stage }) => {
        const options = this._value(m.options, 0);
        return {
          stage,
          fqn: m.def.fqn,
          name: this._lastOf(m.def.fqn),
          scope: m.scope,
          isSecurity: m.def.tags.includes('security'),
          ...(options === undefined ? {} : { options }),
        };
      });
  }

  private _stageOf(m: Planned): ExplainStage {
    switch (m.def.middlewareKind) {
      case 'enricher':
        return m.def.stage === 'input' ? 'input-enricher' : 'request-enricher';
      case 'check':
        return m.def.stage === 'input' ? 'input-check' : 'request-check';
      case 'interceptor':
        return m.def.wraps === 'call' ? 'call-interceptor' : 'handler-interceptor';
    }
  }

  /** The input or the output of a handler: its type, where it comes from and its types' fields. */
  private _io(
    core: ExplainCore,
    plan: Core.HandlerPlan,
    ofMethod: readonly Entry[],
    part: 'input' | 'output',
    problems: string[],
  ): ExplainIo | undefined {
    let node: TypeNode | undefined;
    try {
      node = plan[part];
    } catch (e) {
      problems.push(this._messageOf(e));
      return undefined;
    }
    if (node === undefined) {
      return undefined;
    }
    const written = ofMethod.find(
      (e) => e.def.root.fqn === (part === 'input' ? 'leyyo.core.Input' : 'leyyo.core.Output'),
    );
    const given = written?.options;
    const rest =
      given !== null && typeof given === 'object'
        ? Object.fromEntries(Object.entries(given).filter(([key]) => key !== 'type'))
        : {};
    const options = Object.keys(rest).length > 0 ? this._value(rest, 0) : undefined;
    // A class given to `@Input` / `@Output` is that class, whatever name its node got.
    const type =
      given !== null && typeof given === 'object' ? (given as { type?: unknown }).type : undefined;
    const writtenClass = typeof type === 'function' ? (type as AnyClass) : undefined;
    const names = writtenClass === undefined ? [...new Set(this._refsOf(node))] : [];
    return {
      type:
        writtenClass === undefined
          ? this._print(node)
          : (this._fqnOf(core, writtenClass) ?? writtenClass.name),
      source: written === undefined ? 'record' : 'decorator',
      ...(options === undefined ? {} : { options }),
      types:
        writtenClass === undefined
          ? names.flatMap((n) => {
              const found = this._explainType(core, n);
              return found === undefined ? [] : [found];
            })
          : [this._typeOfClass(core, writtenClass.name, writtenClass)],
    };
  }

  /** A type a handler's input or output names, with its fields; none for a primitive. */
  private _explainType(core: ExplainCore, name: string): ExplainType | undefined {
    const cls = this._findClass(core, name).found;
    if (cls !== undefined) {
      return this._typeOfClass(core, name, cls);
    }
    const record = this._findRecord(core, name);
    if (record === undefined) {
      return undefined;
    }
    return {
      name,
      fqn: record.fqn,
      fields: Object.keys(record.record.fields ?? {}).map((f) =>
        this._explainField(core, undefined, record.record, f),
      ),
    };
  }

  /** A class as a type: its fields with their decorators and its record. */
  private _typeOfClass(core: ExplainCore, name: string, cls: AnyClass): ExplainType {
    const fqn = this._fqnOf(core, cls);
    const record = this._recordOf(core, cls)?.record;
    return {
      name,
      ...(fqn === undefined ? {} : { fqn }),
      fields: this._fieldsOf(core, cls).map((f) => this._explainField(core, cls, record, f)),
    };
  }

  /** What applies to one field: its type, rules, pipes, views and masks. */
  private _explainField(
    core: ExplainCore,
    cls: AnyClass | undefined,
    record: TypeRecord | undefined,
    name: string,
  ): ExplainField {
    const entries =
      cls === undefined ? [] : core.registry.decoratorsOf(cls).filter((e) => e.member === name);
    const recorded = record?.fields?.[name];
    const field = entries.find((e) => e.def.root.fqn === FIELD);
    const known = new Set([FIELD, PII, SECRET, SERVER_SET]);
    const type = this._typeText(field?.options) ?? recorded?.type;
    const ofRecord = (recorded?.rules ?? []).map((r) => {
      const options = this._value(r.options, 0);
      return {
        rule: {
          fqn: r.fqn,
          name: this._lastOf(r.fqn),
          ...(options === undefined ? {} : { options }),
          source: 'record' as const,
        },
        isPipe: core.registry.findDefinition(r.fqn)?.category === 'pipe',
      };
    });
    const ofCategory = (category: string): ExplainRule[] =>
      entries
        .filter((e) => e.def.category === category && !known.has(e.def.root.fqn))
        .map((e) => {
          const options = this._value(e.options, 0);
          return {
            fqn: e.def.fqn,
            name: this._lastOf(e.def.fqn),
            ...(options === undefined ? {} : { options }),
            source: 'decorator' as const,
          };
        });
    const isView = (e: Entry): boolean =>
      e.def.tags.includes('view') || e.def.tags.includes('group');
    const pii = entries.find((e) => e.def.root.fqn === PII);
    return {
      name,
      ...(type === undefined ? {} : { type }),
      rules: [...ofCategory('validator'), ...ofRecord.filter((r) => !r.isPipe).map((r) => r.rule)],
      pipes: [...ofCategory('pipe'), ...ofRecord.filter((r) => r.isPipe).map((r) => r.rule)],
      views: entries.filter(isView).map((e) => this._decorator(e)),
      ...(pii === undefined ? {} : { pii: this._value(pii.options, 0) ?? true }),
      isSecret: recorded?.secret === true || entries.some((e) => e.def.root.fqn === SECRET),
      isServerSet:
        recorded?.serverSet === true || entries.some((e) => e.def.root.fqn === SERVER_SET),
      others: entries
        .filter(
          (e) =>
            !known.has(e.def.root.fqn) &&
            e.def.category !== 'validator' &&
            e.def.category !== 'pipe' &&
            !isView(e),
        )
        .map((e) => this._decorator(e)),
    };
  }

  /** What a class takes from the container, with the scope of each key. */
  private _dependencies(core: ExplainCore, cls: AnyClass): ExplainDependency[] {
    const found = new Map<string, { key: unknown; via: Set<ExplainDependency['via'][number]> }>();
    const add = (key: unknown, label: string, via: ExplainDependency['via'][number]): void => {
      const known = found.get(label) ?? { key, via: new Set() };
      known.via.add(via);
      found.set(label, known);
    };
    if (core.container.has(cls)) {
      for (const key of this._safe(() => core.container.$leyyo.dependenciesOf(cls), [])) {
        add(key, this._keyLabel(core, key), 'container');
      }
    }
    for (const id of this._safe(() => core.typeRecords.injectsOf(cls), [])) {
      const name = id.startsWith('#') ? id.slice(1) : id;
      add(this._findClass(core, name).found ?? name, name, 'inject');
    }
    for (const entry of core.registry.decoratorsOf(cls)) {
      if (entry.def.root.fqn === INJECT && entry.member !== undefined) {
        const key = this._keyOf(entry.options);
        add(key, this._keyLabel(core, key), 'accessor');
      }
    }
    return [...found.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, { key, via }]) => {
        const scope = this._scopeOf(core, key);
        return {
          key: label,
          ...(scope === undefined ? {} : { scope }),
          via: [...via].sort(),
        };
      });
  }

  /** The key of an `@Inject` field: its options, a `lazyRef` resolved. */
  private _keyOf(options: unknown): unknown {
    if (options !== null && typeof options === 'object' && 'get' in options) {
      const get = options.get;
      return typeof get === 'function'
        ? this._safe(() => (get as () => unknown)(), options)
        : options;
    }
    return options;
  }

  private _scopeOf(core: ExplainCore, key: unknown): ExplainDependency['scope'] {
    if (typeof key !== 'function' && (typeof key !== 'object' || key === null)) {
      return undefined;
    }
    const ref = key as Core.KeyRef;
    return this._safe(
      () => (core.container.has(ref) ? core.container.$leyyo.scopeOf(ref) : undefined),
      undefined,
    );
  }

  private _keyLabel(core: ExplainCore, key: unknown): string {
    if (typeof key === 'function') {
      return this._fqnOf(core, key as AnyClass) ?? (key.name || '(anonymous)');
    }
    if (typeof key === 'object' && key !== null && 'fqn' in key && typeof key.fqn === 'string') {
      return key.fqn;
    }
    return typeof key === 'string' ? key : String(key);
  }

  private _isThrows(e: Entry): boolean {
    return e.def.root.fqn.endsWith('.Throws');
  }

  /** The error classes of a `@Throws`. */
  private _throwsOf(core: ExplainCore, e: Entry): ExplainThrows[] {
    const list: readonly unknown[] = Array.isArray(e.options) ? e.options : [e.options];
    return list.flatMap((c) => {
      if (typeof c !== 'function') {
        return [];
      }
      const fqn = this._fqnOf(core, c as AnyClass);
      return [{ name: c.name, ...(fqn === undefined ? {} : { fqn }) }];
    });
  }

  /** The handlers of a class: its members with an endpoint decorator. */
  private _handlersOf(core: ExplainCore, cls: AnyClass): string[] {
    return [
      ...new Set(
        core.registry
          .decoratorsOf(cls)
          .filter((e) => e.def.category === 'endpoint' && e.member !== undefined)
          .map((e) => `${cls.name}.${e.member ?? ''}`),
      ),
    ];
  }

  /** The fields of a class: members with decorators that are not methods, and its record's. */
  private _fieldsOf(core: ExplainCore, cls: AnyClass): string[] {
    const decorated = core.registry
      .decoratorsOf(cls)
      .flatMap((e) =>
        e.member === undefined || e.kind === 'method' || this._isMethod(cls, e.member)
          ? []
          : [e.member],
      );
    return [
      ...new Set([...decorated, ...Object.keys(this._recordOf(core, cls)?.record.fields ?? {})]),
    ];
  }

  /**
   * Whether `member` is a method of the class or a class it extends, read from the property
   * descriptors: reading the member would run an accessor of a field.
   */
  private _isMethod(cls: AnyClass, member: string): boolean {
    for (
      let at: unknown = cls.prototype;
      at !== null && at !== undefined && at !== Object.prototype;
      at = Object.getPrototypeOf(at)
    ) {
      const descriptor = Object.getOwnPropertyDescriptor(at, member);
      if (descriptor !== undefined) {
        return typeof descriptor.value === 'function';
      }
    }
    return false;
  }

  /** The record of `leyyo extract` of a class, by its FQN. */
  private _recordOf(
    core: ExplainCore,
    cls: AnyClass,
  ): { readonly fqn: string; readonly record: TypeRecord } | undefined {
    const fqn = this._fqnOf(core, cls);
    const record =
      fqn === undefined ? undefined : this._safe(() => core.typeRecords.find(fqn), undefined);
    return fqn === undefined || record === undefined ? undefined : { fqn, record };
  }

  /** A record of `leyyo extract` by its FQN, or by its last part when one record has it. */
  private _findRecord(
    core: ExplainCore,
    name: string,
  ): { readonly fqn: string; readonly record: TypeRecord } | undefined {
    const exact = this._safe(() => core.typeRecords.find(name), undefined);
    if (exact !== undefined) {
      return { fqn: name, record: exact };
    }
    const all = this._safe(() => core.typeRecords.peek(), undefined);
    const named = [...(all?.entries() ?? [])].filter(([fqn]) => fqn.endsWith(`.${name}`));
    const [only] = named;
    return named.length === 1 && only !== undefined ? { fqn: only[0], record: only[1] } : undefined;
  }

  /** The class of a name or an FQN; the FQNs of the classes sharing a name it does not tell apart. */
  private _findClass(
    core: ExplainCore,
    name: string,
  ): { readonly found: AnyClass | undefined; readonly ambiguous: readonly string[] } {
    const classes = this._classes(core);
    // A class without an FQN is named `Name$3` in a type node.
    const wanted = name.replace(/\$\d+$/, '');
    const byFqn =
      classes.find((c) => this._fqnOf(core, c) === wanted) ??
      this._safe(() => core.findByFqn(wanted), undefined);
    if (typeof byFqn === 'function') {
      return { found: byFqn as AnyClass, ambiguous: [] };
    }
    const byName = classes.filter((c) => c.name === wanted);
    const [only] = byName;
    if (byName.length === 1 && only !== undefined) {
      return { found: only, ambiguous: [] };
    }
    return {
      found: undefined,
      ambiguous: byName.map((c) => this._fqnOf(core, c) ?? c.name),
    };
  }

  /** The classes the application knows: linked by a decorator or provided by the container. */
  private _classes(core: ExplainCore): AnyClass[] {
    const keys = this._safe(() => core.container.$leyyo.keys(), []);
    const known = new Set([
      ...core.registry.$leyyo.linked(),
      ...keys.filter((k): k is AnyClass => typeof k === 'function'),
    ]);
    // A class with member decorators only (a DTO) is linked on its first query: it is found
    // through the decorators that name it (`@Input(CreateOrderDto)`, `@Field(AddressDto)`).
    for (const cls of [...known]) {
      for (const entry of this._safe(() => core.registry.decoratorsOf(cls), [])) {
        for (const named of this._classesIn(entry.options)) {
          known.add(named);
        }
      }
    }
    return [...known];
  }

  /** The classes an option names: itself, or the `type` of an options object. */
  private _classesIn(options: unknown): AnyClass[] {
    if (typeof options === 'function') {
      return options.prototype === undefined ? [] : [options as AnyClass];
    }
    if (options !== null && typeof options === 'object' && 'type' in options) {
      return this._classesIn(options.type);
    }
    return Array.isArray(options) ? options.flatMap((o: unknown) => this._classesIn(o)) : [];
  }

  /** The names close to `target`: of the classes, their handlers and fields, and the records. */
  private _closest(core: ExplainCore, target: string): string[] {
    const names = new Set<string>();
    for (const cls of this._classes(core)) {
      if (cls.name === '') {
        continue;
      }
      names.add(cls.name);
      for (const handler of this._handlersOf(core, cls)) {
        names.add(handler);
      }
      for (const field of this._fieldsOf(core, cls)) {
        names.add(`${cls.name}.${field}`);
      }
    }
    for (const fqn of this._safe(() => core.typeRecords.peek(), undefined)?.keys() ?? []) {
      names.add(fqn);
    }
    return this._rank(target, [...names]);
  }

  /** The names that contain `target` or are a few edits away from it, nearest first. */
  private _rank(target: string, names: readonly string[]): string[] {
    const wanted = target.toLowerCase();
    const limit = Math.max(2, Math.floor(wanted.length / 4));
    return names
      .map((n) => {
        const lower = n.toLowerCase();
        // A name without dots is compared with the class name of an FQN too.
        const short = wanted.includes('.') ? lower : this._lastOf(lower);
        const distance = Math.min(this._distance(wanted, lower), this._distance(wanted, short));
        const contains = lower.includes(wanted) || (lower.length >= 4 && wanted.includes(lower));
        return { n, distance: contains ? Math.min(distance, 1) : distance };
      })
      .filter((m) => m.distance <= limit)
      .sort((a, b) => a.distance - b.distance || a.n.localeCompare(b.n))
      .slice(0, MAX_MATCHES)
      .map((m) => m.n);
  }

  /** The Levenshtein distance of two strings. */
  private _distance(a: string, b: string): number {
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
      const current = [i];
      for (let j = 1; j <= b.length; j++) {
        current[j] = Math.min(
          (previous[j] ?? 0) + 1,
          (current[j - 1] ?? 0) + 1,
          (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
      }
      previous = current;
    }
    return previous[b.length] ?? 0;
  }

  private _decorator(e: Entry): ExplainDecorator {
    const options = this._value(e.options, 0);
    return {
      fqn: e.def.fqn,
      name: this._lastOf(e.def.fqn),
      kind: e.kind,
      ...(e.member === undefined ? {} : { member: e.member }),
      category: e.def.category,
      ...(options === undefined ? {} : { options }),
      origin: e.origin,
    };
  }

  /** The type expression of the options of `@Field`: a string, a class, a node or `{ type }`. */
  private _typeText(options: unknown): string | undefined {
    if (typeof options === 'string') {
      return options;
    }
    if (typeof options === 'function') {
      return options.name;
    }
    if (options !== null && typeof options === 'object') {
      if ('kind' in options && typeof options.kind === 'string') {
        return this._print(options as TypeNode);
      }
      if ('type' in options) {
        return this._typeText(options.type);
      }
    }
    return undefined;
  }

  /** A type node as an expression: `OrderDto[]`, `Page<OrderDto>`, `'a' | 'b'`. */
  private _print(node: TypeNode): string {
    switch (node.kind) {
      case 'ref':
        return node.args.length === 0
          ? node.name
          : `${node.name}<${node.args.map((a) => this._print(a)).join(', ')}>`;
      case 'array': {
        const item = this._print(node.item);
        return node.item.kind === 'union' || node.item.kind === 'intersection'
          ? `(${item})[]`
          : `${item}[]`;
      }
      case 'tuple':
        return `[${node.items.map((i) => this._print(i)).join(', ')}]`;
      case 'union':
        return node.items.map((i) => this._print(i)).join(' | ');
      case 'intersection':
        return node.items.map((i) => this._print(i)).join(' & ');
      case 'literal':
        return JSON.stringify(node.value);
    }
  }

  /** The names a type node refers to, its arguments included. */
  private _refsOf(node: TypeNode): string[] {
    switch (node.kind) {
      case 'ref':
        return [node.name, ...node.args.flatMap((a) => this._refsOf(a))];
      case 'array':
        return this._refsOf(node.item);
      case 'tuple':
      case 'union':
      case 'intersection':
        return node.items.flatMap((i) => this._refsOf(i));
      case 'literal':
        return [];
    }
  }

  /** A value made safe for JSON: classes and functions by name, other objects by their class. */
  private _value(value: unknown, depth: number): ExplainValue | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : String(value);
    }
    if (typeof value === 'bigint' || typeof value === 'symbol') {
      return value.toString();
    }
    if (typeof value === 'function') {
      return value.name === '' ? '(function)' : value.name;
    }
    if (depth >= MAX_DEPTH) {
      return '…';
    }
    if (Array.isArray(value)) {
      return value.map((v: unknown) => this._value(v, depth + 1) ?? null);
    }
    if (value instanceof RegExp) {
      return String(value);
    }
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
    }
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      const fqn = (value as { fqn?: unknown }).fqn;
      const kind = value.constructor.name || 'object';
      return typeof fqn === 'string' ? `${kind}(${fqn})` : `[${kind}]`;
    }
    const out: Record<string, ExplainValue> = {};
    for (const [key, v] of Object.entries(value)) {
      const safe = this._value(v, depth + 1);
      if (safe !== undefined) {
        out[key] = safe;
      }
    }
    return out;
  }

  private _fqnOf(core: ExplainCore, cls: AnyClass): string | undefined {
    return this._safe(() => core.getFqn(cls), undefined);
  }

  /** The classes a class extends, nearest first. */
  private _parentsOf(cls: AnyClass): string[] {
    const out: string[] = [];
    for (
      let at: unknown = Object.getPrototypeOf(cls);
      typeof at === 'function' && at !== Function.prototype;
      at = Object.getPrototypeOf(at)
    ) {
      out.push(at.name);
    }
    return out;
  }

  private _lastOf(fqn: string): string {
    return fqn.slice(fqn.lastIndexOf('.') + 1);
  }

  private _messageOf(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }

  /** The result of `read`, or `fallback` when it throws (an older core, a key it does not know). */
  private _safe<T>(read: () => T, fallback: T): T {
    try {
      return read();
    } catch {
      return fallback;
    }
  }
}

/** Explains a target of the running application from its registry and container. */
export const explainCollector: ExplainCollector = new ExplainCollectorImpl();
