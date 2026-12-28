import fs from 'node:fs';
import path from 'node:path';
import { lazyRecords } from '@leyyo/core';
import {
  Node,
  SyntaxKind,
  VariableDeclarationKind,
  type ClassDeclaration,
  type Decorator,
  type Project,
  type SourceFile,
} from 'ts-morph';
import { packageJson } from './package-json.ts';
import { decoratorOf, relativeFileOf, relativeOf, type FillProblem } from './fill.ts';
import { exportedNode } from './exported-node.ts';
import type { Manifest } from './manifest.ts';
import { namespaceExpr } from './namespace-expr.ts';
import { packageReading } from './package-reading.ts';
import { projectLayout } from './project-layout.ts';

/** A lazy area: the kind of its records and, for a host class, the decorator of its methods. */
interface LazyArea {
  /** The kind of the records, which the area reads at start (`lazyRecords.of(kind)`). */
  readonly kind: string;
  /**
   * The decorator of the methods the area needs at start (`OnEvent` of a listener). Without one
   * the record's `data` is the first argument of the class decorator (a job's options); with one
   * it is `{ options, methods }`: that argument and, per method decorator, the member and the
   * decorator's arguments (`LazyGenMethod`). With several (the operations of a GraphQL resolver
   * and their `@Input` / `@Output`), each method of the record names its decorator too.
   */
  readonly method?: string | readonly string[];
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
 * The method decorators of a lazy GraphQL resolver its record keeps: the schema is built at start
 * from its operations and their types, without the class (`@GraphqlField` only for the error of
 * `@leyyo/graphql`, a lazy resolver resolves root fields only).
 */
const GRAPHQL_METHODS: readonly string[] = [
  'GraphqlQuery',
  'GraphqlMutation',
  'GraphqlSubscription',
  'GraphqlField',
  'Input',
  'Output',
];

/**
 * The decorators whose classes may be lazy, by name, with their area. A new area adds its
 * decorator here and reads `lazyRecords.of(kind)`; one whose methods are declared too names their
 * decorator, and builds the same data from a loaded class with `lazyRecords.hostDataOf` of
 * `@leyyo/core`.
 */
const LAZY_KINDS: Readonly<Record<string, LazyArea>> = {
  Scheduler: { kind: 'scheduler', isIsolable: true },
  Listener: { kind: 'listener', method: 'OnEvent', isIsolable: true },
  Worker: { kind: 'worker', method: 'OnJob', isIsolable: true },
  Subscriber: { kind: 'subscriber', method: 'OnChannel', isIsolable: true },
  MqttSubscriber: { kind: 'mqtt-subscriber', method: 'OnTopic', isIsolable: true },
  Controller: { kind: 'controller', hasRoutes: true, isIsolable: true },
  WsController: { kind: 'ws-controller', method: 'OnMessage' },
  GraphqlResolver: { kind: 'resolver', method: GRAPHQL_METHODS },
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
  /**
   * `@BodyLimit` of the method, else of the class (server-633): the largest body the route reads,
   * in bytes, which the server holds before the class is loaded (`RecordedRoute.bodyLimitBytes` of
   * `@leyyo/server`); left out without one.
   */
  readonly bodyLimitBytes?: number;
  /**
   * A route of an isolated controller (`@Isolated()`): how the main thread authenticates it before
   * its worker starts, read from `@Authenticate`, `@LoadPermissions` and `@Public` of
   * `@leyyo/security` (`LazyGenSecurity`); left out when none of them stands on the route or its
   * class, and for a controller that is not isolated.
   */
  readonly security?: LazyGenSecurity;
}

/**
 * The security of a route of an isolated controller, as the server of `@leyyo/server` reads it
 * from the record (common-1683): the provider stays on the main thread, which authenticates the
 * caller and loads its grants before the worker starts; the other rules run in the worker.
 */
export interface LazyGenSecurity {
  /**
   * The schemes of the `@Authenticate` of the method, else of the class unless `@Public` stands
   * on the method; `[]` for the provider's defaults.
   */
  readonly authenticate?: readonly string[];
  /** `@LoadPermissions` on the method, or on the class unless `@Public` stands on the method. */
  readonly loadPermissions?: true;
  /** `@Public` on the method (drops the app's and the class's) or on the class (drops the app's). */
  readonly opens?: 'method' | 'class';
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
  /** The decorator, for an area with several method decorators (`LazyArea.method`). */
  readonly decorator?: string;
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
  /**
   * The FQN of the unit the class shares (`@Lazy({ unit: 'RentalsUnit' })`): the module defines
   * it once, with the files of all its classes (`LazyGenUnit`). Missing for a class that loads
   * alone, in the unit its record makes.
   */
  readonly unit?: string;
}

/**
 * A unit several lazy classes share, as the generated module defines it before their records:
 * `export const rentalsUnit = defineUnit('velo.shop.RentalsUnit', { entries: { ... } })`.
 */
export interface LazyGenUnit {
  /** The FQN of the unit: the name under the namespace of the package, or the dotted name given. */
  readonly fqn: string;
  /** The name of its export: `RentalsUnit` → `rentalsUnit`. */
  readonly name: string;
  /** The FQNs of its classes, sorted. */
  readonly entries: readonly string[];
}

/**
 * The typed handle of a class of `@Isolated()` that no area runs, as `src/leyyo/gen/isolated.ts`
 * exports it: `isolated.entry<T>(fqn, new URL(file, import.meta.url))`, so a caller types neither
 * the FQN nor the URL.
 */
export interface IsolatedGenHandle {
  readonly fqn: string;
  /** The file of the class, relative to the package. */
  readonly file: string;
  /** The class name, imported as a type; the handle is named after it (`adminTaskEntry`). */
  readonly className: string;
}

/**
 * One generated module of lazy records: `src/leyyo/gen/lazy.ts` of a package with one entry, or
 * `src/leyyo/gen/lazy.<entry>.ts` of each entry of a package with several (`entries` below).
 */
export interface LazyGenModule {
  /** The entry that imports it (`src/main.ts`); `undefined` for the one module of the package. */
  readonly entry: string | undefined;
  /** The module, relative to the package (`src/leyyo/gen/lazy.main.ts`). */
  readonly file: string;
  /** The module, absolute. */
  readonly path: string;
  readonly records: readonly LazyGenRecord[];
  /** The shared units of those records (`@Lazy({ unit })`), sorted by FQN; `[]` without any. */
  readonly units: readonly LazyGenUnit[];
  /**
   * The text the module has when it is up to date; `undefined` for `src/leyyo/gen/lazy.ts` of a
   * package with several entries, which `leyyo extract` removes (each entry imports its own module).
   */
  readonly text: string | undefined;
  /**
   * Whether the module on disk differs from the generated one. A module without records that does
   * not exist has nothing to write; one that exists is kept, empty (its entry imports it).
   */
  readonly isStale: boolean;
  /** Whether it was written (or removed). */
  readonly isWritten: boolean;
}

/** What `leyyo extract` found of the lazy classes, and whether their modules are out of date. */
export interface LazyGenResult {
  /** The path of the first module (`modules`), absolute; `src/leyyo/gen/lazy.ts` with one entry. */
  readonly path: string;
  /** The records of every lazy class of the package, sorted by FQN. */
  readonly records: readonly LazyGenRecord[];
  /** The handles of the classes of `@Isolated()` no area runs, sorted by FQN (`isolated` of `projectLayout`). */
  readonly handles: readonly IsolatedGenHandle[];
  /** The text of the first module (`modules`); `''` when it is removed. */
  readonly text: string;
  /** Whether a module is out of date (`modules`). */
  readonly isStale: boolean;
  /** Whether a module was written (`modules`). */
  readonly isWritten: boolean;
  /**
   * The modules: the one module of a package with one entry (or none: an application whose entry
   * package.json does not name), else one per entry with the records it reaches, and
   * `src/leyyo/gen/lazy.ts` to remove when it is left; then `src/leyyo/gen/isolated.ts` when the
   * package has handles or the file exists (written without handles as an empty module).
   */
  readonly modules: readonly LazyGenModule[];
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

/** How deep `bytesOf` follows consts that name other consts. */
const BYTES_DEPTH = 8;

/** The operators `bytesOf` reads between two numbers. */
const BYTES_OPERATORS: ReadonlyMap<SyntaxKind, (left: number, right: number) => number> = new Map([
  [SyntaxKind.PlusToken, (left: number, right: number) => left + right],
  [SyntaxKind.MinusToken, (left: number, right: number) => left - right],
  [SyntaxKind.AsteriskToken, (left: number, right: number) => left * right],
  [SyntaxKind.SlashToken, (left: number, right: number) => left / right],
  [SyntaxKind.AsteriskAsteriskToken, (left: number, right: number) => left ** right],
]);

/**
 * The number an expression of bytes comes to, read statically (`@BodyLimit(...)`, server-633): a
 * numeric literal (`52_428_800`), `-`, `+`, `*`, `/`, `**` and parentheses between such, and a
 * `const` of the package or a package (also imported) whose initializer is one, else whose type
 * is a number literal (`LIMITS.upload` of an object `as const`). `undefined` for anything else.
 */
function bytesOf(node: Node, depth = 0): number | undefined {
  if (depth > BYTES_DEPTH) {
    return undefined;
  }
  if (
    Node.isAsExpression(node) ||
    Node.isSatisfiesExpression(node) ||
    Node.isParenthesizedExpression(node)
  ) {
    return bytesOf(node.getExpression(), depth);
  }
  if (Node.isNumericLiteral(node)) {
    return node.getLiteralValue();
  }
  if (Node.isPrefixUnaryExpression(node)) {
    const operand = bytesOf(node.getOperand(), depth);
    const operator = node.getOperatorToken();
    return operand === undefined
      ? undefined
      : operator === SyntaxKind.MinusToken
        ? -operand
        : operator === SyntaxKind.PlusToken
          ? operand
          : undefined;
  }
  if (Node.isBinaryExpression(node)) {
    const left = bytesOf(node.getLeft(), depth);
    const right = bytesOf(node.getRight(), depth);
    if (left === undefined || right === undefined) {
      return undefined;
    }
    return BYTES_OPERATORS.get(node.getOperatorToken().getKind())?.(left, right);
  }
  if (Node.isIdentifier(node)) {
    const symbol = node.getSymbol();
    const target = symbol?.isAlias() === true ? symbol.getAliasedSymbol() : symbol;
    for (const declaration of target?.getDeclarations() ?? []) {
      if (
        !Node.isVariableDeclaration(declaration) ||
        declaration.getVariableStatement()?.getDeclarationKind() !== VariableDeclarationKind.Const
      ) {
        continue;
      }
      const initializer = declaration.getInitializer();
      if (initializer !== undefined) {
        const value = bytesOf(initializer, depth + 1);
        if (value !== undefined) {
          return value;
        }
      }
    }
  }
  if (Node.isIdentifier(node) || Node.isPropertyAccessExpression(node)) {
    const type = node.getType();
    if (type.isNumberLiteral()) {
      return Number(type.getLiteralValue());
    }
  }
  return undefined;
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
    // A `@ClearProto` of the level drops what it inherits before its own are added (cli-652);
    // one it cannot read matters only when there is something inherited to clear.
    const cleared = methods.length === 0 ? false : clearedBy(owner, method);
    if (cleared === 'unknown') {
      problem(
        `@ClearProto on ${owner.getName() ?? '(anonymous)'} clears by tags or by decorators that are not written inline; leyyo extract cannot tell whether it clears the inherited @${method} methods. Name the decorators inline (@ClearProto({ decorators: [${method}] })), or clear all`,
      );
      return undefined;
    }
    if (cleared) {
      methods = [];
    }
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

/**
 * The methods of the area's method decorators: one decorator's as `methodsOf` gives them; with
 * several, each with its decorator (`LazyGenMethod.decorator`), sorted by member, decorator and
 * arguments. `undefined`, with a problem, when an argument is not literal.
 */
function areaMethodsOf(
  chain: readonly ClassDeclaration[],
  method: string | readonly string[],
  problem: (message: string) => void,
): LazyGenMethod[] | undefined {
  if (typeof method === 'string') {
    return methodsOf(chain, method, problem);
  }
  const methods: LazyGenMethod[] = [];
  for (const decorator of method) {
    const found = methodsOf(chain, decorator, problem);
    if (found === undefined) {
      return undefined;
    }
    methods.push(...found.map((m) => ({ member: m.member, decorator, args: m.args })));
  }
  const keyOf = (m: LazyGenMethod): string =>
    `${m.member}\u0000${m.decorator ?? ''}\u0000${JSON.stringify(m.args)}`;
  return methods.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
}

/**
 * Whether the `@ClearProto` decorators of `owner` clear the inherited methods of the decorator
 * `method`, as the registry applies them (`clears` of `@leyyo/core`): one without options clears
 * every inherited decorator, one with `decorators` those it names. `'unknown'` when one clears by
 * `tags` (the source does not say a decorator's tags) or its options are not written inline.
 */
function clearedBy(owner: ClassDeclaration, method: string): boolean | 'unknown' {
  const file = owner.getSourceFile();
  let isCleared = false;
  for (const decorator of owner.getDecorators()) {
    if (decoratorOf(file, [decorator], 'ClearProto') === undefined) {
      continue;
    }
    const [options] = decorator.getArguments();
    if (options === undefined) {
      isCleared = true;
      continue;
    }
    if (!Node.isObjectLiteralExpression(options)) {
      return 'unknown';
    }
    for (const property of options.getProperties()) {
      if (!Node.isPropertyAssignment(property)) {
        return 'unknown';
      }
      const value = property.getInitializer();
      if (property.getName() === 'tags') {
        const isEmpty = Node.isArrayLiteralExpression(value) && value.getElements().length === 0;
        if (!isEmpty) {
          return 'unknown';
        }
        continue;
      }
      if (property.getName() !== 'decorators') {
        continue;
      }
      if (!Node.isArrayLiteralExpression(value)) {
        return 'unknown';
      }
      for (const element of value.getElements()) {
        if (!Node.isIdentifier(element)) {
          return 'unknown';
        }
        if (importedName(file, element.getText()) === method) {
          isCleared = true;
        }
      }
    }
  }
  return isCleared;
}

/** The name a local identifier of `file` is imported by (`On as OnMessage` -> `On`), or itself. */
function importedName(file: SourceFile, local: string): string {
  for (const declaration of file.getImportDeclarations()) {
    for (const named of declaration.getNamedImports()) {
      if ((named.getAliasNode()?.getText() ?? named.getName()) === local) {
        return named.getName();
      }
    }
  }
  return local;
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
        `@Lazy() ${cls.getName() ?? '(anonymous)'} extends ${written.getText()}, which is no class of the package; ${why}, which leyyo extract reads from the source of the class and of the classes it extends. Keep its base classes in the package, or leave @Lazy() off`,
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
 * `@Version`, `@EventStream`, `@UploadStorage` and `@BodyLimit`. `undefined`, with a problem, when a part the
 * start needs is not a literal or the class serves no route.
 */
function controllerDataOf(
  cls: ClassDeclaration,
  declared: Readonly<Record<string, unknown>>,
  problem: (message: string) => void,
  isIsolated = false,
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
  /** The bytes of a `@BodyLimit`: a whole number from 1, read statically (`bytesOf`). */
  const bytesIn = (decorator: Decorator, where: string): number | undefined => {
    const [first] = decorator.getArguments();
    const bytes = first === undefined ? undefined : bytesOf(first);
    if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 1) {
      state.isLiteral = false;
      problem(
        `The argument of @BodyLimit on ${where} of @Lazy() ${className} is not a whole number from 1 that leyyo extract can read; the server holds the limit from the record until the class loads. Write a number (52_428_800, 50 * 1024 * 1024) or a const of one`,
      );
      return undefined;
    }
    return bytes;
  };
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
  /** The schemes of an `@Authenticate`: its arguments, each a literal string. */
  const schemesOf = (decorator: Decorator, where: string): string[] | undefined => {
    const schemes: string[] = [];
    for (const arg of decorator.getArguments()) {
      const read = jsonOf(arg);
      if (!read.isLiteral || typeof read.value !== 'string') {
        state.isLiteral = false;
        problem(
          `The schemes of @Authenticate on ${where} of @Lazy() @Isolated() ${className} are not literal strings; the main thread authenticates the route from its record, without the class. Write them inline`,
        );
        return undefined;
      }
      schemes.push(read.value);
    }
    return schemes;
  };
  /** The security of a route of an isolated controller (`LazyGenSecurity`). */
  const securityOf = (member: string, where: string): LazyGenSecurity | undefined => {
    const isMethodOpen = onMember(member, 'Public') !== undefined;
    const isClassOpen = onClass('Public') !== undefined;
    const authenticate =
      onMember(member, 'Authenticate') ?? (isMethodOpen ? undefined : onClass('Authenticate'));
    const loads =
      onMember(member, 'LoadPermissions') ??
      (isMethodOpen ? undefined : onClass('LoadPermissions'));
    const schemes = authenticate === undefined ? undefined : schemesOf(authenticate, where);
    const opens = isMethodOpen ? 'method' : isClassOpen ? 'class' : undefined;
    if (schemes === undefined && loads === undefined && opens === undefined) {
      return undefined;
    }
    return {
      ...(schemes === undefined ? {} : { authenticate: schemes }),
      ...(loads === undefined ? {} : { loadPermissions: true as const }),
      ...(opens === undefined ? {} : { opens }),
    };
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
        const limitOf = onMember(member, 'BodyLimit') ?? onClass('BodyLimit');
        const bodyLimitBytes = limitOf === undefined ? undefined : bytesIn(limitOf, where);
        const security = isIsolated ? securityOf(member, where) : undefined;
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
          ...(bodyLimitBytes === undefined ? {} : { bodyLimitBytes }),
          ...(security === undefined ? {} : { security }),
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

/** The name of the export of a unit, from the last part of its FQN: `RentalsUnit` → `rentalsUnit`. */
function unitNameOf(fqn: string): string {
  const last = fqn.slice(fqn.lastIndexOf('.') + 1);
  return `${last.charAt(0).toLowerCase()}${last.slice(1)}`;
}

/** The shared units of the records of one module, sorted by FQN, their entries too. */
function unitsOf(records: readonly LazyGenRecord[]): LazyGenUnit[] {
  const entries = new Map<string, string[]>();
  for (const r of records) {
    if (r.unit !== undefined) {
      entries.set(r.unit, [...(entries.get(r.unit) ?? []), r.fqn]);
    }
  }
  return [...entries]
    .map(([fqn, fqns]) => ({
      fqn,
      name: unitNameOf(fqn),
      entries: fqns.sort((a, b) => a.localeCompare(b, 'en')),
    }))
    .sort((a, b) => a.fqn.localeCompare(b.fqn, 'en'));
}

/**
 * A unit name `@Lazy` takes, as `@leyyo/core` checks it where the class is defined: a name, or a
 * dotted FQN (`RentalsUnit`, `velo.rentals.RentalsUnit`).
 */
const UNIT_NAME = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/;

/** The text of the generated module at `module`; `entry` names the entry of one module of several. */
function lazyText(records: readonly LazyGenRecord[], module: string, entry?: string): string {
  const lines =
    entry === undefined
      ? [
          '// Generated by `leyyo extract` from the classes marked @Lazy(); never edit it by hand. The entry',
          '// imports it before the start: each record tells its area what to start without importing the',
          '// class, whose file loads on its first use.',
        ]
      : [
          '// Generated by `leyyo extract` from the classes marked @Lazy(); never edit it by hand. The entry',
          `// ${entry} imports it before the start, and no other: it holds the records that entry reaches.`,
          '// Each record tells its area what to start without importing the class, whose file loads on',
          '// its first use.',
        ];
  if (records.length === 0) {
    return `${[...lines, 'export {};'].join('\n')}\n`;
  }
  const units = unitsOf(records);
  lines.push(
    units.length === 0
      ? "import { lazyRecords, type LazyEntry } from '@leyyo/core';"
      : "import { defineUnit, lazyRecords, type LazyEntry } from '@leyyo/core';",
  );
  for (const r of records) {
    lines.push(`import type { ${r.className} } from '${importOf(r.file, module)}';`);
  }
  // The shared units first: a record that names one finds it defined, with its class listed.
  for (const unit of units) {
    lines.push(
      '',
      `export const ${unit.name} = defineUnit(${JSON.stringify(unit.fqn)}, {`,
      '  entries: {',
      ...unit.entries.map((fqn) => {
        const file = records.find((r) => r.fqn === fqn)?.file ?? '';
        return `    ${JSON.stringify(fqn)}: () => import('${importOf(file, module)}'),`;
      }),
      '  },',
      '});',
    );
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
      `  load: () => import('${importOf(r.file, module)}'),`,
      // The URL of the same file, which a worker imports by itself; a build reads the .js beside it.
      `  url: new URL('${importOf(r.file, module)}', import.meta.url).href,`,
      ...(r.isolated === true ? ['  isolated: true,'] : []),
      ...(r.unit === undefined ? [] : [`  unit: ${JSON.stringify(r.unit)},`]),
      '});',
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The specifier of a file of the package (`src/jobs/x.ts`) from the generated module at `module`. */
function importOf(file: string, module: string): string {
  const relative = path.posix.relative(path.posix.dirname(module), file);
  return relative.startsWith('.') ? relative : `./${relative}`;
}

/**
 * The problem of a class of `@Isolated()` that will not run in a worker: one of an area that does
 * not run isolated classes (none since common-1682: every lazy area does), or a class of one that does (a job,
 * a queue worker, a controller) without `@Lazy()` (its worker imports its file by the URL of its
 * lazy record). `undefined` for any other class. `module` is the module of the handles.
 */
function isolatedProblemOf(
  cls: ClassDeclaration,
  source: SourceFile,
  file: string,
  module: string,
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
    message = `@Isolated() ${className} is a @${name}, which does not run in a worker yet; it loads and runs on the main thread. Remove @Isolated(), or move the heavy work into an @Isolated() class it calls through its handle in ${module} (isolated now: ${isolable})`;
  } else if (decoratorOf(source, decorators, 'Lazy') === undefined) {
    message = `@Isolated() ${className} runs in a worker only with @Lazy(): the worker imports its file by the URL of its lazy record; add @Lazy()`;
  }
  return message === undefined
    ? undefined
    : { file, line: cls.getStartLineNumber(), class: className, member: undefined, message };
}

/**
 * The handle of a class of `@Isolated()` that no area runs (`IsolatedGenHandle`); `undefined` for
 * any other class, and, with a problem, for such a class without an FQN or not exported.
 */
function handleOf(
  cls: ClassDeclaration,
  source: SourceFile,
  file: string,
  own: Manifest,
  problems: FillProblem[],
): IsolatedGenHandle | undefined {
  const decorators = cls.getDecorators();
  if (
    decoratorOf(source, decorators, 'Isolated') === undefined ||
    Object.keys(LAZY_KINDS).some((name) => decoratorOf(source, decorators, name) !== undefined)
  ) {
    return undefined;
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
  const fqn =
    own.entries.find((e) => e.name === className && e.file === file)?.fqn ??
    fqnOfDecorator(decoratorOf(source, decorators, 'Fqn'), className, own);
  if (fqn === undefined) {
    problem(`@Isolated() ${className} has no FQN; its worker finds it by one. Give it @Fqn(FQN)`);
    return undefined;
  }
  if (!exportedNode.is(cls)) {
    problem(`@Isolated() ${className} is not exported; its worker imports it from its file`);
    return undefined;
  }
  return { fqn, file, className };
}

/**
 * The FQN `@Fqn` gives a class that is no entry of the manifest (a plain class of `@Isolated()`):
 * a string as it is, a namespace (`FQN`, `FQN.sub('billing')`, a const holding one) and the class
 * name, `.of('X')` of one the namespace and `X`; `undefined` without the decorator or for another
 * argument.
 */
function fqnOfDecorator(
  decorator: Decorator | undefined,
  className: string,
  own: Manifest,
): string | undefined {
  const [argument] = decorator?.getArguments() ?? [];
  if (argument === undefined) {
    return undefined;
  }
  const read = jsonOf(argument);
  if (read.isLiteral) {
    return typeof read.value === 'string' ? read.value : undefined;
  }
  const prefix = own.fqnPrefix ?? own.namespace?.prefix;
  if (prefix === undefined) {
    return undefined;
  }
  return namespaceExpr.fqnOf(argument, className, prefix, (identifier) => {
    if (!Node.isIdentifier(identifier)) {
      return undefined;
    }
    const [declaration] = identifier.getDefinitionNodes();
    return Node.isVariableDeclaration(declaration) ? declaration.getInitializer() : undefined;
  });
}

/** The text of `src/leyyo/gen/isolated.ts`. */
function isolatedText(handles: readonly IsolatedGenHandle[], module: string): string {
  const lines = [
    '// Generated by `leyyo extract` from the classes marked @Isolated() that no area runs; never edit it',
    '// by hand. Import the handle where the class is called, never the class: each call of',
    '// handle.run(method, args) runs in a worker of its own, which imports the file of the class.',
  ];
  if (handles.length === 0) {
    return `${[...lines, 'export {};'].join('\n')}\n`;
  }
  lines.push("import { isolated, type IsolatedEntry } from '@leyyo/core';");
  for (const h of handles) {
    lines.push(`import type { ${h.className} } from '${importOf(h.file, module)}';`);
  }
  for (const h of handles) {
    lines.push(
      '',
      `export const ${entryNameOf(h.className)}: IsolatedEntry<${h.className}> = isolated.entry<${h.className}>(`,
      `  ${JSON.stringify(h.fqn)},`,
      // The URL of the file, which the worker imports; a build reads the .js beside it.
      `  new URL('${importOf(h.file, module)}', import.meta.url),`,
      ');',
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * `src/leyyo/gen/isolated.ts` with the handles, compared with the file on disk and written when
 * `isWrite`; `undefined` when there are no handles and no file (nothing to write).
 */
function isolatedModuleOf(
  dir: string,
  handles: readonly IsolatedGenHandle[],
  isWrite: boolean,
): LazyGenModule | undefined {
  const module = projectLayout.of(dir).isolated;
  const target = path.join(dir, module);
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
  if (handles.length === 0 && current === undefined) {
    return undefined;
  }
  const text = isolatedText(handles, module);
  const isStale = current !== text;
  if (isStale && isWrite) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  return {
    entry: undefined,
    file: module,
    path: target,
    records: [],
    units: [],
    text,
    isStale,
    isWritten: isStale && isWrite,
  };
}

/**
 * The problems of the `@Isolated()` classes of the package that `leyyo extract` reports, without
 * generating anything, for `leyyo doctor` (common-1683): a class of an area that does not run
 * isolated classes, one of an area that does without `@Lazy()`, and one without an FQN
 * (`@Fqn`), which its worker finds it by.
 */
export function isolatedProblems(
  dir: string,
  project: Project = packageReading.project(dir),
): FillProblem[] {
  const problems: FillProblem[] = [];
  for (const source of project.getSourceFiles()) {
    const file = relativeOf(dir, source);
    for (const cls of source.getClasses()) {
      const decorators = cls.getDecorators();
      if (decoratorOf(source, decorators, 'Isolated') === undefined) {
        continue;
      }
      const problem = isolatedProblemOf(cls, source, file, projectLayout.of(dir).isolated);
      if (problem !== undefined) {
        problems.push(problem);
      }
      if (decoratorOf(source, decorators, 'Fqn') === undefined) {
        const className = cls.getName() ?? '(anonymous)';
        problems.push({
          file,
          line: cls.getStartLineNumber(),
          class: className,
          member: undefined,
          message: `@Isolated() ${className} has no FQN; its worker finds it by one. Give it @Fqn(FQN)`,
        });
      }
    }
  }
  return problems;
}

/**
 * Generates `src/leyyo/gen/lazy.ts` of the package in `dir` (`leyyo extract`): a record of every class
 * marked `@Lazy()`, with its FQN, its area, the first argument of the area's decorator (literal
 * values only: the start reads it without the class), its hash, the import of its file and the URL
 * of that file, and `isolated: true` for a class of `@Isolated()`. A lazy class without an FQN, of
 * no lazy area, not exported, or with options that are not literal is a problem and is left out.
 * Classes of `@Lazy({ unit: 'RentalsUnit' })` share a unit: the module defines it once
 * (`defineUnit`, `LazyGenUnit`) with the files of all of them, before their records, which name it
 * (cli-1); a unit that is no literal name, of a class of `@Isolated()`, or whose FQN or export name
 * is taken is a problem.
 * A package whose package.json names several entries (`main`, `exports`, `bin`) gets one module
 * per entry instead, `src/leyyo/gen/lazy.<entry>.ts`, with the records that entry reaches, and
 * the routes are checked per entry (`entryModules`). The classes of `@Isolated()` that no area runs
 * get a typed handle each in `src/leyyo/gen/isolated.ts` (`IsolatedGenHandle`). A package without
 * `src/leyyo/` keeps the paths of the old layout (`projectLayout`).
 */
export function generateLazy(
  dir: string,
  own: Manifest,
  project: Project,
  isWrite: boolean,
): LazyGenResult {
  const layout = projectLayout.of(dir);
  const problems: FillProblem[] = [];
  const records: LazyGenRecord[] = [];
  const controllers: GenController[] = [];
  const handles: IsolatedGenHandle[] = [];
  for (const source of project.getSourceFiles()) {
    const file = relativeOf(dir, source);
    for (const cls of source.getClasses()) {
      const decorators = cls.getDecorators();
      const isolatedProblem = isolatedProblemOf(cls, source, file, projectLayout.of(dir).isolated);
      if (isolatedProblem !== undefined) {
        problems.push(isolatedProblem);
      }
      const handle = handleOf(cls, source, file, own, problems);
      if (handle !== undefined) {
        handles.push(handle);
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
      if (!exportedNode.is(cls)) {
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
      const unit = unitOf(
        decoratorOf(source, decorators, 'Lazy'),
        className,
        decoratorOf(source, decorators, 'Isolated') !== undefined,
        own,
        problem,
      );
      if (unit === false) {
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
        const methodNames = (typeof method === 'string' ? [method] : method)
          .map((m) => `@${m}`)
          .join(', ');
        const chain = chainOf(
          cls,
          `the start subscribes a lazy @${name} from the ${methodNames} methods of its record`,
          problem,
        );
        const methods = chain === undefined ? undefined : areaMethodsOf(chain, method, problem);
        if (methods === undefined) {
          continue;
        }
        if (methods.length === 0) {
          problem(
            `@Lazy() ${className} has no ${methodNames} method; a @${name} class without one would never run`,
          );
          continue;
        }
        data = { options: declared, methods };
      }
      if (hasRoutes === true) {
        const routed = controllerDataOf(
          cls,
          declared,
          problem,
          decoratorOf(source, decorators, 'Isolated') !== undefined,
        );
        if (routed === undefined) {
          continue;
        }
        const streamed = routed.routes.find((r) => r.isEventStream === true);
        if (streamed !== undefined && decoratorOf(source, decorators, 'Isolated') !== undefined) {
          problem(
            `@Isolated() ${className} serves ${streamed.method} ${streamed.path} as an @EventStream; an isolated controller answers each call whole from a worker that ends after it, so the server refuses it at start. Move the route to a controller that is not @Isolated()`,
          );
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
        ...(unit === undefined ? {} : { unit }),
      });
    }
  }
  records.sort((a, b) => a.fqn.localeCompare(b.fqn, 'en'));
  problems.push(...unitProblems(records, own, layout.lazy));
  for (const r of records) {
    const first = records.find((o) => o.className === r.className);
    if (first !== undefined && first !== r) {
      problems.push({
        file: r.file,
        line: 1,
        class: r.className,
        member: undefined,
        message: `Two @Lazy() classes are named ${r.className} (the other is in ${first.file}); rename one, their entries are named after them`,
      });
    }
  }
  const entries = entriesOf(dir, project);
  const modules: LazyGenModule[] = [];
  if (entries.length < 2) {
    // One application: every record in one module, checked against every controller.
    problems.push(...conflictProblems(sortControllers(controllers)));
    modules.push(moduleOf(dir, undefined, layout.lazy, records, isWrite));
  } else {
    modules.push(...entryModules(dir, entries, records, controllers, problems, isWrite));
  }
  handles.sort((a, b) => a.fqn.localeCompare(b.fqn, 'en'));
  for (const h of handles) {
    const first = [...records, ...handles].find((o) => o.className === h.className);
    if (first !== undefined && first !== h) {
      problems.push({
        file: h.file,
        line: 1,
        class: h.className,
        member: undefined,
        message: `Two classes of @Lazy() or @Isolated() are named ${h.className} (the other is in ${first.file}); rename one, their handles are named after them`,
      });
    }
  }
  const handleModule = isolatedModuleOf(dir, handles, isWrite);
  if (handleModule !== undefined) {
    modules.push(handleModule);
  }
  const [first] = modules;
  return {
    path: first?.path ?? path.join(dir, layout.lazy),
    records,
    handles,
    text: first?.text ?? '',
    isStale: modules.some((m) => m.isStale),
    isWritten: modules.some((m) => m.isWritten),
    modules,
    problems: uniqueProblems(problems),
  };
}

/**
 * The FQN of the unit `@Lazy({ unit })` names: a plain name under the namespace of the package, a
 * dotted one as it is; `undefined` without the option. `false`, with a problem, for an option that
 * is no literal name, a plain name in a package without a namespace, and a class of `@Isolated()`:
 * a shared unit imports its classes on the main thread, where an isolated class never loads.
 */
function unitOf(
  lazy: Decorator | undefined,
  className: string,
  isIsolated: boolean,
  own: Manifest,
  problem: (message: string) => void,
): string | undefined | false {
  const [argument] = lazy?.getArguments() ?? [];
  if (argument === undefined) {
    return undefined;
  }
  const read = jsonOf(argument);
  if (read.isLiteral && read.value === undefined) {
    return undefined;
  }
  if (
    !read.isLiteral ||
    typeof read.value !== 'object' ||
    read.value === null ||
    Array.isArray(read.value)
  ) {
    problem(
      `The options of @Lazy on ${className} are not literal values; leyyo extract reads the unit from the source: @Lazy({ unit: 'RentalsUnit' })`,
    );
    return false;
  }
  const { unit } = read.value as { readonly unit?: unknown };
  if (unit === undefined) {
    return undefined;
  }
  if (typeof unit !== 'string' || !UNIT_NAME.test(unit)) {
    problem(
      `The unit of @Lazy on ${className} is no name (${JSON.stringify(unit)}); name it as a class is named, @Lazy({ unit: 'RentalsUnit' }), or give its whole FQN`,
    );
    return false;
  }
  if (isIsolated) {
    problem(
      `@Isolated() ${className} cannot share the unit ${unit}: a shared unit imports the files of all its classes on the main thread, and an isolated class loads only in its worker. Remove the unit (@Lazy() with @Isolated()), or remove @Isolated()`,
    );
    return false;
  }
  if (unit.includes('.')) {
    return unit;
  }
  const prefix = own.fqnPrefix ?? own.namespace?.prefix;
  if (prefix === undefined) {
    problem(
      `The unit ${unit} of @Lazy on ${className} needs the namespace of the package for its FQN, and the package has none; add ${projectLayout.current.namespace} (leyyo generate fqn <prefix>), or give the whole FQN: @Lazy({ unit: 'velo.shop.${unit}' })`,
    );
    return false;
  }
  return `${prefix}.${unit}`;
}

/**
 * The problems of the shared units: a unit whose FQN something else of the package has already
 * (a hand-written `defineUnit`, a class), two units whose exports would share a name, and a unit
 * whose export is named like the entry of a lazy class.
 */
function unitProblems(
  records: readonly LazyGenRecord[],
  own: Manifest,
  module: string,
): FillProblem[] {
  const problems: FillProblem[] = [];
  const units = unitsOf(records);
  for (const [index, unit] of units.entries()) {
    const [first] = records.filter((r) => r.unit === unit.fqn);
    const problem = (message: string): void => {
      problems.push({
        file: first?.file ?? module,
        line: 1,
        class: first?.className ?? '(unit)',
        member: undefined,
        message,
      });
    };
    // The generated modules define the units themselves: their own entries are no clash.
    const taken = own.entries.find(
      (e) => e.fqn === unit.fqn && !projectLayout.isLazyModule(e.file),
    );
    if (taken !== undefined) {
      problem(
        `The unit ${unit.fqn} of @Lazy({ unit }) is already the FQN of ${taken.name} (${taken.kind}) in ${taken.file}; leyyo extract defines the unit itself. Name the unit otherwise, or remove ${taken.name}`,
      );
    }
    if (units.findIndex((o) => o.name === unit.name) !== index) {
      problem(
        `Two units of @Lazy({ unit }) end in ${unit.fqn.slice(unit.fqn.lastIndexOf('.') + 1)}; rename one, their exports are named after them`,
      );
    }
    const clash = records.find((r) => entryNameOf(r.className) === unit.name);
    if (clash !== undefined) {
      problem(
        `The unit ${unit.fqn} and the lazy class ${clash.className} would both be exported as ${unit.name}; rename the unit`,
      );
    }
  }
  return problems;
}

/**
 * The controllers in the order the server mounts them: the eager ones first and the lazy ones from
 * their records after them, so the second of two routes, the one closed, is the lazy one.
 */
function sortControllers(controllers: readonly GenController[]): GenController[] {
  return [...controllers].sort((a, b) =>
    a.isLazy !== b.isLazy
      ? Number(a.isLazy) - Number(b.isLazy)
      : a.file === b.file
        ? a.line - b.line
        : a.file < b.file
          ? -1
          : 1,
  );
}

/** The problems without repeats: a conflict of a record in two modules is reported once. */
function uniqueProblems(problems: readonly FillProblem[]): FillProblem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const key = JSON.stringify([p.file, p.line, p.class, p.member, p.message]);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/**
 * A module with its records (`text` given) or `src/leyyo/gen/lazy.ts` to remove (`records`
 * `undefined`), compared with the file on disk and written (or removed) when `isWrite`.
 */
function moduleOf(
  dir: string,
  entry: string | undefined,
  file: string,
  records: readonly LazyGenRecord[] | undefined,
  isWrite: boolean,
): LazyGenModule {
  const target = path.join(dir, file);
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
  if (records === undefined) {
    const isStale = current !== undefined;
    if (isStale && isWrite) {
      fs.rmSync(target);
    }
    return {
      entry,
      file,
      path: target,
      records: [],
      units: [],
      text: undefined,
      isStale,
      isWritten: isStale && isWrite,
    };
  }
  const text = lazyText(records, file, entry);
  const isStale = (records.length > 0 || current !== undefined) && current !== text;
  if (isStale && isWrite) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  return {
    entry,
    file,
    path: target,
    records,
    units: unitsOf(records),
    text,
    isStale,
    isWritten: isStale && isWrite,
  };
}

/** An entry of the package, as package.json names it, with the name of its module. */
interface GenEntry {
  /** The source of the entry, relative to the package: `src/main.ts`. */
  readonly file: string;
  readonly source: SourceFile;
  /** Its module, relative to the package: `src/leyyo/gen/lazy.main.ts`. */
  readonly module: string;
}

/**
 * The entries of the package in `dir`: the files `main`, `exports` (every condition but `types`)
 * and `bin` of its package.json name, read as their sources (`./dist/main.js` → `src/main.ts`),
 * those the project has, in that order and once each. A package that names none (an application
 * started by `node dist/main.js`) has none, and keeps one module.
 */
function entriesOf(dir: string, project: Project): GenEntry[] {
  let json: Record<string, unknown>;
  try {
    json = packageJson.need(dir) as Record<string, unknown>;
  } catch {
    return [];
  }
  const targets: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      targets.push(value);
    } else if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        if (key !== 'types' && key !== './package.json') {
          walk(item);
        }
      }
    }
  };
  walk(json['main']);
  walk(json['exports']);
  walk(json['bin']);
  const layout = projectLayout.of(dir);
  const entries: GenEntry[] = [];
  for (const target of targets) {
    const clean = path.posix.normalize(target.replace(/^\.\//, ''));
    const source = (clean.startsWith('dist/') ? `src/${clean.slice('dist/'.length)}` : clean)
      .replace(/\.js$/, '.ts')
      .replace(/\.mjs$/, '.mts')
      .replace(/\.cjs$/, '.cts');
    const found = project.getSourceFile(path.join(dir, source));
    if (found === undefined || entries.some((e) => e.source === found)) {
      continue;
    }
    const name = path.posix
      .relative('src', source)
      .replace(/\.[cm]?ts$/, '')
      .replaceAll('/', '-');
    entries.push({ file: source, source: found, module: layout.lazyOf(name) });
  }
  return entries;
}

/** What an entry reaches through its imports, read from the sources. */
interface Reach {
  /** Every file of the package its imports reach, the type-only and the dynamic ones too. */
  readonly files: ReadonlySet<SourceFile>;
  /** The files its imports load at run time: without `import type` and `export type`. */
  readonly loaded: ReadonlySet<SourceFile>;
  /** The imports of a generated lazy module in those files: the file and the specifier. */
  readonly lazyImports: readonly { readonly from: SourceFile; readonly specifier: string }[];
}

/**
 * The files `entry` reaches through the relative imports, re-exports and literal `import()` calls
 * of the package; the generated lazy modules are not followed (they only name the lazy classes),
 * their imports are listed instead.
 */
function reachOf(entry: SourceFile): Reach {
  const files = new Set<SourceFile>();
  const loaded = new Set<SourceFile>();
  const lazyImports: { from: SourceFile; specifier: string }[] = [];
  const queue: { readonly file: SourceFile; readonly isLoaded: boolean }[] = [
    { file: entry, isLoaded: true },
  ];
  while (queue.length > 0) {
    const next = queue.shift();
    if (next === undefined) {
      break;
    }
    const { file, isLoaded } = next;
    if (isLoaded ? loaded.has(file) : files.has(file)) {
      continue;
    }
    files.add(file);
    if (isLoaded) {
      loaded.add(file);
    }
    const links: { readonly specifier: string; readonly isTypeOnly: boolean }[] = [
      ...file.getImportDeclarations().map((d) => ({
        specifier: d.getModuleSpecifierValue(),
        isTypeOnly: d.isTypeOnly(),
      })),
      ...file.getExportDeclarations().flatMap((d) => {
        const specifier = d.getModuleSpecifierValue();
        return specifier === undefined ? [] : [{ specifier, isTypeOnly: d.isTypeOnly() }];
      }),
      ...file.getDescendantsOfKind(SyntaxKind.CallExpression).flatMap((call) => {
        const [argument] = call.getArguments();
        return call.getExpression().getKind() === SyntaxKind.ImportKeyword &&
          argument !== undefined &&
          (Node.isStringLiteral(argument) || Node.isNoSubstitutionTemplateLiteral(argument))
          ? [{ specifier: argument.getLiteralValue(), isTypeOnly: false }]
          : [];
      }),
    ];
    for (const link of links) {
      if (!link.specifier.startsWith('.')) {
        continue;
      }
      const linked = path.posix.join(path.posix.dirname(file.getFilePath()), link.specifier);
      if (projectLayout.isLazyModule(linked)) {
        if (isLoaded && !link.isTypeOnly) {
          lazyImports.push({ from: file, specifier: link.specifier });
        }
        continue;
      }
      const target = relativeFileOf(file, link.specifier);
      if (target !== undefined) {
        queue.push({ file: target, isLoaded: isLoaded && !link.isTypeOnly });
      }
    }
  }
  return { files, loaded, lazyImports };
}

/**
 * The modules of a package with several entries (cli-651): each entry gets the records whose class
 * files its imports reach (a type import is enough), and an entry that imports a lazy module also
 * the records no entry reaches; each module is checked against the controllers that entry loads.
 * An entry imports its own module only; `src/leyyo/gen/lazy.ts`, when left, is removed.
 */
function entryModules(
  dir: string,
  entries: readonly GenEntry[],
  records: readonly LazyGenRecord[],
  controllers: readonly GenController[],
  problems: FillProblem[],
  isWrite: boolean,
): LazyGenModule[] {
  const single = projectLayout.of(dir).lazy;
  const reaches = new Map(entries.map((e) => [e, reachOf(e.source)]));
  const fileOf = (source: SourceFile): string => relativeOf(dir, source);
  const isReached = (r: LazyGenRecord, reach: Reach): boolean =>
    [...reach.files].some((f) => fileOf(f) === r.file);
  const unclaimed = records.filter((r) => ![...reaches.values()].some((m) => isReached(r, m)));
  const takers = entries.filter((e) => (reaches.get(e)?.lazyImports.length ?? 0) > 0);
  if (takers.length === 0) {
    for (const r of unclaimed) {
      problems.push({
        file: r.file,
        line: 1,
        class: r.className,
        member: undefined,
        message: `@Lazy() ${r.className} is in no lazy module: no entry of package.json (${entries.map((e) => e.file).join(', ')}) reaches its file or imports its lazy module. Import ./${path.posix.relative('src', entries[0]?.module ?? single)} in the entry that runs it`,
      });
    }
  }
  const lazyOf = new Map(
    controllers.filter((c) => c.isLazy).map((c) => [`${c.file}\u0000${c.className}`, c]),
  );
  const modules: LazyGenModule[] = [];
  for (const entry of entries) {
    const reach = reaches.get(entry);
    if (reach === undefined) {
      continue;
    }
    for (const i of reach.lazyImports) {
      const from = path.posix.dirname(fileOf(i.from));
      const imported = path.posix.join(from, i.specifier).replace(/\.[cm]?[jt]s$/, '');
      if (imported !== entry.module.replace(/\.ts$/, '')) {
        problems.push({
          file: fileOf(i.from),
          line: 1,
          class: '(module)',
          member: undefined,
          message: `${fileOf(i.from)} imports ${i.specifier} and is reached from ${entry.file}, an entry of package.json; with several entries each one imports its own lazy module, holding only the records it reaches. Import ${importOf(entry.module, fileOf(i.from))} instead`,
        });
      }
    }
    const ownRecords = records.filter(
      (r) => isReached(r, reach) || (reach.lazyImports.length > 0 && unclaimed.includes(r)),
    );
    const loaded = new Set([...reach.loaded].map((f) => fileOf(f)));
    problems.push(
      ...conflictProblems(
        sortControllers([
          ...controllers.filter((c) => !c.isLazy && loaded.has(c.file)),
          ...ownRecords.flatMap((r) => {
            const c = lazyOf.get(`${r.file}\u0000${r.className}`);
            return c === undefined ? [] : [c];
          }),
        ]),
      ),
    );
    modules.push(moduleOf(dir, entry.file, entry.module, ownRecords, isWrite));
  }
  if (fs.existsSync(path.join(dir, single))) {
    modules.push(moduleOf(dir, undefined, single, undefined, isWrite));
  }
  return modules;
}
