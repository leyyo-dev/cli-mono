import fs from 'node:fs';
import path from 'node:path';
import { lazyRecords } from '@leyyo/core';
import {
  Node,
  SyntaxKind,
  type ClassDeclaration,
  type Decorator,
  type Project,
  type SourceFile,
} from 'ts-morph';
import { decoratorOf, relativeOf, type FillProblem } from './fill.ts';
import type { Manifest } from './manifest.ts';

/** Where `leyyo gen` writes the records of the lazy classes of a package, relative to the package. */
export const LAZY_FILE = 'src/leyyo.lazy.gen.ts';

/** A lazy area: the kind of its records and, for a host class, the decorator of its methods. */
interface LazyArea {
  /** The kind of the records, which the area reads at start (`lazyRecords.of(kind)`). */
  readonly kind: string;
  /**
   * The decorator of the methods the area needs at start (`OnEvent` of a listener). Without one
   * the record's `data` is the first argument of the class decorator (a job's options); with one
   * it is `{ options, methods }`: that argument and, per method decorator, the member and the
   * decorator's arguments (`LazyGenMethod`).
   */
  readonly method?: string;
  /**
   * The record holds the routes of an HTTP controller (`LazyGenControllerData`): the area mounts
   * every route at start from it, without importing the class.
   */
  readonly hasRoutes?: true;
  /**
   * The area runs a lazy record marked `isolated` in a worker (`isolated.entry` of `@leyyo/core`,
   * common-1463). On a class of any other area `@Isolated()` is a problem: the class loads and
   * runs on the main thread (`leyyo.core.isolated.loaded.in.main` at run time).
   */
  readonly isIsolable?: true;
}

/**
 * The decorators whose classes may be lazy, by name, with their area. A new area adds its
 * decorator here and reads `lazyRecords.of(kind)`; one whose methods are declared too names their
 * decorator, and builds the same data from a loaded class with `lazyRecords.hostDataOf` of
 * `@leyyo/core`.
 */
const LAZY_KINDS: Readonly<Record<string, LazyArea>> = {
  Scheduler: { kind: 'scheduler', isIsolable: true },
  Listener: { kind: 'listener', method: 'OnEvent' },
  Worker: { kind: 'worker', method: 'OnJob' },
  Subscriber: { kind: 'subscriber', method: 'OnChannel' },
  MqttSubscriber: { kind: 'mqtt-subscriber', method: 'OnTopic' },
  Controller: { kind: 'controller', hasRoutes: true },
};

/** The route decorators of `@leyyo/common-http` and their methods. */
const ROUTE_VERBS: Readonly<Record<string, string>> = {
  Get: 'GET',
  Post: 'POST',
  Put: 'PUT',
  Patch: 'PATCH',
  Delete: 'DELETE',
};

/**
 * A route of a lazy controller, as its record keeps it: what the server needs to mount it at start
 * without the class. The rest of the route (its input, answer, errors, status, middleware) is read
 * from the class when its first call loads it.
 */
export interface LazyGenRoute {
  /** The method of the class that serves it. */
  readonly member: string;
  /** `GET`, `POST`, ... */
  readonly method: string;
  /** The path below the context path: the base path of the class (`@HttpApi`, else `@Controller({ path })`) and the route's. */
  readonly path: string;
  /** `@Version`; 1 without it. */
  readonly version: number;
  /** `@EventStream` stands on it. */
  readonly isEventStream?: true;
  /** `@UploadStorage` of the method, else of the class. */
  readonly uploadStorage?: unknown;
}

/**
 * The `data` of the record of a lazy controller: the argument of `@Controller` (`{}` without one)
 * and its routes, its own and those of the classes it extends (its contract), sorted by member,
 * method, path and version.
 */
export interface LazyGenControllerData {
  readonly options: Readonly<Record<string, unknown>>;
  readonly routes: readonly LazyGenRoute[];
}

/**
 * A method of a lazy host class, as its record keeps it: the member and the arguments of its
 * method decorator, as literals (`{ member: 'created', args: ['orders.order-created'] }`). A
 * method with the decorator twice gives two. Sorted by member, then by the arguments, so the area
 * builds the same list from the loaded class.
 */
export interface LazyGenMethod {
  readonly member: string;
  readonly args: readonly unknown[];
}

/** The record of one lazy class, as the generated module registers it. */
export interface LazyGenRecord {
  readonly fqn: string;
  readonly kind: string;
  /** The file of the class, relative to the package. */
  readonly file: string;
  /** The class name, imported as a type. */
  readonly className: string;
  /**
   * The first argument of the area's decorator, as JSON; for an area with method decorators
   * `{ options, methods: LazyGenMethod[] }`.
   */
  readonly data: Readonly<Record<string, unknown>>;
  readonly hash: string;
  /**
   * The class carries `@Isolated()` of `@leyyo/core`: its area runs it in a worker, which imports
   * its file by the record's `url`.
   */
  readonly isolated?: true;
}

/** What `leyyo gen` found of the lazy classes, and whether their module is out of date. */
export interface LazyGenResult {
  /** The path of `leyyo.lazy.gen.ts`, absolute. */
  readonly path: string;
  readonly records: readonly LazyGenRecord[];
  /** The text the module has when it is up to date. */
  readonly text: string;
  /**
   * Whether the module on disk differs from the generated one. A package without lazy classes and
   * without the module has nothing to write; one that has the module keeps it, empty (its entry
   * imports it).
   */
  readonly isStale: boolean;
  readonly isWritten: boolean;
  readonly problems: readonly FillProblem[];
}

/** The JSON value of an expression written as a literal; `isLiteral: false` for anything else. */
function jsonOf(node: Node): { readonly isLiteral: boolean; readonly value?: unknown } {
  if (
    Node.isAsExpression(node) ||
    Node.isSatisfiesExpression(node) ||
    Node.isParenthesizedExpression(node)
  ) {
    return jsonOf(node.getExpression());
  }
  if (
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node) ||
    Node.isNumericLiteral(node)
  ) {
    return { isLiteral: true, value: node.getLiteralValue() };
  }
  if (Node.isTrueLiteral(node) || Node.isFalseLiteral(node)) {
    return { isLiteral: true, value: node.getLiteralValue() };
  }
  if (Node.isNullLiteral(node)) {
    return { isLiteral: true, value: null };
  }
  if (Node.isIdentifier(node) && node.getText() === 'undefined') {
    // Left out of an object by JSON; a trailing argument is left out (`methodsOf`).
    return { isLiteral: true, value: undefined };
  }
  if (
    Node.isPrefixUnaryExpression(node) &&
    node.getOperatorToken() === SyntaxKind.MinusToken &&
    Node.isNumericLiteral(node.getOperand())
  ) {
    const operand = jsonOf(node.getOperand());
    return { isLiteral: true, value: -(operand.value as number) };
  }
  if (Node.isArrayLiteralExpression(node)) {
    const items = node.getElements().map((e) => jsonOf(e));
    return items.every((i) => i.isLiteral)
      ? { isLiteral: true, value: items.map((i) => i.value) }
      : { isLiteral: false };
  }
  if (Node.isObjectLiteralExpression(node)) {
    const value: Record<string, unknown> = {};
    for (const property of node.getProperties()) {
      if (!Node.isPropertyAssignment(property)) {
        return { isLiteral: false };
      }
      const nameNode = property.getNameNode();
      const name =
        Node.isIdentifier(nameNode) || Node.isStringLiteral(nameNode)
          ? Node.isIdentifier(nameNode)
            ? nameNode.getText()
            : nameNode.getLiteralValue()
          : undefined;
      const initializer = property.getInitializer();
      const item = initializer === undefined ? { isLiteral: false } : jsonOf(initializer);
      if (name === undefined || !item.isLiteral) {
        return { isLiteral: false };
      }
      value[name] = item.value;
    }
    return { isLiteral: true, value };
  }
  return { isLiteral: false };
}

/**
 * The methods of a lazy host class with the area's method decorator, its own and those of the
 * classes it extends (`chain`, the class first), sorted (`LazyGenMethod`), as the registry of
 * `@leyyo/core` reads them from the loaded class (`lazyRecords.hostDataOf`): a method decorator
 * of a class hides the one of a base class on the same member (`inherit: 'override'`), and a
 * member the class overrides without the decorator keeps the base's. `undefined`, with a problem,
 * when an argument is not literal.
 */
function methodsOf(
  chain: readonly ClassDeclaration[],
  method: string,
  problem: (message: string) => void,
): LazyGenMethod[] | undefined {
  let methods: LazyGenMethod[] = [];
  // From the farthest base down to the class, as the registry walks the chain.
  for (const owner of [...chain].reverse()) {
    const own: LazyGenMethod[] = [];
    for (const member of owner.getMethods()) {
      if (member.isStatic()) {
        continue;
      }
      for (const decorator of member.getDecorators()) {
        if (decoratorOf(owner.getSourceFile(), [decorator], method) === undefined) {
          continue;
        }
        const args = decorator.getArguments().map((a) => jsonOf(a));
        if (!args.every((a) => a.isLiteral)) {
          problem(
            `The arguments of @${method} on ${owner.getName() ?? '(anonymous)'}.${member.getName()} are not literal values (a constant or a policy imported from elsewhere); the start reads them from the record, without the class. Write the name ('orders.order-created') or the policy inline`,
          );
          return undefined;
        }
        const values = args.map((a) => a.value);
        // Left out as the area leaves them out of a loaded class (`lazyRecords.hostDataOf`).
        while (values.length > 0 && values.at(-1) === undefined) {
          values.pop();
        }
        own.push({ member: member.getName(), args: values });
      }
    }
    const members = new Set(own.map((m) => m.member));
    methods = [...methods.filter((m) => !members.has(m.member)), ...own];
  }
  const keyOf = (m: LazyGenMethod): string => `${m.member}\u0000${JSON.stringify(m.args)}`;
  return methods.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
}

/** Joins path parts as the server does (`joinPath` of `@leyyo/common-http`): `/orders/:id`. */
function joinPath(...parts: readonly string[]): string {
  const joined = parts
    .flatMap((part) => part.split('/'))
    .filter((segment) => segment !== '')
    .join('/');
  return `/${joined}`;
}

/** The key that orders the routes of a record, as the server orders those of a loaded class. */
function routeKeyOf(r: LazyGenRoute): string {
  return `${r.member}\u0000${r.method}\u0000${r.path}\u0000${String(r.version)}`;
}

/**
 * The class and the classes it extends, the class first; `undefined`, with a problem, when one of
 * them is no class of the package (a contract of another package, a mixin call such as
 * `EntityController(...)`): its decorators cannot be read from the source. `why` says what the
 * start reads from the record (the routes of a controller, the methods of a listener).
 */
function chainOf(
  cls: ClassDeclaration,
  why: string,
  problem: (message: string) => void,
): ClassDeclaration[] | undefined {
  const chain = [cls];
  let current = cls;
  for (;;) {
    const written = current.getExtends();
    if (written === undefined) {
      return chain;
    }
    const base = current.getBaseClass();
    const file = base?.getSourceFile();
    if (base === undefined || file === undefined || file.isDeclarationFile()) {
      problem(
        `@Lazy() ${cls.getName() ?? '(anonymous)'} extends ${written.getText()}, which is no class of the package; ${why}, which leyyo gen reads from the source of the class and of the classes it extends. Keep its base classes in the package, or leave @Lazy() off`,
      );
      return undefined;
    }
    if (chain.includes(base)) {
      return chain;
    }
    chain.push(base);
    current = base;
  }
}

/** The JSON value of the first argument of a decorator; `{ isLiteral: true }` without one. */
function firstArgOf(decorator: Decorator): {
  readonly isLiteral: boolean;
  readonly value?: unknown;
} {
  const [first] = decorator.getArguments();
  return first === undefined ? { isLiteral: true, value: undefined } : jsonOf(first);
}

/**
 * The data of the record of a controller (`LazyGenControllerData`): the argument of its
 * `@Controller` and its routes, read from the decorators of the class and of the classes it
 * extends, as `routesOf` of `@leyyo/common-http` reads them from the loaded class: the base path of
 * `@HttpApi` (else of `@Controller({ path })`), each `@Get`, `@Post`, ... with its path, its
 * `@Version`, `@EventStream` and `@UploadStorage`. `undefined`, with a problem, when a part the
 * start needs is not a literal or the class serves no route.
 */
function controllerDataOf(
  cls: ClassDeclaration,
  declared: Readonly<Record<string, unknown>>,
  problem: (message: string) => void,
): LazyGenControllerData | undefined {
  const chain = chainOf(
    cls,
    'the start mounts the routes of a lazy controller from its record',
    problem,
  );
  if (chain === undefined) {
    return undefined;
  }
  const className = cls.getName() ?? '(anonymous)';
  const decoratorIn = (
    owner: ClassDeclaration,
    decorators: readonly Decorator[],
    name: string,
  ): Decorator | undefined => decoratorOf(owner.getSourceFile(), decorators, name);
  // An object: the closure below sets it, which narrowing of a `let` would not see.
  const state = { isLiteral: true };
  /** The literal argument of a decorator, of the type `isOfType` accepts; a problem otherwise. */
  const literal = (
    decorator: Decorator,
    name: string,
    where: string,
    isOfType: (value: unknown) => boolean,
  ): unknown => {
    const read = firstArgOf(decorator);
    if (!read.isLiteral || !isOfType(read.value)) {
      state.isLiteral = false;
      problem(
        `The argument of @${name} on ${where} of @Lazy() ${className} is not a literal value of its type; the start mounts the routes from the record, without the class. Write it inline`,
      );
      return undefined;
    }
    return read.value;
  };
  const isString = (value: unknown): boolean => typeof value === 'string';
  let base: string | undefined;
  for (const owner of chain) {
    const api = decoratorIn(owner, owner.getDecorators(), 'HttpApi');
    if (api !== undefined) {
      const path = literal(api, 'HttpApi', owner.getName() ?? '(anonymous)', isString);
      if (typeof path !== 'string') {
        return undefined;
      }
      base = path;
      break;
    }
  }
  const own = declared['path'];
  if (base === undefined && own !== undefined && typeof own !== 'string') {
    problem(
      `The path of @Controller on @Lazy() ${className} is not a string; a lazy controller takes its base path as a literal ('/orders'), never from the config`,
    );
    return undefined;
  }
  base ??= (own as string | undefined) ?? '';
  /** The first decorator `name` on the methods `member` of the chain, the class's own first. */
  const onMember = (member: string, name: string): Decorator | undefined => {
    for (const owner of chain) {
      for (const m of owner.getMethods()) {
        const found =
          m.isStatic() || m.getName() !== member
            ? undefined
            : decoratorIn(owner, m.getDecorators(), name);
        if (found !== undefined) {
          return found;
        }
      }
    }
    return undefined;
  };
  const onClass = (name: string): Decorator | undefined => {
    for (const owner of chain) {
      const found = decoratorIn(owner, owner.getDecorators(), name);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  };
  const routes: LazyGenRoute[] = [];
  for (const owner of chain) {
    for (const m of owner.getMethods()) {
      if (m.isStatic()) {
        continue;
      }
      const member = m.getName();
      for (const decorator of m.getDecorators()) {
        const verb = Object.keys(ROUTE_VERBS).find(
          (name) => decoratorIn(owner, [decorator], name) !== undefined,
        );
        if (verb === undefined) {
          continue;
        }
        const where = `${owner.getName() ?? '(anonymous)'}.${member}`;
        const sub =
          decorator.getArguments().length === 0 ? '' : literal(decorator, verb, where, isString);
        const versionOf = onMember(member, 'Version');
        const version =
          versionOf === undefined
            ? 1
            : literal(versionOf, 'Version', where, (v) => Number.isInteger(v));
        const eventStream = onMember(member, 'EventStream');
        const storageOf = onMember(member, 'UploadStorage') ?? onClass('UploadStorage');
        const storage =
          storageOf === undefined
            ? undefined
            : literal(storageOf, 'UploadStorage', where, (v) => v !== undefined && v !== null);
        if (typeof sub !== 'string' || typeof version !== 'number' || !state.isLiteral) {
          continue;
        }
        routes.push({
          member,
          method: ROUTE_VERBS[verb] ?? verb,
          path: joinPath(base, sub),
          version,
          ...(eventStream === undefined ? {} : { isEventStream: true as const }),
          ...(storage === undefined ? {} : { uploadStorage: storage }),
        });
      }
    }
  }
  if (!state.isLiteral) {
    return undefined;
  }
  if (routes.length === 0) {
    problem(
      `@Lazy() ${className} has no route (@Get, @Post, @Put, @Patch, @Delete), its own or of the class it extends; a controller without one would serve nothing`,
    );
    return undefined;
  }
  routes.sort((a, b) =>
    routeKeyOf(a) < routeKeyOf(b) ? -1 : routeKeyOf(a) > routeKeyOf(b) ? 1 : 0,
  );
  return { options: declared, routes };
}

/** A controller of the package with its routes, for the conflicts between routes. */
interface GenController {
  readonly className: string;
  readonly file: string;
  readonly line: number;
  readonly isLazy: boolean;
  readonly routes: readonly LazyGenRoute[];
}

/**
 * The routes no request would reach, as the server finds them at mount (`leyyo.server.route.duplicate`,
 * `.ambiguous`): one method, version and path shape (the names of its parameters left out) served
 * twice. Reported only when a lazy controller takes part: the server finds the others at start
 * anyway, while a lazy one is mounted from its record.
 */
function conflictProblems(controllers: readonly GenController[]): FillProblem[] {
  const problems: FillProblem[] = [];
  const taken = new Map<
    string,
    { readonly where: string; readonly path: string; readonly isLazy: boolean }
  >();
  for (const c of controllers) {
    for (const r of c.routes) {
      const shape = `${r.method} ${r.path.replaceAll(/:[^/]+/g, ':')} v${String(r.version)}`;
      const where = `${c.className}.${r.member}`;
      const other = taken.get(shape);
      if (other === undefined) {
        taken.set(shape, { where, path: r.path, isLazy: c.isLazy });
        continue;
      }
      if (!other.isLazy && !c.isLazy) {
        continue;
      }
      const version = r.version === 1 ? '' : ` (version ${String(r.version)})`;
      problems.push({
        file: c.file,
        line: c.line,
        class: c.className,
        member: r.member,
        message:
          other.path === r.path
            ? `${r.method} ${r.path}${version} is served by both ${other.where} and ${where}; the second is never reached. Give one of them another path, method or version`
            : `${r.method} ${other.path} of ${other.where} and ${r.method} ${r.path} of ${where}${version} take the same requests (their paths differ only in the names of their parameters); give one of them a fixed part that tells them apart`,
      });
    }
  }
  return problems;
}

/**
 * A controller of the package that is not lazy, with the routes that can be read from its source,
 * for the conflicts with the lazy ones; `undefined` for another class. Read quietly: what cannot
 * be read of it is the server's to check at start.
 */
function eagerControllerOf(
  cls: ClassDeclaration,
  source: SourceFile,
  file: string,
): GenController | undefined {
  const decorator = decoratorOf(source, cls.getDecorators(), 'Controller');
  if (decorator === undefined) {
    return undefined;
  }
  const options = firstArgOf(decorator);
  const declared =
    options.isLiteral && typeof options.value === 'object' && options.value !== null
      ? (options.value as Record<string, unknown>)
      : options.isLiteral && options.value === undefined
        ? {}
        : undefined;
  const data =
    declared === undefined
      ? undefined
      : controllerDataOf(cls, declared, () => {
          // Quiet: the server checks an eager controller at start.
        });
  return data === undefined
    ? undefined
    : {
        className: cls.getName() ?? '(anonymous)',
        file,
        line: cls.getStartLineNumber(),
        isLazy: false,
        routes: data.routes,
      };
}

/** The name of the exported entry of a class: `ReportScheduler` → `reportSchedulerEntry`. */
function entryNameOf(className: string): string {
  return `${className.charAt(0).toLowerCase()}${className.slice(1)}Entry`;
}

/** The text of the generated module. */
function lazyText(records: readonly LazyGenRecord[]): string {
  const lines = [
    '// Generated by `leyyo gen` from the classes marked @Lazy(); never edit it by hand. The entry',
    '// imports it before the start: each record tells its area what to start without importing the',
    '// class, whose file loads on its first use.',
  ];
  if (records.length === 0) {
    return `${[...lines, 'export {};'].join('\n')}\n`;
  }
  lines.push("import { lazyRecords, type LazyEntry } from '@leyyo/core';");
  for (const r of records) {
    lines.push(`import type { ${r.className} } from '${importOf(r.file)}';`);
  }
  for (const r of records) {
    lines.push(
      '',
      `export const ${entryNameOf(r.className)}: LazyEntry<${r.className}> = lazyRecords.register({`,
      `  fqn: ${JSON.stringify(r.fqn)},`,
      `  kind: ${JSON.stringify(r.kind)},`,
      `  file: ${JSON.stringify(r.file)},`,
      `  data: ${JSON.stringify(r.data)},`,
      `  hash: ${JSON.stringify(r.hash)},`,
      `  load: () => import('${importOf(r.file)}'),`,
      // The URL of the same file, which a worker imports by itself; a build reads the .js beside it.
      `  url: new URL('${importOf(r.file)}', import.meta.url).href,`,
      ...(r.isolated === true ? ['  isolated: true,'] : []),
      '});',
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The specifier of a file of the package (`src/jobs/x.ts`) from the generated module in `src`. */
function importOf(file: string): string {
  return `./${path.posix.relative('src', file)}`;
}

/**
 * The problem of a class of `@Isolated()` that will not run in a worker: one of an area that does
 * not run isolated classes yet (a listener, a worker, a subscriber, a controller), or a scheduled
 * job without `@Lazy()` (its worker imports its file by the URL of its lazy record). `undefined`
 * for any other class.
 */
function isolatedProblemOf(
  cls: ClassDeclaration,
  source: SourceFile,
  file: string,
): FillProblem | undefined {
  const decorators = cls.getDecorators();
  if (decoratorOf(source, decorators, 'Isolated') === undefined) {
    return undefined;
  }
  const area = Object.entries(LAZY_KINDS).find(
    ([name]) => decoratorOf(source, decorators, name) !== undefined,
  );
  if (area === undefined) {
    return undefined;
  }
  const [name, { isIsolable }] = area;
  const className = cls.getName() ?? '(anonymous)';
  const isolable = Object.entries(LAZY_KINDS)
    .filter(([, a]) => a.isIsolable === true)
    .map(([n]) => `@${n}`)
    .join(', ');
  let message: string | undefined;
  if (isIsolable !== true) {
    message = `@Isolated() ${className} is a @${name}, which does not run in a worker yet; it loads and runs on the main thread. Remove @Isolated(), or move the heavy work into an @Isolated() class it calls with isolated.entry(...) (isolated now: ${isolable})`;
  } else if (decoratorOf(source, decorators, 'Lazy') === undefined) {
    message = `@Isolated() ${className} runs in a worker only with @Lazy(): the worker imports its file by the URL of its lazy record; add @Lazy()`;
  }
  return message === undefined
    ? undefined
    : { file, line: cls.getStartLineNumber(), class: className, member: undefined, message };
}

/**
 * Generates `src/leyyo.lazy.gen.ts` of the package in `dir` (`leyyo gen`): a record of every class
 * marked `@Lazy()`, with its FQN, its area, the first argument of the area's decorator (literal
 * values only: the start reads it without the class), its hash, the import of its file and the URL
 * of that file, and `isolated: true` for a class of `@Isolated()`. A lazy class without an FQN, of
 * no lazy area, not exported, or with options that are not literal is a problem and is left out.
 */
export function generateLazy(
  dir: string,
  own: Manifest,
  project: Project,
  isWrite: boolean,
): LazyGenResult {
  const problems: FillProblem[] = [];
  const records: LazyGenRecord[] = [];
  const controllers: GenController[] = [];
  for (const source of project.getSourceFiles()) {
    const file = relativeOf(dir, source);
    for (const cls of source.getClasses()) {
      const decorators = cls.getDecorators();
      const isolatedProblem = isolatedProblemOf(cls, source, file);
      if (isolatedProblem !== undefined) {
        problems.push(isolatedProblem);
      }
      if (decoratorOf(source, decorators, 'Lazy') === undefined) {
        const eager = eagerControllerOf(cls, source, file);
        if (eager !== undefined) {
          controllers.push(eager);
        }
        continue;
      }
      const className = cls.getName() ?? '(anonymous)';
      const problem = (message: string): void => {
        problems.push({
          file,
          line: cls.getStartLineNumber(),
          class: className,
          member: undefined,
          message,
        });
      };
      const fqn = own.entries.find((e) => e.name === className && e.file === file)?.fqn;
      if (fqn === undefined) {
        problem(`@Lazy() ${className} has no FQN; give it @Fqn(FQN)`);
        continue;
      }
      if (!cls.isExported()) {
        problem(`@Lazy() ${className} is not exported; its record imports it`);
        continue;
      }
      const area = Object.entries(LAZY_KINDS).find(
        ([name]) => decoratorOf(source, decorators, name) !== undefined,
      );
      if (area === undefined) {
        problem(
          `@Lazy() ${className} has no decorator of a lazy area (${Object.keys(LAZY_KINDS)
            .map((k) => `@${k}`)
            .join(', ')})`,
        );
        continue;
      }
      const [name, { kind, method, hasRoutes }] = area;
      const [options] = decoratorOf(source, decorators, name)?.getArguments() ?? [];
      const given = options === undefined ? { isLiteral: true, value: {} } : jsonOf(options);
      // `@Worker(undefined)` gives no options, as `@Worker()`.
      const read =
        given.isLiteral && given.value === undefined ? { isLiteral: true, value: {} } : given;
      if (
        !read.isLiteral ||
        typeof read.value !== 'object' ||
        read.value === null ||
        Array.isArray(read.value)
      ) {
        problem(
          `The options of @${name} on @Lazy() ${className} are not literal values; the start reads them from the record, without the class`,
        );
        continue;
      }
      const declared = read.value as Record<string, unknown>;
      let data: Record<string, unknown> = declared;
      if (method !== undefined) {
        const chain = chainOf(
          cls,
          `the start subscribes a lazy @${name} from the @${method} methods of its record`,
          problem,
        );
        const methods = chain === undefined ? undefined : methodsOf(chain, method, problem);
        if (methods === undefined) {
          continue;
        }
        if (methods.length === 0) {
          problem(
            `@Lazy() ${className} has no @${method} method; a @${name} class without one would never run`,
          );
          continue;
        }
        data = { options: declared, methods };
      }
      if (hasRoutes === true) {
        const routed = controllerDataOf(cls, declared, problem);
        if (routed === undefined) {
          continue;
        }
        controllers.push({
          className,
          file,
          line: cls.getStartLineNumber(),
          isLazy: true,
          routes: routed.routes,
        });
        data = { ...routed };
      }
      records.push({
        fqn,
        kind,
        file,
        className,
        data,
        hash: lazyRecords.hashOf(kind, data),
        // Only an area that runs isolated records gets the mark; any other is a problem above.
        ...(area[1].isIsolable !== true || decoratorOf(source, decorators, 'Isolated') === undefined
          ? {}
          : { isolated: true as const }),
      });
    }
  }
  records.sort((a, b) => a.fqn.localeCompare(b.fqn, 'en'));
  // The server mounts the eager controllers first and the lazy ones from their records after them,
  // so the second of two routes, the one closed, is the lazy one.
  controllers.sort((a, b) =>
    a.isLazy !== b.isLazy
      ? Number(a.isLazy) - Number(b.isLazy)
      : a.file === b.file
        ? a.line - b.line
        : a.file < b.file
          ? -1
          : 1,
  );
  problems.push(...conflictProblems(controllers));
  for (const [index, r] of records.entries()) {
    if (records.findIndex((o) => o.className === r.className) !== index) {
      problems.push({
        file: r.file,
        line: 1,
        class: r.className,
        member: undefined,
        message: `Two @Lazy() classes are named ${r.className}; rename one, their entries are named after them`,
      });
    }
  }
  const target = path.join(dir, LAZY_FILE);
  const text = lazyText(records);
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
  const isStale = (records.length > 0 || current !== undefined) && current !== text;
  if (isStale && isWrite) {
    fs.writeFileSync(target, text);
  }
  return { path: target, records, text, isStale, isWritten: isStale && isWrite, problems };
}
