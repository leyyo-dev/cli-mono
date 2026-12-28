import fs from 'node:fs';
import path from 'node:path';
import { projectLayout } from '@leyyo/cli-manifest/names';
import {
  Node,
  SyntaxKind,
  type CallExpression,
  type ClassDeclaration,
  type ConstructorDeclaration,
  type Decorator,
  type MethodDeclaration,
  type ParameterDeclaration,
  type PropertyDeclaration,
  type SourceFile,
} from 'ts-morph';
import type { ConvertKind } from './convert-kind.ts';
import type { ConvertReason } from './convert-reason.ts';
import { convertMarkers, shortText, type ConvertFields } from './convert-record.ts';
import {
  CONTEXT_PARAMS,
  EXCEPTIONS,
  isNestModule,
  LEYYO,
  LIFECYCLE,
  LIFECYCLE_FACES,
  LOG_METHODS,
  MAPPED_TYPES,
  NEST,
  PARAM_PIPES,
  PARAM_SOURCES,
  PIPELINE_DECORATORS,
  APP_GUARD_OPEN,
  PIPELINE_FACES,
  RAW_PARAMS,
  ROUTE_METHODS,
  SAME_NAMES,
  SCOPES,
  STATUS_ERRORS,
  TOPIC,
  TYPE_DECORATORS,
  VALIDATORS,
} from './nest-tables.ts';
import { classKey, pipelinePlan, type PipelineKind } from './nest-pipeline.ts';
import { configReadOf, type ConfigFacts } from './nest-config.ts';
import {
  federationOf,
  GRAPHQL_OPERATIONS,
  GRAPHQL_TYPES,
  graphqlArgsOf,
  graphqlEnumName,
  graphqlTypeOf,
  type GraphqlType,
} from './nest-graphql.ts';
import {
  channelOf,
  isPubsubNew,
  isPubsubType,
  iteratorTriggerOf,
  PUBSUB_MODULES,
  resolverTypeOf,
} from './nest-pubsub.ts';
import { TOKENS_FILE, tokenFqnArg, type TokenFact } from './nest-tokens.ts';
import { relativeImports } from './relative-imports.ts';
import { requestHeaders } from './request-headers.ts';
import { TextEdits } from './text-edits.ts';

/** An item of a conversion while it is made; its line is read from the written text. */
export interface DraftItem {
  readonly id: number;
  readonly kind: ConvertKind;
  readonly reason: ConvertReason | undefined;
  /** The file of its marker, relative to the project. */
  file: string;
  readonly fields: ConvertFields;
  summary?: string;
  changes?: string[];
  /** `false` for an item of a file that holds no comment. */
  isMarked?: false;
  /** The line it is about, for an item without a marker. */
  line?: number;
}

/** The module files whose classes moved to the entry point, and the notes that go with them. */
export interface ModuleBlock {
  /** The module file, relative to the project. */
  readonly file: string;
  /** The files its classes come from (absolute), imported for their side effects. */
  readonly targets: string[];
  /** The lines (notes) written with the block in the entry point. */
  readonly notes: string[];
  /** The named imports the statements need: the absolute file (without extension) and names. */
  readonly imports: { readonly target: string; readonly names: string[] }[];
  /** The statements written in the entry point before the start (`container.provide`, `pipeline.use`). */
  readonly statements: string[];
  /** Whether the module file is left (with the regions of what did not convert). */
  isKept: boolean;
}

/** What the converter knows of the whole project before it converts a file. */
export interface ConvertFacts {
  /** The FQN prefix of the converted classes (`velo.catalog`), when known. */
  readonly prefix: string | undefined;
  /** The DTO classes of the project: validated fields, mapped types, route inputs. */
  readonly dtos: ReadonlySet<string>;
  /** The enums of the project. */
  readonly enums: ReadonlySet<string>;
  /** The enums `@IsEnum` names; they get a `defineEnum` registration. */
  readonly usedEnums: ReadonlySet<string>;
  /** The next free id of the project. */
  readonly ids: { next(): number };
  /** The entry point (`NestFactory.create`), absolute, when there is one. */
  readonly entry: string | undefined;
  /** The files with a `@Module` class, absolute. */
  readonly moduleFiles: ReadonlySet<string>;
  /**
   * The pipeline classes that become Leyyo middleware or pipes, by name (same name in Leyyo);
   * without a name that classes of several files share and that become different things.
   */
  readonly pipeline: ReadonlyMap<string, PipelineKind>;
  /** The guards that become checks (they answer a boolean), by `classKey`. */
  readonly checks: ReadonlySet<string>;
  /** The tokens of `src/tokens.ts`, by the string key they replace. */
  readonly tokens: ReadonlyMap<string, TokenFact>;
  /** The constants used as keys (`const TIME_ZONE = 'TIME_ZONE'`), declared again as tokens. */
  readonly idTokens: ReadonlyMap<string, TokenFact>;
  /** The config sections that replace the keys of `@nestjs/config`. */
  readonly config: ConfigFacts;
  /** The GraphQL unions of `createUnionType`, by name: their members. */
  readonly unions: ReadonlyMap<string, readonly string[]>;
  /** The channels of `@leyyo/pubsub` of the triggers the subscriptions iterate, by trigger. */
  readonly channels: ReadonlyMap<string, string>;
  /** Whether a guard runs for every route (`useGlobalGuards`, an `APP_GUARD` provider). */
  readonly hasGlobalGuard: boolean;
  /** The module files converted so far, in their order; the entry point writes them. */
  readonly moduleBlocks: ModuleBlock[];
  /** The files moved before the conversion: the new absolute path and the old relative one. */
  readonly moves: ReadonlyMap<
    string,
    { readonly from: string; readonly was?: string; readonly reason?: 'types-file' }
  >;
}

/** Where a local name of a file was imported from. */
interface Imported {
  readonly module: string;
  readonly name: string;
}

/** The fix of an option of `NestFactory.create` the converter does not take over. */
const OPTION_FIX =
  'its counterpart on the HTTP server (the limits and the address with .http({ ... }); it serves plain HTTP, so TLS ends in the proxy or gateway in front), the logger with @leyyo/core; leave it out when Leyyo needs none';

/** The call an expression starts with: `bootstrap()` of `void bootstrap().catch(...)`. */
function startOf(expr: Node): { readonly target: Node; readonly isPlain: boolean } | undefined {
  let at = expr;
  let isPlain = true;
  for (;;) {
    if (
      Node.isVoidExpression(at) ||
      Node.isAwaitExpression(at) ||
      Node.isParenthesizedExpression(at)
    ) {
      at = at.getExpression();
      continue;
    }
    if (!Node.isCallExpression(at)) {
      return undefined;
    }
    const callee = at.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
      return { target: callee, isPlain: isPlain && at.getArguments().length === 0 };
    }
    isPlain = false;
    at = callee.getExpression();
  }
}

/** Whether a statement only keeps the application (`const app = await NestFactory.create(...)`). */
function isPlainCreate(statement: Node, create: Node): boolean {
  let at = create.getParent();
  if (Node.isAwaitExpression(at)) {
    at = at.getParent();
  }
  return (
    Node.isVariableDeclaration(at) &&
    Node.isVariableStatement(statement) &&
    statement.getDeclarations().length === 1
  );
}

/** Whether a node reads the variable or function `name`. */
function usesName(node: Node, name: string | undefined): boolean {
  return node.getDescendantsOfKind(SyntaxKind.Identifier).some((i) => {
    const parent = i.getParent();
    return (
      i.getText() === name &&
      !(Node.isPropertyAccessExpression(parent) && parent.getNameNode() === i)
    );
  });
}

/** A place the converter leaves or flags: its kind, reason and `>` fields. */
interface Flag {
  readonly kind: ConvertKind;
  readonly reason: ConvertReason;
  readonly fields: ConvertFields;
}

/** A route parameter as the input DTO takes it. */
interface InputPart {
  /** `whole` for `@Body() dto`; else the key in the request (`id` of `@Param('id')`). */
  readonly key: string | undefined;
  readonly source: 'Path' | 'Query' | 'Body' | 'Header';
  /** The variable the method body uses. */
  readonly local: string;
  readonly type: string | undefined;
  readonly isOptional: boolean;
  readonly initializer: string | undefined;
  /** The type of `@Field` the pipe gives (`ParseIntPipe`), when there is one. */
  readonly pipeType: string | undefined;
  /** The built-in pipes it had, dropped (`ParseUUIDPipe`). */
  readonly pipes: readonly DroppedPipe[];
  /** The own pipes it had, now field pipes of Leyyo (`@ParseSlugPipe()`). */
  readonly fieldPipes: readonly string[];
  readonly isUuid: boolean;
  /** The header name of `@Headers('x-tenant')`. */
  readonly header?: string;
}

/** A built-in pipe of a route parameter the input DTO makes redundant. */
interface DroppedPipe {
  /** Its name in NestJS (`ParseUUIDPipe`). */
  readonly name: string;
  /** Its text as written (`new ParseUUIDPipe({ version: '4' })`). */
  readonly text: string;
  /** Whether it was given options, which the field does not take over. */
  readonly hasOptions: boolean;
}

/** What a route parameter is for the input of a route. */
type PartOf =
  | { readonly part: InputPart }
  /** Kept in the signature as it is, the method wrapped. */
  | { readonly raw: Flag }
  /** The whole parameter list kept as it is, the method wrapped. */
  | { readonly keep: Flag }
  /** Read from the handler context: `const <local> = ctx.get(CALL_REQUEST)<suffix>`. */
  | { readonly context: { readonly local: string; readonly suffix: string } };

/** The source of a converted `@Subscription`: its trigger, channel, PubSub and options. */
interface SubscriptionSource {
  readonly trigger: string;
  readonly channel: string;
  /** The name of the PubSub declared in the file. */
  readonly receiver: string;
  /** The `return pubSub.asyncIterableIterator(...)` statement. */
  readonly statement: Node;
  /** The `filter` option, a function of the payload and the arguments. */
  readonly filter?: SubscriptionFunction;
  /** The `resolve` option, a function of the payload and the arguments. */
  readonly resolve?: SubscriptionFunction;
}

/** A `filter` or `resolve` of a `@Subscription`: an arrow function or a function expression. */
interface SubscriptionFunction {
  readonly text: string;
  /** How many parameters it takes: the payload, then the arguments. */
  readonly params: number;
  readonly isAsync: boolean;
}

/** The header of a class as it is written again: its decorators, `extends` and `implements`. */
interface ClassHeader {
  decorators: string[];
  faces: string[];
  extendsText: string | undefined;
}

/** An identifier a TypeScript property can be written as without quotes. */
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** The packages whose imports a converted pipeline class may leave unused. */
const FRAMEWORK_TYPES = new Set([
  'rxjs',
  'rxjs/operators',
  'express',
  ...Object.keys(PUBSUB_MODULES),
]);
/** The options of `ConfigModule.forRoot` that change nothing in Leyyo. */
const PLAIN_CONFIG_OPTIONS = new Set(['isGlobal', 'cache', 'expandVariables']);

/**
 * The tokens of `@nestjs/core` that register a pipeline class for every route, with the Leyyo
 * kind it must have to go to `pipeline.use`, the reason of its item, its NestJS interface and the
 * `app.useGlobal*` call it stands for (cli-543).
 */
const APP_TOKENS: Readonly<
  Record<
    string,
    {
      readonly kind: PipelineKind | undefined;
      readonly reason: ConvertReason;
      readonly face: string;
      readonly global: string;
    }
  >
> = {
  APP_GUARD: { kind: 'check', reason: 'guard', face: 'CanActivate', global: 'useGlobalGuards' },
  APP_INTERCEPTOR: {
    kind: 'interceptor',
    reason: 'interceptor',
    face: 'NestInterceptor',
    global: 'useGlobalInterceptors',
  },
  APP_PIPE: { kind: 'pipe', reason: 'pipe', face: 'PipeTransform', global: 'useGlobalPipes' },
  APP_FILTER: {
    kind: undefined,
    reason: 'exception-filter',
    face: 'ExceptionFilter',
    global: 'useGlobalFilters',
  },
};

/** The words of a name in PascalCase (`findOne` → `FindOne`). */
function pascal(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** A route path as Leyyo writes it: with a leading slash (`':id'` → `'/:id'`). */
function routePath(literal: string): string {
  const trimmed = literal.replace(/^\/+|\/+$/g, '');
  return trimmed === '' ? '' : `/${trimmed}`;
}

/**
 * The `super(message, status)` call of a class extending `HttpException`, when its status is one
 * the converter maps (`HttpStatus.CONFLICT`, `409`) and its message is no object: the error class
 * of the status and the message text.
 */
export function httpSuperCall(
  cls: ClassDeclaration,
): { readonly call: Node; readonly message: string; readonly error: string } | undefined {
  const body = cls.getConstructors()[0]?.getBody();
  if (body === undefined || !Node.isBlock(body)) {
    return undefined;
  }
  for (const s of body.getStatements()) {
    const call = Node.isExpressionStatement(s) ? s.getExpression() : undefined;
    if (
      call === undefined ||
      !Node.isCallExpression(call) ||
      call.getExpression().getKind() !== SyntaxKind.SuperKeyword
    ) {
      continue;
    }
    const [message, status] = call.getArguments();
    const error = STATUS_ERRORS[status?.getText().split('.').at(-1) ?? ''];
    if (message === undefined || error === undefined || Node.isObjectLiteralExpression(message)) {
      return undefined;
    }
    return { call, message: message.getText(), error };
  }
  return undefined;
}

/** The class a pipeline decorator or pipe names: `A` or `new A()`; `undefined` for others. */
function middlewareName(node: Node): string | undefined {
  if (Node.isIdentifier(node)) {
    return node.getText();
  }
  if (Node.isNewExpression(node) && node.getArguments().length === 0) {
    return node.getExpression().getText();
  }
  return undefined;
}

/** The plural of a unit of the summary of a `replaced` note. */
function plural(unit: string, count: number): string {
  if (count === 1) {
    return unit;
  }
  return unit.endsWith('s') ? `${unit}es` : `${unit}s`;
}

/**
 * Converts one NestJS source file: collects its changes on the untouched text (`TextEdits`),
 * applies them, then fixes the imports. What it converts is summed up in one `replaced` note at
 * the top; what it cannot convert stays live in a `leyyo-convert#N:start` ... `end` region (so it
 * fails `tsc` once `@nestjs/*` is removed), what it converted with a doubt is wrapped the same
 * way, and every one is an item of `leyyo-convert.json`. Code inside an existing region is left
 * as it is, so a second run marks nothing twice.
 */
export class NestFile {
  /** The items this file made, with their ids. */
  readonly items: DraftItem[] = [];
  /** The Leyyo names the converted code uses, by package. */
  readonly needs = new Map<string, Set<string>>();
  /** Whether the file is left out of the project (a module file that moved to the entry point). */
  isDeleted = false;
  /** The triggers of a PubSub of NestJS converted here, and their channels. */
  readonly channels = new Map<string, string>();
  private readonly _sf: SourceFile;
  private readonly _rel: string;
  private readonly _facts: ConvertFacts;
  private readonly _edits: TextEdits;
  private readonly _imports = new Map<string, Imported>();
  /** NestJS names written again with the same text, now meaning the Leyyo one (`MinLength`). */
  private readonly _rebound = new Set<string>();
  /** NestJS names left in the code on purpose, in a region. */
  private readonly _kept = new Set<string>();
  /** What converted: the line of the source, what and its unit (`field`, `route`, ...). */
  private readonly _changes: { line: number; what: string; unit: string }[] = [];
  /** The names to import from files of the project: the absolute file (with `.ts`) and names. */
  private readonly _localNeeds = new Map<string, Set<string>>();
  /** Changes made only when the constructor they belong to converts. */
  private _pending: { start: number; end: number; text: string }[] = [];
  /** The ranges of the regions already in the file. */
  private readonly _regions: [number, number][] = [];
  private _isModuleFile = false;
  /** The enums `registerEnumType` registered here already. */
  private readonly _definedEnums = new Set<string>();
  /** Whether the controller being converted holds only message patterns (a broker listener). */
  private _isListener = false;
  /** The PubSubs of NestJS declared in the file (`const pubSub = new PubSub()`), by name. */
  private readonly _pubsubs = new Map<string, Node>();
  /** The uses of each PubSub of `_pubsubs` that converted. */
  private readonly _pubsubDone = new Map<string, number>();

  constructor(sf: SourceFile, rel: string, facts: ConvertFacts) {
    this._sf = sf;
    this._rel = rel;
    this._facts = facts;
    this._edits = new TextEdits(sf.getFullText());
    for (const decl of sf.getImportDeclarations()) {
      const module = decl.getModuleSpecifierValue();
      for (const named of decl.getNamedImports()) {
        const local = named.getAliasNode()?.getText() ?? named.getName();
        this._imports.set(local, { module, name: named.getName() });
      }
    }
    this._findRegions();
    for (const s of sf.getVariableStatements()) {
      if (s.isExported() || this._inRegion(s.getStart())) {
        continue;
      }
      for (const v of s.getDeclarations()) {
        if (isPubsubNew(v.getInitializer())) {
          this._pubsubs.set(v.getName(), s);
        }
      }
    }
  }

  /** Whether the file declares a PubSub of NestJS or calls one injected into a class. */
  get hasPubsub(): boolean {
    return (
      this._pubsubs.size > 0 ||
      this._sf
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .some((c) => this._pubsubCallee(c) !== undefined)
    );
  }

  /** Whether the file imports anything of NestJS or its validation libraries. */
  get isNest(): boolean {
    return this._sf.getImportDeclarations().some((d) => isNestModule(d.getModuleSpecifierValue()));
  }

  /** Whether the file declares an enum that `@IsEnum` names and that has no registration yet. */
  get hasEnumToRegister(): boolean {
    const text = this._sf.getFullText();
    return this._sf
      .getEnums()
      .some(
        (e) =>
          this._facts.usedEnums.has(e.getName()) && !text.includes(`defineEnum(${e.getName()}`),
      );
  }

  /** Whether the file declares a constant used as a key of a provider, still a string or symbol. */
  get hasTokenToDeclare(): boolean {
    return this._sf
      .getVariableDeclarations()
      .some(
        (v) =>
          this._facts.idTokens.has(v.getName()) &&
          !(v.getInitializer()?.getText() ?? '').startsWith('token<'),
      );
  }

  /** Converts the file; the new text, or `undefined` when nothing changed. */
  run(): string | undefined {
    if (this._sf.getFullText().includes('NestFactory')) {
      return this._entry();
    }
    this._tokenDeclarations();
    this._pubsubPublishes();
    const isNest = this.isNest;
    if (isNest) {
      for (const cls of this._sf.getClasses()) {
        if (!this._inRegion(cls.getStart())) {
          this._class(cls);
        }
      }
      this._exceptions();
      this._statements();
    }
    this._pubsubDeclarations();
    this._enums();
    if (this.isDeleted) {
      return undefined;
    }
    if (
      this._edits.isEmpty &&
      !isNest &&
      !this._facts.moves.has(this._sf.getFilePath()) &&
      !this.hasImportsToFix
    ) {
      return undefined;
    }
    return this._finish(this._edits.apply());
  }

  // ----- items and regions -----

  /** A new item of this file (or of `file`). */
  private _item(
    kind: ConvertKind,
    reason: ConvertReason | undefined,
    fields: ConvertFields,
    file = this._rel,
  ): DraftItem {
    const item: DraftItem = { id: this._facts.ids.next(), kind, reason, file, fields };
    this.items.push(item);
    return item;
  }

  /** Wraps the lines of `[start, end)` of the source in a region; the code there stays as it is. */
  private _wrap(start: number, end: number, flag: Flag): void {
    const item = this._item(flag.kind, flag.reason, flag.fields);
    this._edits.wrap(
      start,
      end,
      convertMarkers.start(item.id, item.kind, item.reason, item.fields),
      convertMarkers.end(item.id),
    );
  }

  /** `body` (lines without indentation) in a region. */
  private _region(flag: Flag, body: readonly string[], file = this._rel): string[] {
    const item = this._item(flag.kind, flag.reason, flag.fields, file);
    return [
      ...convertMarkers.start(item.id, item.kind, item.reason, item.fields),
      ...body,
      convertMarkers.end(item.id),
    ];
  }

  /** A one-line note, as a line without indentation. */
  private _noteLine(flag: Flag, file = this._rel): string {
    const item = this._item(flag.kind, flag.reason, flag.fields, file);
    return convertMarkers.note(item.id, item.kind, item.reason, item.fields);
  }

  /** A one-line note above the line of `pos`. */
  private _note(pos: number, flag: Flag): void {
    this._edits.above(pos, [this._noteLine(flag)]);
  }

  /** The regions of the source, from its markers. */
  private _findRegions(): void {
    const text = this._sf.getFullText();
    if (!text.includes('leyyo-convert#')) {
      return;
    }
    const offsets = [0];
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) {
      offsets.push(at + 1);
    }
    const open = new Map<number, number>();
    for (const m of convertMarkers.parse(text, this._rel)) {
      const at = offsets[m.line - 1] ?? 0;
      if (m.role === 'start') {
        open.set(m.id, at);
      } else if (m.role === 'end') {
        const start = open.get(m.id);
        if (start !== undefined) {
          this._regions.push([start, offsets[m.line] ?? text.length]);
        }
      }
    }
  }

  private _inRegion(pos: number): boolean {
    return this._regions.some(([start, end]) => start <= pos && pos < end);
  }

  // ----- classes -----

  private _class(cls: ClassDeclaration): void {
    const decorators = cls.getDecorators();
    const nestNames = decorators.map((d) => this._nest(d.getName())?.name);
    const faces = cls.getImplements().map((i) => this._nest(i.getExpression().getText())?.name);
    const name = cls.getName() ?? 'default';
    if (nestNames.includes('Module')) {
      // A module left by an earlier run holds only its regions.
      if (!this._regions.some(([start]) => cls.getStart() <= start && start < cls.getEnd())) {
        this._module(cls);
      }
      return;
    }
    const face = faces.find((f) => f !== undefined && f in PIPELINE_FACES);
    if (face !== undefined && face !== 'ExceptionFilter' && !nestNames.includes('Catch')) {
      this._pipelineClass(cls, face);
      return;
    }
    if (face !== undefined || nestNames.includes('Catch')) {
      const fix = PIPELINE_FACES[face ?? 'ExceptionFilter'];
      const reason =
        fix?.reason === 'guard' && cls.getText().includes('ExecutionContext')
          ? 'guard-context'
          : (fix?.reason ?? 'unknown-decorator');
      this._wrap(cls.getStart(), cls.getEnd(), {
        kind: 'manual',
        reason,
        fields: {
          problem: `${name} is a ${face ?? 'Catch'} of NestJS${reason === 'guard-context' ? '; it reads the ExecutionContext' : ''}`,
          fix: fix?.fix ?? '',
        },
      });
      this._keepNode(cls);
      return;
    }
    const graphql = cls.getDecorators().map((d) => {
      const n = this._nest(d.getName());
      return n?.module === NEST.graphql ? n.name : undefined;
    });
    if (graphql.some((n) => n !== undefined && GRAPHQL_TYPES.has(n))) {
      this._graphqlType(cls);
      return;
    }
    if (graphql.includes('Resolver')) {
      this._graphqlResolver(cls);
      return;
    }
    const foreign = this._foreignKind(cls);
    if (foreign !== undefined) {
      this._wrap(cls.getStart(), cls.getEnd(), foreign);
      this._keepNode(cls);
      return;
    }
    const base = cls.getExtends()?.getExpression().getText();
    const baseNest = base === undefined ? undefined : this._nest(base);
    if (
      baseNest !== undefined &&
      (baseNest.name in EXCEPTIONS || baseNest.name === 'HttpException')
    ) {
      this._errorClass(cls, baseNest.name);
      return;
    }
    if (nestNames.includes('Controller')) {
      this._controller(cls);
    } else if (nestNames.includes('Injectable')) {
      this._injectable(cls);
    } else if (this._facts.dtos.has(name)) {
      this._dto(cls);
    }
  }

  /**
   * A guard, interceptor, pipe or middleware: the check, interceptor, pipe or enricher of
   * `@leyyo/core` with the same name (`@UseGuards(BranchGuard)` becomes `@BranchGuard()`), or a
   * `manual` region around the class when its body reads what Leyyo does not give.
   */
  private _pipelineClass(cls: ClassDeclaration, face: string): void {
    const name = cls.getName() ?? 'default';
    const plan = pipelinePlan(
      cls,
      face,
      this._fqnArg(name),
      (n) => this._nest(n) !== undefined,
      this._facts.config.keys,
      this._facts.checks.has(classKey(this._sf.getFilePath(), name)),
    );
    if ('kind' in plan) {
      for (const c of plan.configClasses) {
        const file = this._facts.config.classes.get(c)?.file;
        if (file !== undefined) {
          this._needLocal(file, c);
        }
      }
      for (const e of plan.edits) {
        if (e.text === '') {
          this._edits.remove(e.start, e.end);
        } else {
          this._edits.replace(e.start, e.end, e.text);
        }
      }
      this._need(LEYYO.core, ...plan.needs);
      for (const r of plan.rejects) {
        this._wrap(r.start, r.end, {
          kind: 'manual',
          reason: 'middleware-next',
          fields: {
            problem: `${name}: next(...) with an error refused the request; it now throws that error`,
            fix: 'check that the enricher fails the call as the middleware did (the error and its status); a middleware that only lets a request through or refuses it is a check (defineCheck)',
            was: r.was,
          },
        });
      }
      if (plan.kind === 'check') {
        this._note(cls.getStart(), {
          kind: 'review',
          reason: 'guard-security',
          fields: {
            why: `${name} is tagged security, so Leyyo counts the routes it guards as secured (leyyo.server.route.unsecured); keep the tag when it decides who may call, remove it when it does not (opening hours, a feature switch) and give those routes a security decorator or @Public(). A guard that checks the caller by itself (an API key, a signature) takes the tag secures-itself too; @Public() never drops such a check, so with it put @${name}() on the routes that need it, not on the whole application (pipeline.use)`,
          },
        });
      }
      this._done(cls.getStart(), `${face} ${name} → ${plan.kind} ${name}`, 'middleware');
      return;
    }
    this._wrap(cls.getStart(), cls.getEnd(), {
      kind: 'manual',
      reason: plan.reason,
      fields: { problem: plan.problem, fix: plan.fix ?? PIPELINE_FACES[face]?.fix ?? '' },
    });
    this._keepNode(cls);
  }

  /** What a class of another NestJS area is, and where it goes; `undefined` for none. */
  private _foreignKind(cls: ClassDeclaration): Flag | undefined {
    const name = cls.getName() ?? 'default';
    for (const d of cls.getDecorators()) {
      const imported = this._imports.get(d.getName());
      if (imported?.module === NEST.graphql) {
        return {
          kind: 'manual',
          reason: 'graphql',
          fields: {
            problem: `${name} is a GraphQL resolver or type of @nestjs/graphql`,
            fix: 'the decorators of leyyo/graphql-mono; leyyo/cli-mono todo [23] converts them',
          },
        };
      }
      if (imported?.module === 'typeorm' || imported?.module === NEST.mongoose) {
        return {
          kind: 'manual',
          reason: 'data-layer',
          fields: {
            problem: `${name} is an entity of ${imported.module}; the data layer is not converted`,
            fix: 'move it to a leyyo data area (sql-mono, document-mono): "The data layer" of the README of @leyyo/cli-runner',
          },
        };
      }
    }
    return undefined;
  }

  /** Keeps the NestJS names of a node that stays as it is, so their imports stay too. */
  private _keepNode(node: Node): void {
    const ids = Node.isIdentifier(node) ? [node] : node.getDescendantsOfKind(SyntaxKind.Identifier);
    for (const id of ids) {
      if (this._nest(id.getText()) !== undefined) {
        this._kept.add(id.getText());
      }
    }
  }

  /**
   * A module: its controllers and providers are imported for their side effects by the entry
   * point (a `moved` note there), `ConfigModule.forRoot()` goes (`redundant`), what does not
   * convert stays in the module, each entry in its region. The module file is deleted when
   * nothing stays.
   */
  private _module(cls: ClassDeclaration): void {
    this._isModuleFile = true;
    const name = cls.getName() ?? 'default';
    const entry = this._facts.entry;
    const where = entry === undefined ? this._rel : this._relOf(entry);
    const block: ModuleBlock = {
      file: this._rel,
      targets: [],
      notes: [],
      imports: [],
      statements: [],
      isKept: false,
    };
    const members = this._moduleMembers(cls, block);
    const left = new Map<string, string[]>();
    const meta = cls
      .getDecorators()
      .find((d) => this._nest(d.getName())?.name === 'Module')
      ?.getArguments()[0];
    const leave = (key: string, text: string, flag: Flag): void => {
      const list = left.get(key) ?? [];
      list.push(...this._region(flag, [`${text},`]));
      left.set(key, list);
    };
    if (meta !== undefined && Node.isObjectLiteralExpression(meta)) {
      for (const prop of meta.getProperties()) {
        if (!Node.isPropertyAssignment(prop)) {
          continue;
        }
        const key = prop.getName();
        const list = prop.getInitializer();
        if (key === 'exports' || list === undefined) {
          continue;
        }
        const items = Node.isArrayLiteralExpression(list) ? list.getElements() : [list];
        for (const item of items) {
          const text = item.getText();
          if (Node.isIdentifier(item)) {
            const target = this._targetOf(item.getText());
            if (target === 'local') {
              leave(key, text, {
                kind: 'unknown',
                reason: 'unknown-provider',
                fields: { problem: `${text} is declared in the module file itself` },
              });
            } else if (target?.startsWith('/') === true) {
              if (!this._facts.moduleFiles.has(`${target}.ts`)) {
                block.targets.push(target);
              }
            } else {
              const isNest = target !== undefined && isNestModule(target);
              this._keepNode(item);
              leave(key, text, {
                kind: isNest ? 'manual' : 'unknown',
                reason: isNest ? 'nest-module' : 'unknown-module',
                fields: isNest
                  ? {
                      problem: `${text} of ${target} is a module of NestJS`,
                      fix: 'the leyyo area that does the same (a provider of its area, a loader, container.provide)',
                    }
                  : {
                      problem: `${text} of ${target ?? 'an unknown place'} is a module the converter does not know`,
                    },
              });
            }
            continue;
          }
          if (Node.isCallExpression(item)) {
            const callee = item.getExpression().getText();
            const owner = callee.split('.')[0] ?? callee;
            const imported = this._imports.get(owner);
            if (imported?.module === NEST.config && callee.endsWith('.forRoot')) {
              const [options] = item.getArguments();
              const plain =
                options === undefined ||
                (Node.isObjectLiteralExpression(options) &&
                  options
                    .getProperties()
                    .every(
                      (p) =>
                        Node.isPropertyAssignment(p) &&
                        (PLAIN_CONFIG_OPTIONS.has(p.getName()) || this._isLoaded(p)),
                    ));
              if (plain) {
                block.notes.push(
                  this._noteLine(
                    {
                      kind: 'redundant',
                      reason: 'config-module',
                      fields: {
                        was: text,
                        why: 'Leyyo reads .env and the environment; each key is a field of a @Config DTO in src/config/',
                      },
                    },
                    where,
                  ),
                );
                continue;
              }
              this._keepNode(item);
              leave(key, text, {
                kind: 'manual',
                reason: 'dynamic-module',
                fields: {
                  problem: `${shortText(text)} configures @nestjs/config`,
                  fix: 'its options become @Config sections in src/config/ (leyyo generate config <Name>), read with config.get(<Name>)',
                },
              });
              continue;
            }
            const isNest = imported !== undefined && isNestModule(imported.module);
            this._keepNode(item);
            leave(key, text, {
              kind: isNest ? 'manual' : 'unknown',
              reason: isNest ? 'dynamic-module' : 'unknown-module',
              fields: isNest
                ? owner === 'GraphQLModule'
                  ? {
                      problem: `${shortText(text)} serves the GraphQL schema of NestJS`,
                      fix: 'graphqlEngine of @leyyo/graphql on the HTTP server (GraphqlConfig, the GRAPHQL_* keys) and @leyyo/graphql-ws for subscriptions; the schema comes from the resolvers (test/graphql-schema.test.ts compares it with the one NestJS wrote)',
                    }
                  : {
                      problem: `${shortText(text)} is a dynamic module of NestJS`,
                      fix: 'the provider or the config of its leyyo area (a loader, container.provide); its options become @Config sections in src/config/',
                    }
                : { problem: `${shortText(text)} is a dynamic module the converter does not know` },
            });
            continue;
          }
          if (Node.isObjectLiteralExpression(item)) {
            const global = this._appProvider(item, block, where);
            if (global !== undefined) {
              if (global !== true) {
                this._keepNode(item);
                leave(key, text, global);
              }
              continue;
            }
            const provide = item.getProperty('provide');
            const token =
              provide !== undefined && Node.isPropertyAssignment(provide)
                ? (provide.getInitializer()?.getText() ?? '')
                : '';
            const provided = this._provider(item, block);
            if (provided !== undefined) {
              block.statements.push(provided);
              if (entry === undefined) {
                this._done(item.getStart(), `provider of ${token} → container.provide`, 'provider');
              }
              continue;
            }
            const fact = this._facts.tokens.get(token.replace(/^['"]|['"]$/g, ''));
            leave(key, text, {
              kind: 'manual',
              reason: 'custom-provider',
              fields: {
                problem: `a custom provider of ${token} with options the converter does not know`,
                fix:
                  fact === undefined
                    ? `container.provide(KEY, ...) of @leyyo/core at the start of the application, with a typed key: const KEY = token<T>('${this._fqn(token.replace(/^['"]|['"]$/g, ''))}')`
                    : `container.provide(${fact.name}, { useValue | useClass | useFactory, deps, scope }) of @leyyo/core in the entry point; ${fact.name} is in src/tokens.ts`,
              },
            });
            continue;
          }
          leave(key, text, {
            kind: 'unknown',
            reason: 'unknown-provider',
            fields: { problem: `${shortText(text)} in ${key} of @Module` },
          });
        }
      }
    }
    const start = cls.getStart(true);
    const indent = this._edits.indentOf(start);
    const out: string[] = [];
    if (entry === undefined) {
      // No entry point to move them to: the module file imports them itself (`_finish`).
      out.push(...block.notes);
      block.targets.length = 0;
      block.notes.length = 0;
    }
    if (entry === undefined && block.statements.length > 0) {
      // No entry point: the statements stay in the module file, after its imports.
      out.push(...block.statements);
      block.statements.length = 0;
    }
    if (left.size > 0 || members.length > 0) {
      block.isKept = true;
      out.push('@Module({');
      for (const [key, lines] of left) {
        out.push(`  ${key}: [`, ...lines.map((l) => `    ${l}`), '  ],');
      }
      out.push(
        '})',
        members.length === 0
          ? `export class ${name} {}`
          : [`export class ${name} {`, ...members.map((l) => `  ${l}`), '}'].join(`\n${indent}`),
      );
    }
    this._edits.replace(start, cls.getEnd(), out.join(`\n${indent}`));
    if (entry !== undefined) {
      const fields = { from: this._rel, was: `@Module ${name}` };
      if (block.targets.length > 0) {
        block.notes.unshift(
          this._noteLine({ kind: 'moved', reason: 'module-file', fields }, where),
        );
      } else if (!block.isKept) {
        block.notes.unshift(
          this._noteLine(
            {
              kind: 'redundant',
              reason: 'empty-module',
              fields: {
                ...fields,
                why: 'Leyyo has no modules; its classes join the container on import',
              },
            },
            where,
          ),
        );
      }
      this._facts.moduleBlocks.push(block);
      this.isDeleted = !block.isKept;
    } else {
      this._done(
        start,
        `module ${name} removed: its classes are imported for their side effects`,
        'class',
      );
    }
  }

  /**
   * A provider of `APP_GUARD`, `APP_INTERCEPTOR`, `APP_PIPE` or `APP_FILTER` of `@nestjs/core`: a
   * pipeline class for every route, as `app.useGlobal*` registers it (cli-543). A class that became
   * a check or an interceptor is `pipeline.use(registry.get(X))` in the entry point, a
   * `ValidationPipe` is redundant (or the review of its options); `true` then. The rest is the
   * `manual` item of its kind (the flag answered). `undefined` for any other provider.
   */
  private _appProvider(item: Node, block: ModuleBlock, where: string): Flag | true | undefined {
    if (!Node.isObjectLiteralExpression(item)) {
      return undefined;
    }
    const props = new Map<string, Node | undefined>();
    for (const p of item.getProperties()) {
      props.set(
        Node.isPropertyAssignment(p) ? p.getName() : p.getText(),
        Node.isPropertyAssignment(p) ? p.getInitializer() : undefined,
      );
    }
    const token = props.get('provide')?.getText() ?? '';
    const nest = this._nest(token);
    const spec = nest?.module === NEST.core ? APP_TOKENS[nest.name] : undefined;
    if (spec === undefined) {
      return undefined;
    }
    const text = item.getText();
    const useClass = props.get('useClass')?.getText();
    const useValue = props.get('useValue')?.getText();
    const isPlain = [...props.keys()].every(
      (k) => k === 'provide' || k === 'useClass' || k === 'useValue',
    );
    const pipe =
      useClass !== undefined && this._nest(useClass)?.name === 'ValidationPipe'
        ? 'new ValidationPipe()'
        : useValue !== undefined && /^new\s+ValidationPipe\(/.test(useValue)
          ? useValue
          : undefined;
    if (spec.reason === 'pipe' && pipe !== undefined && isPlain) {
      block.statements.push(...this._validationPipe(shortText(text), pipe, where));
      return true;
    }
    if (
      useClass !== undefined &&
      isPlain &&
      useValue === undefined &&
      spec.kind !== undefined &&
      this._facts.pipeline.get(useClass) === spec.kind
    ) {
      block.statements.push(`pipeline.use(registry.get(${useClass}));`);
      const target = this._targetOf(useClass);
      if (target?.startsWith('/') === true) {
        block.imports.push({ target, names: [useClass] });
      }
      this._need(LEYYO.core, 'pipeline', 'registry');
      if (this._facts.entry === undefined) {
        this._done(item.getStart(), `${token} of ${useClass} → pipeline.use`, 'provider');
      }
      return true;
    }
    const name = useClass ?? useValue ?? 'the class';
    return {
      kind: 'manual',
      reason: spec.reason,
      fields: {
        problem: `${shortText(text)} registers ${name} for every route, as app.${spec.global}(...) does`,
        fix:
          spec.kind === undefined || spec.kind === 'pipe'
            ? (PIPELINE_FACES[spec.face]?.fix ?? '')
            : `pipeline.use(registry.get(${name})) of @leyyo/core in the entry point, once ${name} is ${spec.kind === 'check' ? 'a check' : 'an interceptor'}: ${PIPELINE_FACES[spec.face]?.fix ?? ''}${spec.kind === 'check' ? `. ${APP_GUARD_OPEN}` : ''}`,
      },
    };
  }

  /**
   * The members of a module class: `configure(consumer)` with `consumer.apply(A).forRoutes('*')`
   * of enrichers becomes `pipeline.use(registry.get(A))` in the entry point; what does not
   * convert stays, in a region (the lines answered, without indentation).
   */
  private _moduleMembers(cls: ClassDeclaration, block: ModuleBlock): string[] {
    const kept: string[] = [];
    for (const m of cls.getMembers()) {
      const uses =
        Node.isMethodDeclaration(m) && m.getName() === 'configure'
          ? this._consumerUses(m)
          : undefined;
      if (uses !== undefined) {
        for (const n of uses) {
          block.statements.push(`pipeline.use(registry.get(${n}));`);
          const target = this._targetOf(n);
          if (target?.startsWith('/') === true) {
            block.imports.push({ target, names: [n] });
          }
        }
        this._need(LEYYO.core, 'pipeline', 'registry');
        if (this._facts.entry === undefined) {
          this._done(m.getStart(), `configure: ${uses.join(', ')} → pipeline.use`, 'statement');
        }
        continue;
      }
      this._keepNode(m);
      const lines = m.getText().split('\n');
      const isConfigure = Node.isMethodDeclaration(m) && m.getName() === 'configure';
      kept.push(
        ...this._region(
          isConfigure
            ? {
                kind: 'manual',
                reason: 'middleware',
                fields: {
                  problem: `${shortText(m.getText())}: middleware of some routes, or of a kind the converter does not know`,
                  fix: 'put the enricher or check on the controller or the method (@Name()), or add it for every handler with pipeline.use(registry.get(Name))',
                },
              }
            : {
                kind: 'unknown',
                reason: 'unknown-provider',
                fields: { problem: `${shortText(m.getText())}: a member of the module class` },
              },
          lines.map((l, index) => (index === 0 ? l : l.replace(/^ {2}/, ''))),
        ),
      );
    }
    return kept;
  }

  /** The enrichers of `consumer.apply(A, B).forRoutes('*')` statements; `undefined` for others. */
  private _consumerUses(m: MethodDeclaration): string[] | undefined {
    const consumer = m.getParameters()[0]?.getName();
    const statements = m.getBody()?.getChildSyntaxList()?.getChildren() ?? [];
    if (consumer === undefined || statements.length === 0) {
      return undefined;
    }
    const names: string[] = [];
    const all =
      /^forRoutes\((?:'\*'|"\*"|'\/\*'|\{\s*path:\s*['"]\/?\*['"]\s*,\s*method:\s*RequestMethod\.ALL\s*\})\)$/;
    for (const s of statements) {
      const match = new RegExp(
        `^${consumer}\\s*\\.apply\\(([^)]*)\\)\\s*\\.(forRoutes\\([^;]*\\));?$`,
      ).exec(s.getText().replace(/\s*\n\s*/g, ''));
      if (match === null || !all.test(match[2] ?? '')) {
        return undefined;
      }
      for (const n of (match[1] ?? '').split(',').map((a) => a.trim())) {
        if (this._facts.pipeline.get(n) !== 'enricher') {
          return undefined;
        }
        names.push(n);
      }
    }
    return names;
  }

  /**
   * `container.provide(KEY, { ... })` of a custom provider of a module, with the imports it needs
   * added to the block; `undefined` when the provider has options the converter does not know.
   */
  private _provider(item: Node, block: ModuleBlock): string | undefined {
    if (!Node.isObjectLiteralExpression(item)) {
      return undefined;
    }
    const props = new Map<string, string>();
    for (const p of item.getProperties()) {
      if (!Node.isPropertyAssignment(p)) {
        return undefined;
      }
      props.set(p.getName(), p.getInitializer()?.getText() ?? '');
    }
    const provide = item.getProperty('provide');
    const keyNode =
      provide !== undefined && Node.isPropertyAssignment(provide)
        ? provide.getInitializer()
        : undefined;
    let key: string | undefined;
    const root = this._root();
    const imports: { target: string; names: string[] }[] = [];
    if (keyNode !== undefined && Node.isStringLiteral(keyNode)) {
      key = this._facts.tokens.get(keyNode.getLiteralText())?.name;
      if (key !== undefined) {
        imports.push({ target: path.join(root, TOKENS_FILE).replace(/\.ts$/, ''), names: [key] });
      }
    } else if (keyNode !== undefined && Node.isIdentifier(keyNode)) {
      key = keyNode.getText();
    }
    if (key === undefined) {
      return undefined;
    }
    const known = new Set([
      'provide',
      'useValue',
      'useClass',
      'useFactory',
      'useExisting',
      'inject',
      'scope',
    ]);
    if ([...props.keys()].some((k) => !known.has(k))) {
      return undefined;
    }
    const scope = props.get('scope')?.split('.').at(-1);
    const mapped = scope === undefined ? undefined : SCOPES[scope];
    if (scope !== undefined && !(scope in SCOPES)) {
      return undefined;
    }
    const parts: string[] = [];
    const useValue = props.get('useValue');
    const useClass = props.get('useClass');
    const useFactory = props.get('useFactory');
    const useExisting = props.get('useExisting');
    if (useValue !== undefined) {
      parts.push(`useValue: ${useValue}`);
    } else if (useClass !== undefined) {
      parts.push(`useClass: ${useClass}`);
    } else if (useFactory !== undefined) {
      parts.push(`useFactory: ${useFactory}`);
      const inject = props.get('inject');
      if (inject !== undefined) {
        parts.push(`deps: ${inject}`);
      }
    } else if (useExisting !== undefined) {
      parts.push('useFactory: (value: unknown) => value', `deps: [${useExisting}]`);
    } else {
      return undefined;
    }
    if (mapped !== undefined) {
      parts.push(`scope: '${mapped}'`);
    }
    // The names of the module file the provider uses move with it to the entry point.
    for (const id of item.getDescendantsOfKind(SyntaxKind.Identifier)) {
      const name = id.getText();
      const parent = id.getParent();
      if (
        (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) ||
        (Node.isPropertyAssignment(parent) && parent.getNameNode() === id)
      ) {
        continue;
      }
      if (this._nest(name) !== undefined) {
        return undefined;
      }
      const target = this._targetOf(name);
      if (target === 'local') {
        return undefined;
      }
      if (
        target !== undefined &&
        !imports.some((i) => i.target === target && i.names.includes(name))
      ) {
        imports.push({ target, names: [name] });
      }
    }
    block.imports.push(...imports);
    this._need(LEYYO.core, 'container');
    if (keyNode !== undefined && Node.isStringLiteral(keyNode)) {
      this._needLocal(TOKENS_FILE, key);
    }
    return `container.provide(${key}, { ${parts.join(', ')} });`;
  }

  /** Whether `load: [a, b]` of `ConfigModule.forRoot` names only `registerAs` that became sections. */
  private _isLoaded(p: Node): boolean {
    if (!Node.isPropertyAssignment(p) || p.getName() !== 'load') {
      return false;
    }
    const list = p.getInitializer();
    return (
      list !== undefined &&
      Node.isArrayLiteralExpression(list) &&
      list.getElements().every((e) => this._facts.config.registered.has(e.getText()))
    );
  }

  /** The absolute file a name of the module file comes from, a package name, or `local`. */
  private _targetOf(name: string): string | undefined {
    const decl = this._sf
      .getImportDeclarations()
      .find((d) =>
        d.getNamedImports().some((n) => (n.getAliasNode()?.getText() ?? n.getName()) === name),
      );
    if (decl === undefined) {
      return this._sf.getClass(name) === undefined ? undefined : 'local';
    }
    const spec = decl.getModuleSpecifierValue();
    if (!spec.startsWith('.')) {
      return spec;
    }
    return path.resolve(path.dirname(this._sf.getFilePath()), spec).replace(/\.[cm]?[jt]s$/, '');
  }

  private _errorClass(cls: ClassDeclaration, base: string): void {
    const name = cls.getName() ?? 'default';
    const superCall = base === 'HttpException' ? httpSuperCall(cls) : undefined;
    const mapped = EXCEPTIONS[base] ?? superCall?.error;
    if (superCall !== undefined && mapped !== undefined) {
      // `super(message, HttpStatus.CONFLICT)`: the class of the status takes the message.
      this._edits.replace(
        superCall.call.getStart(),
        superCall.call.getEnd(),
        `super(${superCall.message})`,
      );
      this._kept.delete('HttpStatus');
    }
    if (mapped === undefined) {
      this._wrap(cls.getStart(), cls.getEnd(), {
        kind: 'manual',
        reason: 'http-exception',
        fields: {
          problem: `${name} extends HttpException with a status or a body the converter cannot read`,
          fix: 'extend the error class of its status (NotFoundError, ConflictError, ...) of @leyyo/core with @ErrorDef',
        },
      });
      this._keepNode(cls);
      return;
    }
    const header = this._header(cls);
    header.extendsText = mapped;
    this._need(LEYYO.core, mapped, 'ErrorDef');
    header.decorators.unshift(`@ErrorDef(${this._fqnArg(name, true)})`);
    this._writeHeader(cls, header);
    this._done(cls.getStart(), `error ${name}: extends ${mapped} with @ErrorDef`, 'error');
  }

  private _injectable(cls: ClassDeclaration): void {
    const header = this._header(cls);
    this._classDecorators(cls, header);
    this._dropLifecycleFaces(header);
    this._writeHeader(cls, header);
    this._done(cls.getStart(), `injectable ${cls.getName() ?? 'default'}`, 'class');
    this._members(cls, false);
  }

  private _controller(cls: ClassDeclaration): void {
    const name = cls.getName() ?? 'default';
    const header = this._header(cls);
    // A controller of only message patterns is a listener of a broker host.
    const named = (m: MethodDeclaration): (string | undefined)[] =>
      m.getDecorators().map((d) => this._nest(d.getName())?.name);
    this._isListener =
      cls
        .getMethods()
        .some((m) => named(m).some((n) => n === 'EventPattern' || n === 'MessagePattern')) &&
      !cls
        .getMethods()
        .some((m) =>
          named(m).some(
            (n) =>
              n !== undefined &&
              (ROUTE_METHODS.has(n) || ['All', 'Options', 'Head', 'Search'].includes(n)),
          ),
        );
    if (!cls.getDecorators().some((d) => d.getName() === 'Fqn')) {
      header.decorators.unshift(`@Fqn(${this._fqnArg(name, true)})`);
      this._need(LEYYO.core, 'Fqn');
    }
    this._classDecorators(cls, header);
    this._dropLifecycleFaces(header);
    const open = this._isListener ? [] : this._unguardedRoutes(cls);
    if (open.length > 0) {
      header.decorators.unshift(
        this._noteLine({
          kind: 'review',
          reason: 'unsecured-routes',
          fields: {
            problem: `no guard ran before ${open.join(', ')} in NestJS; Leyyo closes a route without security outside development (leyyo.server.route.unsecured)`,
            fix: `@Public() of @leyyo/security on ${name} or on a route when it is open on purpose, else a security decorator (@Authenticate, a permission rule, an app-wide one); the converter never opens a route itself`,
          },
        }),
      );
    }
    this._writeHeader(cls, header);
    this._members(cls, true);
  }

  /**
   * The routes of a controller no NestJS guard ran before: no global guard, no `@UseGuards` on
   * the class or the method. A guarded route keeps its guard as a check tagged `security`, which
   * Leyyo counts as secured.
   */
  private _unguardedRoutes(cls: ClassDeclaration): string[] {
    const isGuard = (d: { getName(): string }): boolean =>
      this._nest(d.getName())?.name === 'UseGuards';
    if (this._facts.hasGlobalGuard || cls.getDecorators().some(isGuard)) {
      return [];
    }
    return cls
      .getMethods()
      .filter((m) => {
        const names = m.getDecorators().map((d) => this._nest(d.getName())?.name);
        return (
          names.some(
            (n) =>
              n !== undefined &&
              (ROUTE_METHODS.has(n) || ['All', 'Options', 'Head', 'Search'].includes(n)),
          ) && !m.getDecorators().some(isGuard)
        );
      })
      .map((m) => m.getName());
  }

  private _dto(cls: ClassDeclaration): void {
    const name = cls.getName() ?? 'default';
    const header = this._header(cls);
    if (!cls.getDecorators().some((d) => d.getName() === 'Fqn')) {
      header.decorators.unshift(`@Fqn(${this._fqnArg(name, true)})`);
      this._need(LEYYO.core, 'Fqn');
    }
    this._classDecorators(cls, header);
    const base = cls.getExtends()?.getExpression();
    if (base !== undefined && Node.isCallExpression(base)) {
      const callee = this._nest(base.getExpression().getText());
      if (callee !== undefined && MAPPED_TYPES.has(callee.name)) {
        this._rebind(LEYYO.core, callee.name);
      }
    }
    this._writeHeader(cls, header);
    this._done(cls.getStart(), `DTO ${name}`, 'class');
    for (const prop of cls.getProperties()) {
      this._field(prop);
    }
  }

  // ----- class headers -----

  private _header(cls: ClassDeclaration): ClassHeader {
    return {
      decorators: [],
      faces: cls.getImplements().map((i) => i.getText()),
      extendsText: cls.getExtends()?.getText(),
    };
  }

  /** Converts the decorators of a controller or an injectable class, in their order. */
  private _classDecorators(cls: ClassDeclaration, header: ClassHeader): void {
    for (const d of cls.getDecorators()) {
      const nest = this._nest(d.getName());
      if (nest === undefined) {
        header.decorators.push(d.getText());
        continue;
      }
      const args = d.getArguments();
      switch (nest.name) {
        case 'Controller':
          if (this._isListener) {
            this._need(LEYYO.broker, 'Listener');
            this._done(d.getStart(), `${shortText(d.getText())} → @Listener()`, 'decorator');
            header.decorators.push('@Listener()');
          } else {
            header.decorators.push(...this._controllerDecorator(d));
          }
          break;
        case 'Injectable':
          header.decorators.push(...this._injectableDecorator(d));
          break;
        case 'Resolver':
          header.decorators.push(this._resolverDecorator(d));
          break;
        case 'ApiTags':
          for (const a of args) {
            header.decorators.push(`@Tag(${a.getText()})`);
          }
          this._need(LEYYO.doc, 'Tag');
          this._done(d.getStart(), `${d.getText()} → @Tag`, 'decorator');
          break;
        default: {
          const used = this._useDecorator(d);
          if (used !== undefined) {
            header.decorators.push(...used);
            break;
          }
          this._keepNode(d);
          header.decorators.push(...this._region(this._decoratorFlag(d), [d.getText()]));
        }
      }
    }
  }

  /**
   * `@UseGuards(A)` / `@UseInterceptors(A)` of classes that became Leyyo middleware: `@A()`, one
   * per class; `undefined` when one of them did not convert.
   */
  private _useDecorator(d: Decorator): string[] | undefined {
    const nest = this._nest(d.getName())?.name;
    const want = nest === 'UseGuards' ? 'check' : nest === 'UseInterceptors' ? 'interceptor' : '';
    if (want === '') {
      return undefined;
    }
    const names = d.getArguments().map((a) => middlewareName(a));
    if (
      names.length === 0 ||
      !names.every((n) => n !== undefined && this._facts.pipeline.get(n) === want)
    ) {
      return undefined;
    }
    this._done(
      d.getStart(),
      `${shortText(d.getText())} → ${names.map((n) => `@${n ?? ''}()`).join(' ')}`,
      'decorator',
    );
    return names.map((n) => `@${n ?? ''}()`);
  }

  private _controllerDecorator(d: Decorator): string[] {
    this._need(LEYYO.server, 'Controller');
    const [arg] = d.getArguments();
    if (arg === undefined) {
      return ['@Controller()'];
    }
    if (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) {
      const route = routePath(arg.getLiteralText());
      const text = route === '' ? '@Controller()' : `@Controller({ path: '${route}' })`;
      this._done(d.getStart(), `controller ${d.getText()} → ${text}`, 'decorator');
      return [text];
    }
    if (Node.isObjectLiteralExpression(arg)) {
      const others = arg
        .getProperties()
        .filter((p) => !(Node.isPropertyAssignment(p) && p.getName() === 'path'));
      if (others.length > 0) {
        const isHost = others.some((p) => Node.isPropertyAssignment(p) && p.getName() === 'host');
        return this._region(
          isHost
            ? {
                kind: 'unsupported',
                reason: 'host-routing',
                fields: {
                  problem: `${shortText(d.getText())}: routes by host`,
                  workaround:
                    'one application per host behind the gateway, or a check that refuses other hosts',
                },
              }
            : {
                kind: 'manual',
                reason: 'controller-options',
                fields: {
                  problem: `${shortText(d.getText())}: only path converts`,
                  fix: "@Controller({ path: '/...' }) of @leyyo/server; the version goes to @Version of the routes",
                },
              },
          [d.getText()],
        );
      }
      const pathProp = arg.getProperty('path');
      if (pathProp !== undefined && Node.isPropertyAssignment(pathProp)) {
        const value = pathProp.getInitializer();
        if (value !== undefined && Node.isStringLiteral(value)) {
          this._done(d.getStart(), `controller ${shortText(d.getText())}`, 'decorator');
          return [`@Controller({ path: '${routePath(value.getLiteralText())}' })`];
        }
      }
    }
    return this._region(
      {
        kind: 'review',
        reason: 'route-path',
        fields: {
          why: "the path is no literal; Leyyo takes { path: '/...' } with a leading slash",
          was: d.getText(),
        },
      },
      [`@Controller({ path: ${arg.getText()} })`],
    );
  }

  private _injectableDecorator(d: Decorator): string[] {
    this._need(LEYYO.core, 'Injectable');
    const [arg] = d.getArguments();
    if (arg === undefined) {
      return ['@Injectable()'];
    }
    const scope = Node.isObjectLiteralExpression(arg) ? arg.getProperty('scope') : undefined;
    if (
      scope !== undefined &&
      Node.isPropertyAssignment(scope) &&
      Node.isObjectLiteralExpression(arg) &&
      arg.getProperties().length === 1
    ) {
      const value = scope.getInitializer()?.getText().split('.').at(-1) ?? '';
      if (value in SCOPES) {
        const mapped = SCOPES[value];
        this._done(d.getStart(), `scope ${value} → ${mapped ?? 'singleton'}`, 'decorator');
        return [mapped === undefined ? '@Injectable()' : `@Injectable({ scope: '${mapped}' })`];
      }
    }
    return this._region(
      {
        kind: 'manual',
        reason: 'injectable-options',
        fields: {
          problem: `${shortText(d.getText())}: options of @Injectable the converter does not know`,
          fix: "@Injectable({ scope: 'call' | 'transient' }) of @leyyo/core; the rest by hand",
        },
      },
      [d.getText()],
    );
  }

  private _dropLifecycleFaces(header: ClassHeader): void {
    header.faces = header.faces.filter((f) => {
      const nest = this._nest(f);
      return nest === undefined || !LIFECYCLE_FACES.has(nest.name);
    });
  }

  /** Writes the header of a class (decorators, `extends`, `implements`) up to its `{`. */
  private _writeHeader(cls: ClassDeclaration, header: ClassHeader): void {
    const indent = this._edits.indentOf(cls.getStart());
    const modifiers = cls
      .getModifiers()
      .filter((m) => !Node.isDecorator(m))
      .map((m) => m.getText());
    const typeParams = cls.getTypeParameters().map((t) => t.getText());
    const name = cls.getName();
    const parts = [
      ...modifiers,
      'class',
      `${name ?? ''}${typeParams.length > 0 ? `<${typeParams.join(', ')}>` : ''}`,
      ...(header.extendsText === undefined ? [] : ['extends', header.extendsText]),
      ...(header.faces.length === 0 ? [] : ['implements', header.faces.join(', ')]),
    ].filter((p) => p !== '');
    const brace = cls.getFirstChildByKindOrThrow(SyntaxKind.OpenBraceToken).getStart();
    const text = [...header.decorators, `${parts.join(' ')} {`].join(`\n${indent}`);
    this._edits.replace(cls.getStart(), brace + 1, text);
  }

  // ----- members of controllers and injectables -----

  private _members(cls: ClassDeclaration, isController: boolean): void {
    const ctor = cls.getConstructors()[0];
    if (ctor !== undefined && !this._inRegion(ctor.getStart())) {
      this._constructor(cls, ctor);
    }
    const loggers = new Set<string>();
    for (const prop of cls.getProperties()) {
      const init = prop.getInitializer();
      if (
        !this._inRegion(prop.getStart()) &&
        init !== undefined &&
        Node.isNewExpression(init) &&
        this._nest(init.getExpression().getText())?.name === 'Logger'
      ) {
        // One logger per class, named by its FQN; the context NestJS took is the name.
        this._edits.replace(
          init.getStart(),
          init.getEnd(),
          `logger.named('${this._fqn(cls.getName() ?? '')}')`,
        );
        this._need(LEYYO.core, 'logger');
        this._done(prop.getStart(), `${shortText(init.getText())} → logger.named`, 'logger');
        loggers.add(prop.getName());
      }
    }
    this._logCalls(cls, loggers);
    for (const method of cls.getMethods()) {
      if (!this._inRegion(method.getStart())) {
        this._method(cls, method, isController);
      }
    }
  }

  /**
   * The calls of the NestJS loggers of a class (`this.logger.log(...)`, `Logger.warn(...)`): the
   * method names of Leyyo (`log` → `info`, `verbose` → `debug`); a call whose message is no fixed
   * text, or that passes a context or a stack, is wrapped in a `review` region.
   */
  private _logCalls(cls: ClassDeclaration, loggers: ReadonlySet<string>): void {
    for (const call of cls.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      if (!Node.isPropertyAccessExpression(callee) || this._inRegion(call.getStart())) {
        continue;
      }
      const owner = callee.getExpression().getText();
      const isStatic = this._nest(owner)?.name === 'Logger';
      const prop = /^this\.(\w+)$/.exec(owner)?.[1];
      if (!isStatic && (prop === undefined || !loggers.has(prop))) {
        continue;
      }
      const statement = call.getFirstAncestor((a) => Node.isStatement(a)) ?? call;
      const method = LOG_METHODS[callee.getName()];
      if (method === undefined) {
        this._wrap(statement.getStart(), statement.getEnd(), {
          kind: 'manual',
          reason: 'nest-logger',
          fields: {
            problem: `${shortText(call.getText())}: a method of the Logger of NestJS`,
            fix: 'logger.named(fqn) of @leyyo/core: trace, debug, info, warn, error, fatal; levels by LOG_LEVEL',
          },
        });
        this._kept.add(owner);
        continue;
      }
      const text = isStatic ? `logger.${method}` : `${owner}.${method}`;
      if (!this._edits.replace(callee.getStart(), callee.getEnd(), text)) {
        continue;
      }
      if (isStatic) {
        this._need(LEYYO.core, 'logger');
      }
      this._done(call.getStart(), `${callee.getText()} → ${text}`, 'logger');
      const [message, ...more] = call.getArguments();
      const isFixed =
        message !== undefined &&
        (Node.isStringLiteral(message) || Node.isNoSubstitutionTemplateLiteral(message));
      if (!isFixed || more.length > 0) {
        this._wrap(statement.getStart(), statement.getEnd(), {
          kind: 'review',
          reason: 'log-message',
          fields: {
            why: "a Leyyo log message is a fixed sentence, the variable parts go in the fields (log.info('rental booked', { id })) and an error is the second argument of error (log.error('save failed', e, { id })); NestJS took a context or a stack there",
            was: shortText(call.getText()),
          },
        });
      }
    }
  }

  private _constructor(cls: ClassDeclaration, ctor: ConstructorDeclaration): void {
    const params = ctor.getParameters();
    if (params.length === 0) {
      return;
    }
    const body = ctor.getBody();
    if (body === undefined || !Node.isBlock(body)) {
      return;
    }
    const indent = this._edits.indentOf(ctor.getStart());
    const fields: string[] = [];
    const flags: Flag[] = [];
    this._pending = [];
    const renames = new Map<string, ParameterDeclaration>();
    for (const p of params) {
      const field = this._injected(p);
      if (typeof field === 'string') {
        fields.push(field);
      } else if (Array.isArray(field)) {
        fields.push(...field);
      } else {
        flags.push(field);
      }
      if (!p.isParameterProperty()) {
        renames.set(p.getName(), p);
      }
    }
    const superCall = body.getStatements().find((s) => s.getText().startsWith('super('));
    if (
      flags.length === 0 &&
      superCall !== undefined &&
      [...renames.keys()].some((n) => superCall.getText().includes(n))
    ) {
      flags.push({
        kind: 'manual',
        reason: 'super-injection',
        fields: {
          problem: 'super(...) takes an injected value',
          fix: 'the base class reads it as an @Inject accessor instead',
        },
      });
    }
    if (flags.length > 0) {
      // The constructor stays as it is, in a region per place.
      for (const p of params) {
        this._keepNode(p);
      }
      for (const flag of flags) {
        this._wrap(ctor.getStart(), ctor.getEnd(), flag);
      }
      return;
    }
    for (const e of this._pending) {
      this._edits.replace(e.start, e.end, e.text);
    }
    this._pending = [];
    const statements = body.getStatements();
    let bodyText = '';
    if (statements.length > 0) {
      const inner = this._withThis(body.getStart() + 1, body.getEnd() - 1, renames);
      bodyText = `\n\n${indent}constructor() {${inner}}`;
    }
    // Each accessor is its decorator and, on the next line, the member (cli-672).
    const fieldText = fields.join('\n').replaceAll('\n', `\n${indent}`);
    this._edits.replace(ctor.getStart(), ctor.getEnd(), `${fieldText}${bodyText}`);
    this._done(
      ctor.getStart(),
      `constructor injection of ${cls.getName() ?? 'default'} → ${String(fields.length)} @Inject accessor(s)`,
      'injection',
    );
  }

  /** The text of `[start, end)` with every use of a renamed parameter read from `this`. */
  private _withThis(
    start: number,
    end: number,
    renames: ReadonlyMap<string, ParameterDeclaration>,
  ): string {
    const edits: { start: number; end: number; text: string }[] = [];
    if (renames.size > 0) {
      for (const id of this._sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
        const at = id.getStart();
        const name = id.getText();
        if (at < start || id.getEnd() > end || !renames.has(name)) {
          continue;
        }
        const parent = id.getParent();
        if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) {
          continue;
        }
        if (Node.isShorthandPropertyAssignment(parent)) {
          edits.push({ start: at, end: id.getEnd(), text: `${name}: this.${name}` });
        } else {
          edits.push({ start: at, end: id.getEnd(), text: `this.${name}` });
        }
      }
    }
    let text = this._edits.text.slice(start, end);
    for (const e of edits.sort((a, b) => b.start - a.start)) {
      text = text.slice(0, e.start - start) + e.text + text.slice(e.end - start);
    }
    return text;
  }

  /**
   * The `@InjectConfig` accessors that replace a `ConfigService` of a class: one per section its
   * `this.<config>.get('KEY')` calls read, each call now a field (`this.databaseConfig.url`);
   * `undefined` when the service is used otherwise or reads a key the converter does not know.
   */
  private _configAccessors(p: ParameterDeclaration): string[] | undefined {
    const cls = p.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
    if (cls === undefined || !p.isParameterProperty()) {
      return undefined;
    }
    const name = p.getName();
    const reads: { node: Node; cls: string; field: string }[] = [];
    for (const access of cls.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
      if (
        access.getExpression().getKind() !== SyntaxKind.ThisKeyword ||
        access.getName() !== name
      ) {
        continue;
      }
      const call = access.getParent()?.getParent();
      const read = call === undefined ? undefined : configReadOf(call);
      const at = read === undefined ? undefined : this._facts.config.keys.get(read.key);
      if (call === undefined || at === undefined || this._inRegion(call.getStart())) {
        return undefined;
      }
      reads.push({ node: call, cls: at.cls, field: at.field });
    }
    if (reads.length === 0) {
      // Never read: nothing takes its place.
      return [];
    }
    const scope = p.getScope() ?? 'private';
    const accessors = new Map<string, string>();
    for (const r of reads) {
      const accessor = `${r.cls.charAt(0).toLowerCase()}${r.cls.slice(1)}`;
      accessors.set(r.cls, accessor);
      this._pending.push({
        start: r.node.getStart(),
        end: r.node.getEnd(),
        text: `this.${accessor}.${r.field}`,
      });
    }
    this._need(LEYYO.core, 'InjectConfig');
    return [...accessors].map(([c, a]) => {
      const file = this._facts.config.classes.get(c)?.file;
      if (file !== undefined) {
        this._needLocal(file, c);
      }
      return `@InjectConfig(${c})\n${scope} accessor ${a}!: ${c};`;
    });
  }

  /** The `@Inject` accessor of a constructor parameter, or why it stays. */
  private _injected(p: ParameterDeclaration): string | string[] | Flag {
    const name = p.getName();
    const type = p.getTypeNode()?.getText();
    let key = type !== undefined && IDENTIFIER.test(type) ? type : undefined;
    for (const d of p.getDecorators()) {
      const nest = this._imports.get(d.getName());
      if (nest === undefined) {
        continue;
      }
      const [arg] = d.getArguments();
      if (nest.name === 'Inject' && arg !== undefined) {
        const fact = Node.isStringLiteral(arg)
          ? this._facts.tokens.get(arg.getLiteralText())
          : this._facts.idTokens.get(arg.getText());
        if (fact !== undefined) {
          if (Node.isStringLiteral(arg)) {
            this._needLocal(TOKENS_FILE, fact.name);
          }
          key = fact.name;
          continue;
        }
        if (
          Node.isStringLiteral(arg) ||
          (Node.isIdentifier(arg) && !/^[A-Z][a-z]/.test(arg.getText()))
        ) {
          return {
            kind: 'manual',
            reason: 'string-token',
            fields: {
              problem: `@Inject(${arg.getText()}) ${name}: a string or symbol key`,
              fix: `a typed key: const KEY = token<${type ?? 'T'}>('${this._fqn(name)}'), provided with container.provide(KEY, ...), injected with @Inject(KEY) accessor`,
            },
          };
        }
        const registered =
          Node.isPropertyAccessExpression(arg) && arg.getName() === 'KEY'
            ? this._facts.config.registered.get(arg.getExpression().getText())
            : undefined;
        if (registered !== undefined) {
          const file = this._facts.config.classes.get(registered)?.file;
          if (file !== undefined) {
            this._needLocal(file, registered);
          }
          this._need(LEYYO.core, 'InjectConfig');
          return `@InjectConfig(${registered})\n${p.getScope() ?? 'private'} accessor ${name}!: ${registered};`;
        }
        if (Node.isCallExpression(arg) && arg.getExpression().getText() === 'forwardRef') {
          const fn = arg.getArguments()[0]?.getText() ?? '';
          key = `lazyRef(${fn})`;
          this._need(LEYYO.core, 'lazyRef');
        } else {
          key = arg.getText();
        }
      } else if (nest.name === 'Optional') {
        return {
          kind: 'manual',
          reason: 'optional-dependency',
          fields: {
            problem: `@Optional() ${name}: an optional dependency`,
            fix: 'read it with container.find(...) of @leyyo/core where it is used',
          },
        };
      } else if (nest.module === NEST.typeorm || nest.module === NEST.mongoose) {
        return {
          kind: 'manual',
          reason: 'data-layer',
          fields: {
            problem: `${shortText(d.getText())} ${name}: the data layer is not converted`,
            fix: 'a repository of a leyyo data area (sql-mono, document-mono): "The data layer" of the README of @leyyo/cli-runner',
          },
        };
      }
    }
    if (type !== undefined && this._imports.get(type)?.module === NEST.config) {
      const accessors = this._configAccessors(p);
      if (accessors !== undefined) {
        return accessors;
      }
      return {
        kind: 'manual',
        reason: 'config-service',
        fields: {
          problem: `${name}: ${type} of @nestjs/config`,
          fix: 'a @Config DTO in src/config/ (leyyo generate config <Name>), read with config.get(<Name>)',
        },
      };
    }
    if (key === undefined) {
      return {
        kind: 'manual',
        reason: 'untyped-injection',
        fields: {
          problem: `${name}: no class to inject by`,
          fix: 'give @Inject a class or a typed key token<T>(fqn)',
        },
      };
    }
    const scope = p.getScope() ?? 'private';
    this._need(LEYYO.core, 'Inject');
    return `@Inject(${key})\n${scope} accessor ${name}!: ${type ?? 'unknown'};`;
  }

  private _method(cls: ClassDeclaration, method: MethodDeclaration, isController: boolean): void {
    const body = method.getBody();
    const name = method.getName();
    const decorators = method.getDecorators();
    const route = decorators.find((d) => {
      const nest = this._nest(d.getName());
      return (
        nest !== undefined &&
        (ROUTE_METHODS.has(nest.name) || ['All', 'Options', 'Head', 'Search'].includes(nest.name))
      );
    });
    const hook = LIFECYCLE[name];
    const pattern = decorators.find((d) =>
      ['EventPattern', 'MessagePattern'].includes(this._nest(d.getName())?.name ?? ''),
    );
    const operation = decorators.find((d) => {
      const n = this._nest(d.getName());
      return n?.module === NEST.graphql && n.name in GRAPHQL_OPERATIONS;
    });
    if (operation !== undefined && body !== undefined) {
      this._graphqlMethod(cls, method, operation);
      return;
    }
    const reference = decorators.find((d) => {
      const n = this._nest(d.getName());
      return n?.module === NEST.graphql && n.name === 'ResolveReference';
    });
    if (reference !== undefined && body !== undefined) {
      this._referenceMethod(cls, method, reference);
      return;
    }
    if (pattern !== undefined && body !== undefined && isController && this._isListener) {
      this._patternMethod(method, pattern);
      return;
    }
    if (body === undefined || (route === undefined && hook === undefined)) {
      for (const d of decorators) {
        if (this._nest(d.getName()) !== undefined) {
          this._keepNode(d);
          this._wrap(d.getStart(), d.getEnd(), this._decoratorFlag(d));
        }
      }
      return;
    }
    const out: string[] = [];
    const wraps: Flag[] = [];
    if (hook !== undefined) {
      out.push(`@${hook.hook}()`);
      this._need(LEYYO.core, hook.hook);
      this._done(method.getStart(), `${name} → @${hook.hook}()`, 'hook');
    }
    for (const d of decorators) {
      out.push(...this._methodDecorator(d));
    }
    let params = method.getParameters().map((p) => p.getText());
    let prologue: string[] = [];
    if (route !== undefined && isController) {
      const input = this._input(cls, method);
      if ('keep' in input) {
        wraps.push(input.keep);
      } else {
        params = input.params;
        prologue = input.prologue;
        out.push(...input.notes, ...input.decorators);
        wraps.push(...input.raws);
      }
      const output = this._output(method);
      if (output !== undefined) {
        out.push(`@Output(${output})`);
        this._need(LEYYO.core, 'Output');
      }
      const returns = method.getReturnTypeNode()?.getText();
      const hasStatus = decorators.some((d) => this._nest(d.getName())?.name === 'HttpCode');
      if ((returns === 'void' || returns === 'Promise<void>') && !hasStatus) {
        const status = this._nest(route.getName())?.name === 'Post' ? '201' : '200';
        this._note(method.getStart(), {
          kind: 'contract',
          reason: 'empty-status',
          fields: {
            clients: `${name} answers nothing: Leyyo answers 204 No Content, NestJS answered ${status}; add @Status(${status}) to keep it`,
          },
        });
      }
    }
    this._writeMethodHead(method, out, params, prologue);
    for (const flag of wraps) {
      this._wrap(method.getStart(), method.getEnd(), flag);
    }
  }

  /**
   * A method of `@EventPattern('topic')` (or of a `@MessagePattern` that answers nothing): an
   * `@OnEvent` handler of a broker listener, its `@Payload()` the `@Input`; a pattern that answers
   * a value (request-reply) or reads the context stays in a `manual` region.
   */
  private _patternMethod(method: MethodDeclaration, pattern: Decorator): void {
    const name = method.getName();
    const isMessage = this._nest(pattern.getName())?.name === 'MessagePattern';
    const returns = method.getReturnTypeNode()?.getText();
    const [topicArg] = pattern.getArguments();
    const keep = (problem: string, fix: string): void => {
      this._keepNode(method);
      this._wrap(method.getStart(), method.getEnd(), {
        kind: 'manual',
        reason: 'microservice',
        fields: { problem: `${name}: ${problem}`, fix },
      });
    };
    if (isMessage && returns !== 'void' && returns !== 'Promise<void>') {
      keep(
        `${shortText(pattern.getText())} answers its caller (request-reply), which a broker listener does not`,
        'an HTTP route, or a gRPC method (leyyo generate grpc-api <Name>); a listener for the events that need no answer',
      );
      return;
    }
    if (topicArg === undefined || !Node.isStringLiteral(topicArg)) {
      keep(
        `${shortText(pattern.getText())}: the pattern is no topic name`,
        "@OnEvent('<domain>.<event-name>') of @leyyo/broker",
      );
      return;
    }
    let input: string | undefined;
    const params: string[] = [];
    for (const p of method.getParameters()) {
      const [d, ...more] = p.getDecorators();
      const nest = d === undefined ? undefined : this._nest(d.getName())?.name;
      if (
        nest !== 'Payload' ||
        more.length > 0 ||
        (d?.getArguments().length ?? 0) > 0 ||
        input !== undefined
      ) {
        keep(
          `the parameter ${shortText(p.getText())} reads what a listener does not give`,
          'the message is the input DTO (@Input); its key and headers come from the handler context',
        );
        return;
      }
      input = p.getTypeNode()?.getText();
      params.push(`${p.getName()}: ${input ?? 'unknown'}`);
    }
    const topic = topicArg.getLiteralText();
    const out: string[] = [];
    for (const d of method.getDecorators()) {
      if (d !== pattern) {
        out.push(...this._methodDecorator(d));
      }
    }
    out.push(`@OnEvent('${topic}')`);
    this._need(LEYYO.broker, 'OnEvent');
    if (input !== undefined && /^\w+$/.test(input)) {
      out.push(`@Input(${input})`);
      this._need(LEYYO.core, 'Input');
    }
    this._done(
      method.getStart(),
      `${shortText(pattern.getText())} → @OnEvent('${topic}')`,
      'route',
    );
    this._writeMethodHead(method, out, params, []);
    if (!TOPIC.test(topic)) {
      this._wrap(method.getStart(), method.getEnd(), {
        kind: 'review',
        reason: 'listener-topic',
        fields: {
          why: `a topic is <domain>.<event-name> in kebab-case (orders.order-created); ${topic} is kept so the producers still reach it: rename it with them`,
          was: pattern.getText(),
        },
      });
    }
  }

  /** The Leyyo decorators (and regions) of a method decorator of NestJS. */
  private _methodDecorator(d: Decorator): string[] {
    const nest = this._nest(d.getName());
    if (nest === undefined) {
      return [d.getText()];
    }
    const args = d.getArguments();
    const [arg] = args;
    if (ROUTE_METHODS.has(nest.name)) {
      this._need(LEYYO.http, nest.name);
      if (arg === undefined) {
        this._done(d.getStart(), `route ${d.getText()}`, 'route');
        return [`@${nest.name}()`];
      }
      if (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) {
        const route = routePath(arg.getLiteralText());
        this._done(d.getStart(), `route ${d.getText()}`, 'route');
        return [route === '' ? `@${nest.name}()` : `@${nest.name}('${route}')`];
      }
      if (
        Node.isArrayLiteralExpression(arg) &&
        arg.getElements().length > 0 &&
        arg
          .getElements()
          .every((e) => Node.isStringLiteral(e) || Node.isNoSubstitutionTemplateLiteral(e))
      ) {
        // The route decorators of Leyyo repeat: one per path, on the same method.
        const paths = arg.getElements().map((e) => routePath(e.getText().slice(1, -1)));
        this._done(
          d.getStart(),
          `route ${shortText(d.getText())}: one decorator per path`,
          'route',
        );
        return paths.map((p) => (p === '' ? `@${nest.name}()` : `@${nest.name}('${p}')`));
      }
      if (Node.isArrayLiteralExpression(arg)) {
        return this._region(
          {
            kind: 'manual',
            reason: 'several-paths',
            fields: {
              problem: `${shortText(d.getText())}: one route with several paths`,
              fix: 'one method per path, or one path with a parameter',
            },
          },
          [d.getText()],
        );
      }
      return this._region(
        {
          kind: 'review',
          reason: 'route-path',
          fields: { why: "the path is no literal; Leyyo paths start with '/'", was: d.getText() },
        },
        [d.getText()],
      );
    }
    switch (nest.name) {
      case 'HttpCode':
        this._need(LEYYO.http, 'Status');
        this._done(d.getStart(), `${d.getText()} → @Status`, 'decorator');
        return [`@Status(${arg?.getText() ?? ''})`];
      case 'Version': {
        this._need(LEYYO.http, 'Version');
        const text = arg?.getText() ?? '';
        const version = /^['"](\d+)['"]$/.exec(text)?.[1] ?? text;
        this._done(d.getStart(), `${d.getText()} → @Version`, 'decorator');
        return [`@Version(${version})`];
      }
      case 'ApiOperation': {
        const summary =
          arg !== undefined && Node.isObjectLiteralExpression(arg)
            ? arg.getProperty('summary')
            : undefined;
        if (summary !== undefined && Node.isPropertyAssignment(summary)) {
          this._need(LEYYO.doc, 'Summary');
          this._done(d.getStart(), `${shortText(d.getText())} → @Summary`, 'decorator');
          return [`@Summary(${summary.getInitializer()?.getText() ?? "''"})`];
        }
        this._done(d.getStart(), `${shortText(d.getText())} dropped`, 'decorator');
        return [];
      }
      case 'ApiTags':
        this._need(LEYYO.doc, 'Tag');
        this._done(d.getStart(), `${d.getText()} → @Tag`, 'decorator');
        return args.map((a) => `@Tag(${a.getText()})`);
      default:
        if (nest.module === NEST.swagger && /^Api\w*Response$/.test(nest.name)) {
          this._done(
            d.getStart(),
            `${shortText(d.getText())} dropped: the answers come from @Output and @Throws`,
            'decorator',
          );
          return [];
        }
        return this._useDecorator(d) ?? this._keepDecorator(d);
    }
  }

  /** A decorator of NestJS left where it is, in its region. */
  private _keepDecorator(d: Decorator): string[] {
    this._keepNode(d);
    return this._region(this._decoratorFlag(d), [d.getText()]);
  }

  /** The item of a decorator of NestJS the converter leaves where it is. */
  private _decoratorFlag(d: Decorator): Flag {
    const nest = this._nest(d.getName());
    const text = shortText(d.getText());
    const fix = PIPELINE_DECORATORS[nest?.name ?? ''];
    if (fix !== undefined) {
      return { kind: 'manual', reason: fix.reason, fields: { problem: text, fix: fix.fix } };
    }
    if (nest?.module === NEST.graphql) {
      return {
        kind: 'manual',
        reason: 'graphql',
        fields: {
          problem: `${text} of @nestjs/graphql`,
          fix:
            nest.name === 'ResolveReference'
              ? "@GraphqlReference('<key fields>') of @leyyo/graphql-federation, its @Input a DTO of the key fields"
              : 'the decorators of @leyyo/graphql (@GraphqlResolver, @GraphqlQuery, @GraphqlField, ...); leyyo/graphql-mono',
        },
      };
    }
    if (nest?.module === NEST.swagger) {
      return {
        kind: 'manual',
        reason: 'swagger',
        fields: {
          problem: `${text} of @nestjs/swagger`,
          fix: 'the API document comes from the routes (@leyyo/doc, leyyo openapi); add what it misses with @Summary, @Tag and the JSDoc',
        },
      };
    }
    return {
      kind: 'unknown',
      reason: 'unknown-decorator',
      fields: { problem: `${text} of ${nest?.module ?? 'an unknown package'}` },
    };
  }

  /**
   * The input of a route: its `@Input` decorator, the new parameter list, the statement that
   * gives the method body its old variables and the notes of dropped pipes. A generated input
   * DTO is written before the controller. `keep` when the parameters stay as they are.
   */
  private _input(
    cls: ClassDeclaration,
    method: MethodDeclaration,
  ):
    | {
        decorators: string[];
        params: string[];
        prologue: string[];
        notes: string[];
        raws: Flag[];
      }
    | { keep: Flag } {
    const parts: InputPart[] = [];
    const wholes: InputPart[] = [];
    const raws: Flag[] = [];
    const rawParams: string[] = [];
    const contexts: { readonly local: string; readonly suffix: string }[] = [];
    for (const p of method.getParameters()) {
      const of = this._inputPart(p);
      if ('context' in of) {
        contexts.push(of.context);
        const flag = this._requestUse(method, of.context.local, of.context.suffix);
        if (flag !== undefined) {
          raws.push(flag);
        }
        continue;
      }
      if ('keep' in of) {
        for (const q of method.getParameters()) {
          this._keepNode(q);
        }
        return { keep: of.keep };
      }
      if ('raw' in of) {
        raws.push(of.raw);
        rawParams.push(p.getText());
        this._keepNode(p);
        continue;
      }
      (of.part.key === undefined ? wholes : parts).push(of.part);
    }
    if (wholes.length > 1) {
      for (const q of method.getParameters()) {
        this._keepNode(q);
      }
      return {
        keep: {
          kind: 'manual',
          reason: 'several-inputs',
          fields: {
            problem: `${method.getName()} takes ${wholes.map((w) => w.type ?? w.local).join(' and ')} whole`,
            fix: 'one input DTO per route: merge them into one class (extends one, the fields of the other)',
          },
        },
      };
    }
    // A pipe given options (`new ValidationPipe({ forbidNonWhitelisted: true })`,
    // `new ParseUUIDPipe({ version: '4' })`) is no plain redundancy: the field does not take the
    // options over, so it is an open `review` item, never a note `leyyo convert clear` removes.
    const notes = [...parts, ...wholes].flatMap((p) =>
      p.pipes.map((pipe) => {
        const why =
          pipe.name === 'ParseUUIDPipe'
            ? 'the field is checked with @IsUuid()'
            : pipe.name === 'ValidationPipe'
              ? 'the input DTO is cast and validated by its @Field and rules'
              : `@Field('${p.pipeType ?? ''}') casts and checks it`;
        return this._noteLine(
          pipe.hasOptions
            ? {
                kind: 'review',
                reason: 'pipe-options',
                fields: {
                  why: `${why}; the options of the pipe are not taken over (${pipe.name === 'ValidationPipe' ? "forbidNonWhitelisted is @Dto({ extra: 'reject' }) of the input DTO; the others a rule of a field" : 'a rule of the field'})`,
                  was: `${pipe.text} on ${p.local}`,
                },
              }
            : {
                kind: 'redundant',
                reason: 'param-pipe',
                fields: { was: `${pipe.name} on ${p.local}`, why },
              },
        );
      }),
    );
    const whole = wholes[0];
    const taken = new Set(method.getParameters().map((p) => p.getName()));
    const ctxName = taken.has('ctx') ? 'handlerContext' : 'ctx';
    const ctxParams = contexts.length === 0 ? [] : [`${ctxName}: HandlerContext`];
    const ctxLines = contexts.map(
      (c) => `const ${c.local} = ${ctxName}.get(CALL_REQUEST)${c.suffix};`,
    );
    if (contexts.length > 0) {
      this._need(LEYYO.core, 'HandlerContext', 'CALL_REQUEST');
      this._done(
        method.getStart(),
        `route ${method.getName()}: ${contexts.map((c) => c.local).join(', ')} from the handler context`,
        'route',
      );
    }
    rawParams.unshift(...ctxParams);
    if (parts.length === 0) {
      if (whole === undefined) {
        return {
          decorators: [],
          params: contexts.length === 0 ? rawParams : ['_input: unknown', ...rawParams],
          prologue: ctxLines,
          notes,
          raws,
        };
      }
      this._need(LEYYO.core, 'Input');
      this._done(
        method.getStart(),
        `route ${method.getName()}: @Input(${whole.type ?? ''})`,
        'route',
      );
      return {
        decorators: [`@Input(${whole.type ?? ''})`],
        params: [`${whole.local}: ${whole.type ?? 'unknown'}`, ...rawParams],
        prologue: ctxLines,
        notes,
        raws,
      };
    }
    const owner = (cls.getName() ?? '').replace(/Controller$/, '');
    const inputName = `${owner}${pascal(method.getName())}Input`;
    this._inputClass(cls, method, inputName, parts, whole);
    const local = [...parts, ...(whole === undefined ? [] : [whole])].some(
      (p) => p.local === 'input',
    )
      ? 'callInput'
      : 'input';
    const names = parts.map((p) => {
      const key = p.key ?? p.local;
      const rename = key === p.local ? key : `${key}: ${p.local}`;
      return p.initializer === undefined ? rename : `${rename} = ${p.initializer}`;
    });
    if (whole !== undefined) {
      names.push(`...${whole.local}`);
    }
    this._need(LEYYO.core, 'Input');
    this._done(
      method.getStart(),
      `route ${method.getName()}: parameters → input DTO ${inputName}`,
      'route',
    );
    return {
      decorators: [`@Input(${inputName})`],
      params: [`${local}: ${inputName}`, ...rawParams],
      prologue: [`const { ${names.join(', ')} } = ${local};`, ...ctxLines],
      notes,
      raws,
    };
  }

  /**
   * Why a request read from the handler context does not do: the method reads more of it than
   * the headers, the query and the address of the client (`req.user`, `req.body`).
   */
  private _requestUse(method: MethodDeclaration, local: string, suffix: string): Flag | undefined {
    if (suffix !== '') {
      return undefined;
    }
    const others = new Set<string>();
    for (const id of method.getBody()?.getDescendantsOfKind(SyntaxKind.Identifier) ?? []) {
      if (id.getText() !== local) {
        continue;
      }
      const parent = id.getParent();
      if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === id) {
        const name = parent.getName();
        if (!['headers', 'query', 'ip'].includes(name)) {
          others.add(name);
        }
      } else {
        others.add('(the whole request)');
      }
    }
    if (others.size === 0) {
      return undefined;
    }
    return {
      kind: 'manual',
      reason: 'raw-request',
      fields: {
        problem: `${method.getName()} reads ${[...others].join(', ')} of the request; CALL_REQUEST has only the headers, the query and the ip`,
        fix: 'the body and the parameters are fields of the input DTO; the caller comes from the call context (an enricher, callScope().find(...))',
      },
    };
  }

  /** A route parameter as an input part, a parameter kept in the signature, or a whole stop. */
  private _inputPart(p: ParameterDeclaration): PartOf {
    const [d, ...more] = p.getDecorators();
    const text = shortText(p.getText());
    if (d === undefined || more.length > 0) {
      return {
        raw: {
          kind: 'unknown',
          reason: 'unknown-param',
          fields: { problem: `parameter ${text}: no source the converter knows` },
        },
      };
    }
    const nest = this._nest(d.getName());
    if (nest === undefined) {
      return {
        raw: {
          kind: 'manual',
          reason: 'param-decorator',
          fields: {
            problem: `${shortText(d.getText())} is a custom parameter decorator; TC39 decorators have none`,
            fix: 'an enricher (defineEnricher) that sets a field of the input DTO, or read the caller in the handler with callScope().find(...)',
          },
        },
      };
    }
    if (nest.name === 'Session') {
      return {
        raw: {
          kind: 'unsupported',
          reason: 'session',
          fields: {
            problem: `${text}: server sessions`,
            workaround:
              'keep the state in a store (a cache or a database of a leyyo area) by a token the client sends',
          },
        },
      };
    }
    const fromContext = CONTEXT_PARAMS[nest.name];
    if (fromContext !== undefined && d.getArguments().length === 0) {
      return { context: { local: p.getName(), suffix: fromContext } };
    }
    if (RAW_PARAMS.has(nest.name)) {
      const isResponse = nest.name === 'Res' || nest.name === 'Response';
      const isUpload = nest.name.startsWith('Uploaded');
      return {
        raw: {
          kind: 'manual',
          reason: isResponse ? 'express-response' : 'raw-request',
          fields: {
            problem: `${text}: the ${isResponse ? 'response' : 'request'} of the HTTP framework`,
            fix: isUpload
              ? 'an @Upload field of the input DTO'
              : isResponse
                ? 'return the answer; set its status and headers through the handler context (the second argument)'
                : 'read it from the handler context (the second argument, HandlerContext; CALL_REQUEST of @leyyo/core)',
          },
        },
      };
    }
    const source = PARAM_SOURCES[nest.name];
    if (source === undefined) {
      return {
        raw: {
          kind: 'unknown',
          reason: 'unknown-param',
          fields: { problem: `parameter ${text}: ${nest.name} of ${nest.module}` },
        },
      };
    }
    const [keyArg, ...pipes] = d.getArguments();
    let key: string | undefined;
    if (keyArg !== undefined) {
      if (Node.isStringLiteral(keyArg)) {
        key = keyArg.getLiteralText();
      } else {
        pipes.unshift(keyArg);
      }
    }
    let pipeType: string | undefined;
    let isUuid = false;
    const dropped: DroppedPipe[] = [];
    const fieldPipes: string[] = [];
    for (const pipe of pipes) {
      const pipeName = (Node.isNewExpression(pipe) ? pipe.getExpression() : pipe).getText();
      const known = this._nest(pipeName)?.name ?? pipeName;
      const drop: DroppedPipe = {
        name: known,
        text: pipe.getText(),
        hasOptions: Node.isNewExpression(pipe) && pipe.getArguments().length > 0,
      };
      if (known === 'ValidationPipe') {
        dropped.push(drop);
        continue;
      }
      if (known in PARAM_PIPES) {
        pipeType = PARAM_PIPES[known];
        isUuid ||= known === 'ParseUUIDPipe';
        dropped.push(drop);
      } else if (
        key !== undefined &&
        this._facts.pipeline.get(middlewareName(pipe) ?? '') === 'pipe'
      ) {
        fieldPipes.push(middlewareName(pipe) ?? '');
      } else {
        return {
          keep: {
            kind: 'manual',
            reason: 'custom-pipe',
            fields: {
              problem: `parameter ${text}: the pipe ${shortText(pipe.getText())}`,
              fix: 'a field pipe (definePipe, leyyo generate pipe <Name>) on the field of the input DTO',
            },
          },
        };
      }
    }
    if (key === undefined && source === 'Header') {
      return {
        raw: {
          kind: 'manual',
          reason: 'headers-object',
          fields: {
            problem: `${text}: all the headers as one object`,
            fix: "one field per header in the input DTO (@Header('<name>'))",
          },
        },
      };
    }
    if (key !== undefined && source !== 'Header' && !IDENTIFIER.test(key)) {
      return {
        keep: {
          kind: 'manual',
          reason: 'param-name',
          fields: {
            problem: `parameter ${text}: '${key}' is no field name`,
            fix: 'rename it in the route and in the request',
          },
        },
      };
    }
    return {
      part: {
        key: source === 'Header' ? p.getName() : key,
        source,
        local: p.getName(),
        type: p.getTypeNode()?.getText(),
        isOptional: p.hasQuestionToken() || p.getInitializer() !== undefined,
        initializer: p.getInitializer()?.getText(),
        pipeType,
        pipes: dropped,
        fieldPipes,
        isUuid,
        ...(source === 'Header' && key !== undefined ? { header: key } : {}),
      },
    };
  }

  /** Writes the input DTO of a route before its controller, with a `new` note. */
  private _inputClass(
    cls: ClassDeclaration,
    method: MethodDeclaration,
    name: string,
    parts: readonly InputPart[],
    whole: InputPart | undefined,
  ): void {
    const start = cls.getStart(true);
    const indent = this._edits.indentOf(start);
    const lines = [
      this._noteLine({
        kind: 'new',
        reason: 'input-dto',
        fields: { derived: `the parameters of ${cls.getName() ?? ''}.${method.getName()}` },
      }),
      `@Fqn(${this._fqnArg(name, true)})`,
      `class ${name}${whole === undefined ? '' : ` extends ${whole.type ?? ''}`} {`,
    ];
    this._need(LEYYO.core, 'Fqn', 'Field');
    for (const part of parts) {
      const header = part.header;
      const source = header === undefined ? `@${part.source}()` : `@Header('${header}')`;
      this._need(LEYYO.http, part.source);
      const type = part.pipeType ?? this._typeOf(part.type ?? 'string') ?? 'leyyo.core.PlainText';
      const decorators = [source, `@Field('${type}${part.isOptional ? ' | undefined' : ''}')`];
      if (part.isUuid) {
        decorators.push('@IsUuid()');
        this._need(LEYYO.validator, 'IsUuid');
      }
      decorators.push(...part.fieldPipes.map((p) => `@${p}()`));
      const tsType =
        part.pipeType === undefined
          ? (part.type ?? 'string')
          : part.pipeType === 'boolean'
            ? 'boolean'
            : part.pipeType === 'leyyo.core.PlainText'
              ? 'string'
              : 'number';
      lines.push(
        ...decorators.map((d) => `  ${d}`),
        `  ${part.key ?? part.local}${part.isOptional ? '?' : '!'}: ${tsType};`,
      );
    }
    lines.push('}', '', '');
    this._edits.insert(
      this._edits.lineStartOf(start),
      lines.map((l) => (l === '' ? l : `${indent}${l}`)).join('\n'),
    );
  }

  /** The class of `@Output` of a route: its return type when it is a DTO of the project. */
  private _output(method: MethodDeclaration): string | undefined {
    const text = method.getReturnTypeNode()?.getText();
    if (text === undefined) {
      return undefined;
    }
    const inner = /^(?:Promise|Observable)<(.+)>$/.exec(text)?.[1] ?? text;
    if (this._facts.dtos.has(inner)) {
      return inner;
    }
    // A list of DTOs keeps its shape on the wire: an array of the DTO's type.
    const item =
      /^(\w+)\[\]$/.exec(inner)?.[1] ?? /^(?:readonly\s+)?Array<(\w+)>$/.exec(inner)?.[1];
    return item !== undefined && this._facts.dtos.has(item) ? `'${this._fqn(item)}[]'` : undefined;
  }

  private _writeMethodHead(
    method: MethodDeclaration,
    decorators: readonly string[],
    params: readonly string[],
    prologue: readonly string[],
    generator?: { readonly ret: string },
  ): void {
    const body = method.getBodyOrThrow();
    const indent = this._edits.indentOf(method.getStart());
    const modifiers = method
      .getModifiers()
      .filter((m) => !Node.isDecorator(m))
      .map((m) => m.getText())
      .filter((m) => generator === undefined || m !== 'async');
    const typeParams = method.getTypeParameters().map((t) => t.getText());
    const ret = generator?.ret ?? method.getReturnTypeNode()?.getText();
    const signature = [
      ...modifiers,
      ...(generator === undefined ? [] : ['async']),
      `${method.isGenerator() || generator !== undefined ? '*' : ''}${method.getName()}${typeParams.length > 0 ? `<${typeParams.join(', ')}>` : ''}(${params.join(', ')})${ret === undefined ? '' : `: ${ret}`} {`,
    ].join(' ');
    const firstStatement = Node.isBlock(body) ? body.getStatements()[0] : undefined;
    const bodyIndent =
      firstStatement === undefined
        ? `${indent}  `
        : this._edits.indentOf(firstStatement.getStart());
    const text =
      [...decorators, signature].join(`\n${indent}`) +
      prologue.map((l) => `\n${bodyIndent}${l}`).join('');
    this._edits.replace(method.getStart(), body.getStart() + 1, text);
  }

  // ----- DTO fields -----

  private _field(prop: PropertyDeclaration): void {
    if (this._inRegion(prop.getStart())) {
      return;
    }
    const name = prop.getName();
    const typeText = prop.getTypeNode()?.getText();
    let hint: string | undefined;
    let isOptional = prop.hasQuestionToken();
    let isInt = false;
    const rules: string[] = [];
    const kept: string[] = [];
    const notes: string[] = [];
    const wraps: Flag[] = [];
    let graphql: ReturnType<typeof graphqlArgsOf> | undefined;
    let isHidden = false;
    for (const d of prop.getDecorators()) {
      const nest = this._nest(d.getName());
      if (nest === undefined) {
        kept.push(d.getText());
        continue;
      }
      const args = d.getArguments();
      if (nest.module === NEST.graphql) {
        const fed = this._federation(d);
        if (nest.name === 'Field') {
          graphql = graphqlArgsOf(args);
          continue;
        }
        if (nest.name === 'HideField') {
          isHidden = true;
          continue;
        }
        if (fed !== undefined) {
          rules.push(fed);
          continue;
        }
      }
      const options = args.at(-1);
      const optionsObject =
        options !== undefined && Node.isObjectLiteralExpression(options) ? options : undefined;
      const isEach = optionsObject?.getProperty('each') !== undefined;
      if (optionsObject?.getProperty('message') !== undefined) {
        wraps.push({
          kind: 'review',
          reason: 'validation-message',
          fields: {
            why: 'Leyyo has no message per field: the text of a rule is one per rule (and its variants) in the language files (src/assets/i18n); keep the text of the rule, or make an own rule for this case (leyyo generate validator <Name> -m "<message>")',
            was: d.getText(),
          },
        });
      }
      const eachRule = isEach ? VALIDATORS[nest.name] : undefined;
      if (eachRule !== undefined || (isEach && nest.name === 'Length')) {
        // A rule of each item: the `.items` form of the same rule.
        const args2 = args.filter((a) => a !== optionsObject).map((a) => a.getText());
        if (eachRule !== undefined) {
          rules.push(
            `@${eachRule.name}.items(${eachRule.keepsArgs ? args2.join(', ') : (eachRule.args ?? '')})`,
          );
          this._need(eachRule.module, eachRule.name);
        } else {
          rules.push(`@MinLength.items(${args2[0] ?? '0'})`);
          if (args2[1] !== undefined) {
            rules.push(`@MaxLength.items(${args2[1]})`);
          }
          this._need(LEYYO.validator, 'MinLength', 'MaxLength');
        }
        continue;
      }
      if (isEach && !(nest.name in TYPE_DECORATORS)) {
        this._keepNode(d);
        kept.push(
          ...this._region(
            {
              kind: 'manual',
              reason: 'each-rule',
              fields: {
                problem: `${shortText(d.getText())}: a rule of each item`,
                fix: `the rule on the items: @${VALIDATORS[nest.name]?.name ?? nest.name}(...).items(...) or a format of the item type`,
              },
            },
            [d.getText()],
          ),
        );
        continue;
      }
      if (nest.name in TYPE_DECORATORS) {
        hint ??= TYPE_DECORATORS[nest.name];
        isInt ||= nest.name === 'IsInt';
        isOptional ||= nest.name === 'IsOptional';
      }
      const rule = VALIDATORS[nest.name];
      if (rule !== undefined) {
        const kept2 = rule.keepsArgs
          ? args
              .filter((a) => a !== optionsObject)
              .map((a) => a.getText())
              .join(', ')
          : (rule.args ?? '');
        rules.push(`@${rule.name}(${kept2})`);
        this._need(rule.module, rule.name);
        if (rule.name === nest.name) {
          this._rebound.add(d.getName());
        }
        continue;
      }
      if (nest.name in TYPE_DECORATORS) {
        continue;
      }
      if (nest.name === 'Length') {
        const [min, max] = args;
        rules.push(`@MinLength(${min?.getText() ?? '0'})`);
        if (max !== undefined && max !== optionsObject) {
          rules.push(`@MaxLength(${max.getText()})`);
        }
        this._need(LEYYO.validator, 'MinLength', 'MaxLength');
        continue;
      }
      if (nest.name === 'IsEnum') {
        const enumName = args[0]?.getText() ?? 'Enum';
        hint = this._fqn(enumName);
        continue;
      }
      if (SAME_NAMES.has(nest.name) && nest.module === NEST.transformer) {
        kept.push(`@${nest.name}(${args.map((a) => a.getText()).join(', ')})`);
        this._rebind(LEYYO.core, nest.name);
        continue;
      }
      if (nest.name === 'ApiProperty' || nest.name === 'ApiPropertyOptional') {
        isOptional ||= nest.name === 'ApiPropertyOptional';
        const extra = optionsObject
          ?.getProperties()
          .filter(
            (p) =>
              !(
                Node.isPropertyAssignment(p) &&
                ['type', 'required', 'isArray', 'enum'].includes(p.getName())
              ),
          );
        if (extra !== undefined && extra.length > 0) {
          wraps.push({
            kind: 'review',
            reason: 'api-property-options',
            fields: {
              why: '@leyyo/doc writes the schema from @Field and the JSDoc of the field; put the description and the example there',
              was: d.getText(),
            },
          });
        } else {
          notes.push(
            this._noteLine({
              kind: 'redundant',
              reason: 'api-property',
              fields: { was: d.getText(), why: '@Field gives the API document its type' },
            }),
          );
        }
        continue;
      }
      this._keepNode(d);
      kept.push(
        ...this._region(
          {
            kind: 'unknown',
            reason: 'unknown-validator',
            fields: { problem: `${shortText(d.getText())}: no rule of Leyyo the converter knows` },
          },
          [d.getText()],
        ),
      );
    }
    let type = this._typeOf(typeText ?? '') ?? hint;
    const docs: string[] = [];
    let graphqlInit: string | undefined;
    if (graphql !== undefined) {
      const nullable = graphql.options.get('nullable');
      isOptional ||= nullable === 'true' || nullable === "'itemsAndList'";
      const inner =
        nullable === "'itemsAndList'" ? "'items'" : nullable === 'true' ? undefined : nullable;
      type =
        graphql.thunk === undefined
          ? type
          : graphqlTypeOf(graphql.thunk, inner, (n) => this._graphqlNamed(n))?.leyyo;
      const description = graphql.options.get('description');
      if (description !== undefined && /^(['"]).*\1$/.test(description)) {
        docs.push(`/** ${description.slice(1, -1)} */`);
      }
      graphqlInit = graphql.options.get('defaultValue');
    }
    if (type === 'number' && isInt) {
      type = 'leyyo.core.Integer';
    } else if (type === 'number[]' && isInt) {
      type = 'leyyo.core.Integer[]';
    }
    if (typeText !== undefined && /\|\s*undefined/.test(typeText)) {
      isOptional = true;
    }
    if (type === undefined && !isHidden) {
      wraps.push({
        kind: 'unknown',
        reason: 'unknown-type',
        fields: {
          problem: `${name}: the type ${typeText ?? '(none)'} has no @Field the converter knows`,
        },
      });
    }
    if (isHidden) {
      type = undefined;
    }
    const decorators = [
      ...notes,
      ...docs,
      ...(type === undefined ? [] : [`@Field('${type}${isOptional ? ' | undefined' : ''}')`]),
      ...rules,
      ...kept,
    ];
    if (type !== undefined) {
      this._need(LEYYO.core, 'Field');
    }
    const modifiers = prop
      .getModifiers()
      .filter((m) => !Node.isDecorator(m))
      .map((m) => `${m.getText()} `)
      .join('');
    const init = prop.getInitializer()?.getText() ?? graphqlInit;
    const mark = isOptional ? '?' : init === undefined ? '!' : '';
    const indent = this._edits.indentOf(prop.getStart());
    const declaration = `${modifiers}${name}${mark}${typeText === undefined ? '' : `: ${typeText}`}${init === undefined ? '' : ` = ${init}`};`;
    let lines = [...decorators, declaration];
    for (const flag of wraps) {
      lines = this._region(flag, lines);
    }
    this._edits.replace(prop.getStart(), prop.getEnd(), lines.join(`\n${indent}`));
    this._done(prop.getStart(), `field ${name}`, 'field');
  }

  /** The type of `@Field` of a TypeScript type; `undefined` for one the converter cannot name. */
  private _typeOf(typeText: string): string | undefined {
    const parts = typeText
      .split('|')
      .map((p) => p.trim())
      .filter((p) => p !== 'undefined' && p !== '');
    if (parts.length !== 1) {
      return undefined;
    }
    const [one = ''] = parts;
    const array = /^(.+)\[\]$/.exec(one)?.[1] ?? /^Array<(.+)>$/.exec(one)?.[1];
    if (array !== undefined) {
      const item = this._typeOf(array);
      return item === undefined ? undefined : `${item}[]`;
    }
    switch (one) {
      case 'string':
        return 'leyyo.core.PlainText';
      case 'number':
        return 'number';
      case 'boolean':
        return 'boolean';
      case 'Date':
        return 'date';
      default:
        return this._facts.dtos.has(one) || this._facts.enums.has(one) ? this._fqn(one) : undefined;
    }
  }

  // ----- top-level statements -----

  /**
   * Wraps the top-level statements that call NestJS (`createParamDecorator`, `applyDecorators`,
   * `SetMetadata`, ...): they stay as they are, so nothing of NestJS is left without a marker.
   */
  private _statements(): void {
    for (const s of this._sf.getStatements()) {
      if (
        Node.isImportDeclaration(s) ||
        Node.isClassDeclaration(s) ||
        Node.isExportDeclaration(s) ||
        this._inRegion(s.getStart())
      ) {
        continue;
      }
      const ids = s
        .getDescendantsOfKind(SyntaxKind.Identifier)
        .filter((id) => this._nest(id.getText()) !== undefined);
      const first = ids[0];
      if (first === undefined) {
        continue;
      }
      const name = this._nest(first.getText())?.name ?? '';
      const fix = PIPELINE_DECORATORS[name];
      const section =
        name === 'registerAs'
          ? [...this._facts.config.classes.values()].find((c) => c.from === this._rel)
          : undefined;
      if (name === 'registerEnumType' || name === 'createUnionType') {
        if (this._graphqlStatement(s, name)) {
          continue;
        }
      }
      if (section !== undefined) {
        this._wrap(s.getStart(), s.getEnd(), {
          kind: 'manual',
          reason: 'config-service',
          fields: {
            problem: `${shortText(s.getText())}: its keys are ${section.name} in ${section.file} now`,
            fix: `delete it once nothing imports it; read the keys with @InjectConfig(${section.name})`,
          },
        });
        this._keepNode(s);
        continue;
      }
      this._wrap(
        s.getStart(),
        s.getEnd(),
        name === 'createParamDecorator'
          ? {
              kind: 'manual',
              reason: 'param-decorator',
              fields: {
                problem: `${shortText(s.getText())}: a custom parameter decorator; TC39 decorators have none`,
                fix: 'an enricher (defineEnricher, leyyo generate middleware <Name> --kind enricher) that sets a field of the input DTO',
              },
            }
          : fix !== undefined
            ? {
                kind: 'manual',
                reason: fix.reason,
                fields: { problem: shortText(s.getText()), fix: fix.fix },
              }
            : {
                kind: 'unknown',
                reason: 'unknown-decorator',
                fields: { problem: `${shortText(s.getText())} uses ${name} of NestJS` },
              },
      );
      this._keepNode(s);
    }
  }

  // ----- GraphQL (@nestjs/graphql, todo [23]) -----

  /** The Leyyo type of a name of the project in a type thunk: a DTO, an enum or a union. */
  private _graphqlNamed(name: string): GraphqlType | undefined {
    const members = this._facts.unions.get(name);
    if (members !== undefined) {
      return { leyyo: members.map((m) => this._fqn(m)).join(' | '), ts: members.join(' | ') };
    }
    return this._facts.dtos.has(name) || this._facts.enums.has(name)
      ? { leyyo: this._fqn(name), ts: name }
      : undefined;
  }

  /** The decorator of `@Directive('@key(fields: "id")')`, when it is a federation directive. */
  private _federation(d: Decorator): string | undefined {
    if (this._nest(d.getName())?.name !== 'Directive') {
      return undefined;
    }
    const [arg] = d.getArguments();
    const text =
      arg !== undefined && Node.isStringLiteral(arg)
        ? federationOf(arg.getLiteralText())
        : undefined;
    const name = text === undefined ? undefined : /^@(\w+)/.exec(text)?.[1];
    if (name !== undefined) {
      this._need(LEYYO.federation, name);
      this._done(d.getStart(), `${shortText(d.getText())} → ${text ?? ''}`, 'decorator');
    }
    return text;
  }

  /**
   * An `@ObjectType`, `@InputType`, `@ArgsType` or `@InterfaceType` class: a DTO with its
   * `@GraphqlName` (and `@GraphqlInterface`), its `@Field`s typed from the type thunks, the
   * federation directives as decorators; options the converter cannot map are a `review` region.
   */
  private _graphqlType(cls: ClassDeclaration): void {
    const name = cls.getName() ?? 'default';
    const header = this._header(cls);
    let graphqlName = name;
    let isInterface = false;
    let isArgs = false;
    let description: string | undefined;
    const others: string[] = [];
    const odd: string[] = [];
    for (const d of cls.getDecorators()) {
      const nest = this._nest(d.getName());
      if (nest === undefined) {
        others.push(d.getText());
        continue;
      }
      if (nest.module === NEST.graphql && GRAPHQL_TYPES.has(nest.name)) {
        const args = graphqlArgsOf(d.getArguments());
        graphqlName = args.name ?? name;
        isInterface = nest.name === 'InterfaceType';
        isArgs = nest.name === 'ArgsType';
        const text = args.options.get('description');
        description =
          text !== undefined && /^(['"]).*\1$/.test(text) ? text.slice(1, -1) : undefined;
        odd.push(...[...args.options.keys()].filter((k) => !['name', 'description'].includes(k)));
        if (args.isOdd) {
          odd.push('an argument');
        }
        continue;
      }
      const fed = this._federation(d);
      if (fed !== undefined) {
        others.push(fed);
        continue;
      }
      this._keepNode(d);
      others.push(...this._region(this._decoratorFlag(d), [d.getText()]));
    }
    this._need(LEYYO.core, 'Fqn');
    if (!isArgs) {
      this._need(LEYYO.graphql, 'GraphqlName');
    }
    if (isInterface) {
      this._need(LEYYO.graphql, 'GraphqlInterface');
    }
    header.decorators = [
      ...(description === undefined || cls.getJsDocs().length > 0 ? [] : [`/** ${description} */`]),
      ...(isInterface ? ['@GraphqlInterface()'] : []),
      ...(isArgs ? [] : [`@GraphqlName('${graphqlName}')`]),
      `@Fqn(${this._fqnArg(name, true)})`,
      ...others,
    ];
    if (odd.length > 0) {
      header.decorators = this._region(
        {
          kind: 'review',
          reason: 'graphql-schema',
          fields: {
            why: `${odd.join(', ')} of the type have no option in Leyyo: an interface is a base class (extends), a resolveType is told by the class or __typename; check the schema test`,
            was: shortText(
              cls
                .getDecorators()
                .map((d) => d.getText())
                .join(' '),
            ),
          },
        },
        header.decorators,
      );
    }
    this._writeHeader(cls, header);
    this._done(cls.getStart(), `GraphQL type ${graphqlName} → DTO ${name}`, 'class');
    for (const prop of cls.getProperties()) {
      this._field(prop);
    }
  }

  /** `@Resolver(() => Order)` / `@Resolver(Order)` / `@Resolver()` as `@GraphqlResolver(...)`. */
  private _resolverDecorator(d: Decorator): string {
    this._need(LEYYO.graphql, 'GraphqlResolver');
    const [arg] = d.getArguments();
    let type: string | undefined;
    if (arg !== undefined && Node.isArrowFunction(arg) && !Node.isBlock(arg.getBody())) {
      type = arg.getBody().getText();
    } else if (arg !== undefined && Node.isIdentifier(arg)) {
      type = arg.getText();
    } else if (
      arg !== undefined &&
      Node.isStringLiteral(arg) &&
      this._facts.dtos.has(arg.getLiteralText())
    ) {
      type = arg.getLiteralText();
    }
    this._done(d.getStart(), `${shortText(d.getText())} → @GraphqlResolver`, 'decorator');
    return `@GraphqlResolver(${type ?? ''})`;
  }

  /** A resolver: `@GraphqlResolver` with an FQN, its injections and its operations. */
  private _graphqlResolver(cls: ClassDeclaration): void {
    const header = this._header(cls);
    if (!cls.getDecorators().some((d) => d.getName() === 'Fqn')) {
      header.decorators.push(
        `@Fqn(${this._fqnArg(cls.getName() ?? 'default', cls.getName() !== undefined)})`,
      );
      this._need(LEYYO.core, 'Fqn');
    }
    this._classDecorators(cls, header);
    this._dropLifecycleFaces(header);
    this._writeHeader(cls, header);
    this._members(cls, false);
  }

  /**
   * A `@Query`, `@Mutation` or `@ResolveField` method: the operation of `@leyyo/graphql` with its
   * `@Output`, its `@Args` as one input DTO (written before the resolver), its `@Parent` from the
   * handler context; a subscription or a parameter of another kind stays in a `manual` region.
   */
  private _graphqlMethod(
    cls: ClassDeclaration,
    method: MethodDeclaration,
    operation: Decorator,
  ): void {
    const op = this._nest(operation.getName())?.name ?? '';
    const name = method.getName();
    const keep = (problem: string, fix: string): void => {
      this._keepNode(method);
      this._wrap(method.getStart(), method.getEnd(), {
        kind: 'manual',
        reason: 'graphql',
        fields: { problem: `${name}: ${problem}`, fix },
      });
    };
    let sub: SubscriptionSource | undefined;
    if (op === 'Subscription') {
      const found = this._subscriptionSource(cls, method, operation);
      if ('problem' in found) {
        keep(
          `${shortText(operation.getText())}: ${found.problem}`,
          'an async * method with @GraphqlSubscription() and @Output of one event: for await (const { data } of await pubsubs.get().iterate(channel, { signal: ctx.get(GRAPHQL_SIGNAL) })) yield what resolve makes of data, when filter passes; served over @leyyo/graphql-ws; publish with pubsubs.get().publish(channel, { data }) of @leyyo/pubsub',
        );
        return;
      }
      sub = found;
    }
    const args = graphqlArgsOf(operation.getArguments());
    const out: string[] = [];
    const description = args.options.get('description');
    if (
      description !== undefined &&
      /^(['"]).*\1$/.test(description) &&
      method.getJsDocs().length === 0
    ) {
      out.push(`/** ${description.slice(1, -1)} */`);
    }
    const decorator = GRAPHQL_OPERATIONS[op] ?? 'GraphqlQuery';
    this._need(LEYYO.graphql, decorator);
    out.push(
      `@${decorator}(${args.name !== undefined && args.name !== name ? `'${args.name}'` : ''})`,
    );
    for (const d of method.getDecorators()) {
      if (d === operation) {
        continue;
      }
      out.push(this._federation(d) ?? '');
      if (out.at(-1) === '') {
        out.pop();
        out.push(...this._methodDecorator(d));
      }
    }
    // The output: the type thunk, else the return type.
    const ret = method.getReturnTypeNode()?.getText() ?? '';
    const inner = /^(?:Promise|Observable)<(.+)>$/.exec(ret)?.[1] ?? ret;
    const typed =
      args.thunk === undefined
        ? undefined
        : graphqlTypeOf(args.thunk, args.options.get('nullable'), (n) => this._graphqlNamed(n));
    const output =
      args.thunk === undefined
        ? (this._typeOf(inner) ?? this._graphqlNamed(inner)?.leyyo)
        : typed?.leyyo;
    if (output === undefined || (sub !== undefined && typed === undefined)) {
      keep(
        `${shortText(operation.getText())}: its type ${args.thunk ?? inner} has no Leyyo type the converter knows`,
        "@Output('<type>') of @leyyo/core with the type of the field",
      );
      return;
    }
    // The parameters: @Args, @Parent.
    const parts: {
      key: string;
      local: string;
      type: GraphqlType;
      init: string | undefined;
      isOptional: boolean;
    }[] = [];
    let whole: { local: string; type: string } | undefined;
    let parent: { local: string; type: string } | undefined;
    for (const p of method.getParameters()) {
      const [d, ...more] = p.getDecorators();
      const nest = d === undefined ? undefined : this._nest(d.getName());
      const tsType = p.getTypeNode()?.getText() ?? 'unknown';
      if (d === undefined || more.length > 0 || nest?.module !== NEST.graphql) {
        keep(
          `the parameter ${shortText(p.getText())} is no @Args or @Parent`,
          'the arguments are fields of the input DTO; the caller and the request come from the handler context (the second argument)',
        );
        return;
      }
      if ((nest.name === 'Parent' || nest.name === 'Root') && sub === undefined) {
        parent = { local: p.getName(), type: tsType };
        continue;
      }
      if (nest.name !== 'Args') {
        keep(
          `${shortText(d.getText())} of @nestjs/graphql`,
          'the handler context (the second argument): the request with CALL_REQUEST, the caller from the call context',
        );
        return;
      }
      const a = graphqlArgsOf(d.getArguments());
      if (a.name === undefined) {
        if (whole !== undefined || !/^\w+$/.test(tsType)) {
          keep(
            `${shortText(p.getText())}: several whole arguments`,
            'one @ArgsType class per operation',
          );
          return;
        }
        whole = { local: p.getName(), type: tsType };
        continue;
      }
      const nullable = a.options.get('nullable');
      const type =
        a.thunk === undefined
          ? (() => {
              const t = this._typeOf(tsType);
              return t === undefined ? undefined : { leyyo: t, ts: tsType };
            })()
          : graphqlTypeOf(a.thunk, nullable === 'true' ? undefined : nullable, (n) =>
              this._graphqlNamed(n),
            );
      if (type === undefined || !IDENTIFIER.test(a.name)) {
        keep(
          `${shortText(p.getText())}: an argument of a type the converter does not know`,
          "a field of the input DTO with its @Field('<type>')",
        );
        return;
      }
      parts.push({
        key: a.name,
        local: p.getName(),
        type,
        init: a.options.get('defaultValue'),
        isOptional: nullable === 'true' || p.hasQuestionToken() || a.options.has('defaultValue'),
      });
    }
    const params: string[] = [];
    const prologue: string[] = [];
    let variables: string | undefined;
    if (parts.length > 0) {
      const owner = (cls.getName() ?? '').replace(/Resolver$/, '');
      const input = `${owner}${pascal(name)}Args`;
      const start = cls.getStart(true);
      const indent = this._edits.indentOf(start);
      const lines = [
        this._noteLine({
          kind: 'new',
          reason: 'input-dto',
          fields: { derived: `the arguments of ${cls.getName() ?? ''}.${name}` },
        }),
        `@Fqn(${this._fqnArg(input, true)})`,
        `class ${input}${whole === undefined ? '' : ` extends ${whole.type}`} {`,
        ...parts.flatMap((p) => [
          `  @Field('${p.type.leyyo}${p.isOptional && !p.type.leyyo.endsWith('| undefined') ? ' | undefined' : ''}')`,
          `  ${p.key}${
            p.init !== undefined
              ? `: ${p.type.ts} = ${p.init}`
              : `${p.isOptional ? '?' : '!'}: ${p.type.ts}`
          };`,
        ]),
        '}',
        '',
        '',
      ];
      this._need(LEYYO.core, 'Fqn', 'Field');
      this._edits.insert(
        this._edits.lineStartOf(start),
        lines.map((l) => (l === '' ? l : `${indent}${l}`)).join('\n'),
      );
      const taken = new Set([
        ...parts.map((p) => p.local),
        ...(whole === undefined ? [] : [whole.local]),
      ]);
      const local = ['input', 'args', 'callInput'].find((n) => !taken.has(n)) ?? 'callInput';
      out.push(`@Input(${input})`);
      params.push(`${local}: ${input}`);
      variables = local;
      const names = parts.map((p) => (p.key === p.local ? p.key : `${p.key}: ${p.local}`));
      prologue.push(
        `const { ${[...names, ...(whole === undefined ? [] : [`...${whole.local}`])].join(', ')} } = ${local};`,
      );
    } else if (whole !== undefined) {
      out.push(`@Input(${whole.type})`);
      params.push(`${whole.local}: ${whole.type}`);
      variables = whole.local;
    }
    if (parts.length > 0 || whole !== undefined) {
      this._need(LEYYO.core, 'Input');
    }
    out.push(`@Output('${output}')`);
    this._need(LEYYO.core, 'Output');
    if (sub !== undefined && typed !== undefined) {
      this._subscriptionBody(method, operation, out, params, sub, typed, variables, args.name);
      return;
    }
    if (parent !== undefined) {
      if (params.length === 0) {
        params.push('_input: unknown');
      }
      params.push('ctx: HandlerContext');
      prologue.push(`const ${parent.local} = graphqlEngine.parentOf(ctx) as ${parent.type};`);
      this._need(LEYYO.core, 'HandlerContext');
      this._need(LEYYO.graphql, 'graphqlEngine');
    }
    this._writeMethodHead(method, out, params, prologue);
    this._done(method.getStart(), `${shortText(operation.getText())} → @${decorator}`, 'route');
  }

  /**
   * The source of a `@Subscription`: one `return pubSub.asyncIterableIterator('<trigger>')` of a
   * PubSub declared in the file, its channel, and its `filter` and `resolve` when they are plain
   * functions of the payload and the arguments; else what keeps it.
   */
  private _subscriptionSource(
    cls: ClassDeclaration,
    method: MethodDeclaration,
    operation: Decorator,
  ): SubscriptionSource | { readonly problem: string } {
    const body = method.getBody();
    const statements = body !== undefined && Node.isBlock(body) ? body.getStatements() : [];
    const [only] = statements;
    const call =
      statements.length === 1 && only !== undefined && Node.isReturnStatement(only)
        ? only.getExpression()
        : undefined;
    const trigger = call === undefined ? undefined : iteratorTriggerOf(call);
    if (call === undefined || trigger === undefined || !Node.isCallExpression(call)) {
      return {
        problem:
          "its body is not one return of pubSub.asyncIterableIterator('<trigger>') with a string trigger",
      };
    }
    const callee = call.getExpression();
    const receiver = Node.isPropertyAccessExpression(callee) ? callee.getExpression() : undefined;
    if (receiver === undefined || !this._pubsubs.has(receiver.getText())) {
      return {
        problem: `it iterates ${receiver?.getText() ?? 'a PubSub'}, no PubSub declared in this file (const pubSub = new PubSub()); an injected or shared PubSub is left to the developer`,
      };
    }
    const channel = this._facts.channels.get(trigger) ?? channelOf(trigger, resolverTypeOf(cls));
    if (channel === undefined) {
      return {
        problem: `the trigger '${trigger}' gets no channel: the resolver names no type`,
      };
    }
    const options = operation.getArguments().find((a) => Node.isObjectLiteralExpression(a));
    const fn = (
      key: 'filter' | 'resolve',
    ): SubscriptionFunction | { problem: string } | undefined => {
      if (options === undefined || !Node.isObjectLiteralExpression(options)) {
        return undefined;
      }
      const prop = options.getProperty(key);
      if (prop === undefined) {
        return undefined;
      }
      const init = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
      if (init === undefined || !(Node.isArrowFunction(init) || Node.isFunctionExpression(init))) {
        return { problem: `its ${key} is no arrow function or function expression` };
      }
      if (init.getParameters().length > 2) {
        return {
          problem: `its ${key} reads the context or the info of NestJS (a third parameter); a converted ${key} takes the payload and the arguments`,
        };
      }
      if (init.getDescendantsOfKind(SyntaxKind.ThisKeyword).length > 0) {
        return {
          problem: `its ${key} reads this, the resolver of NestJS; a converted ${key} takes the payload and the arguments`,
        };
      }
      return {
        text: init.getText(),
        params: init.getParameters().length,
        isAsync: init.isAsync(),
      };
    };
    const filter = fn('filter');
    const resolve = fn('resolve');
    if (filter !== undefined && 'problem' in filter) {
      return filter;
    }
    if (resolve !== undefined && 'problem' in resolve) {
      return resolve;
    }
    return {
      trigger,
      channel,
      receiver: receiver.getText(),
      statement: only as Node,
      ...(filter === undefined ? {} : { filter }),
      ...(resolve === undefined ? {} : { resolve }),
    };
  }

  /**
   * Writes a converted subscription: an `async *` method answering `AsyncIterable<T>` with the
   * handler context, its body a loop over the events of its channel (`iterate` of `@leyyo/pubsub`,
   * ended by the signal of the subscription). A payload of a PubSub of NestJS is untyped, so the
   * loop reads it as `any`; `filter` and `resolve` keep their text and are called on it, so their
   * parameters take the types of the payload and the arguments.
   */
  private _subscriptionBody(
    method: MethodDeclaration,
    operation: Decorator,
    decorators: readonly string[],
    head: readonly string[],
    sub: SubscriptionSource,
    typed: GraphqlType,
    variables: string | undefined,
    graphqlName: string | undefined,
  ): void {
    const params = head.length === 0 ? ['_input: unknown'] : [...head];
    params.push('ctx: HandlerContext');
    const field = graphqlName ?? method.getName();
    const indent = this._edits.indentOf(sub.statement.getStart());
    const wrap = (t: string): string => (/[ |]/.test(t) ? `(${t})` : t);
    const call = (fn: SubscriptionFunction): string =>
      `${fn.isAsync ? 'await ' : ''}(${fn.text})(${['data', variables ?? '{}'].slice(0, fn.params).join(', ')})`;
    const value =
      sub.resolve === undefined
        ? `data${IDENTIFIER.test(field) ? `.${field}` : `['${field}']`}`
        : call(sub.resolve);
    const lines = [
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a payload of a PubSub of NestJS is untyped',
      `const events = await pubsubs.get().iterate<any>('${sub.channel}', {`,
      '  signal: ctx.get(GRAPHQL_SIGNAL),',
      '});',
      'for await (const { data } of events) {',
      ...(sub.filter === undefined
        ? [`  yield ${value};`]
        : [`  if (${call(sub.filter)}) {`, `    yield ${value};`, '  }']),
      '}',
    ];
    this._edits.replace(
      sub.statement.getStart(),
      sub.statement.getEnd(),
      lines.join(`\n${indent}`),
    );
    this._writeMethodHead(method, decorators, params, [], {
      ret: `AsyncIterable<${wrap(typed.ts)}>`.replace(
        /^AsyncIterable<\((.*)\)>$/,
        'AsyncIterable<$1>',
      ),
    });
    this._need(LEYYO.core, 'HandlerContext');
    this._need(LEYYO.graphql, 'GRAPHQL_SIGNAL');
    this._need(LEYYO.pubsub, 'pubsubs');
    this.channels.set(sub.trigger, sub.channel);
    this._pubsubDone.set(sub.receiver, (this._pubsubDone.get(sub.receiver) ?? 0) + 1);
    this._done(
      method.getStart(),
      `${shortText(operation.getText())} → @GraphqlSubscription over the channel ${sub.channel}`,
      'route',
    );
  }

  /**
   * A `@ResolveReference` method: `@GraphqlReference` with the key fields of the type's resolvable
   * `@key`s, its parameter typed with a DTO of those fields (written before the resolver), its
   * `@Output` the type; a read of `__typename` is a `review` region, since the input pipeline drops
   * what the DTO does not declare.
   */
  private _referenceMethod(
    cls: ClassDeclaration,
    method: MethodDeclaration,
    reference: Decorator,
  ): void {
    const name = method.getName();
    const keep = (problem: string): void => {
      this._keepNode(method);
      this._wrap(method.getStart(), method.getEnd(), {
        kind: 'manual',
        reason: 'graphql',
        fields: {
          problem: `${name}: ${problem}`,
          fix: "@GraphqlReference('<key fields>') of @leyyo/graphql-federation, its @Input a DTO of the key fields, its @Output the type",
        },
      });
    };
    const type = resolverTypeOf(cls);
    const entity =
      type === undefined
        ? undefined
        : this._sf
            .getProject()
            .getSourceFiles()
            .map((f) => f.getClass(type))
            .find((c) => c !== undefined);
    if (type === undefined || entity === undefined) {
      keep('the resolver names no type of the project (@Resolver(() => Type))');
      return;
    }
    const keys = this._keysOf(entity);
    if (keys.length === 0) {
      keep(`${type} has no resolvable @key (@Directive('@key(fields: "id")'))`);
      return;
    }
    const nested = keys.find((k) => !/^\w+(\s+\w+)*$/.test(k.trim()));
    if (nested !== undefined) {
      keep(
        `the key "${nested}" of ${type} has a nested selection; its input DTO is written by hand`,
      );
      return;
    }
    const sets = keys.map((k) => k.trim().split(/\s+/));
    const fields: { key: string; type: GraphqlType; isOptional: boolean }[] = [];
    for (const key of [...new Set(sets.flat())]) {
      const prop = entity.getProperty(key);
      const t = prop === undefined ? undefined : this._keyFieldType(prop);
      if (t === undefined) {
        keep(`the key field ${type}.${key} has no type the converter knows`);
        return;
      }
      fields.push({ key, type: t, isOptional: !sets.every((s) => s.includes(key)) });
    }
    const params = method.getParameters();
    const [param] = params;
    if (param === undefined || params.length > 1 || param.getDecorators().length > 0) {
      keep('a reference resolver takes the representation of the entity as its one parameter');
      return;
    }
    const taken = new Set(
      this._sf
        .getProject()
        .getSourceFiles()
        .flatMap((f) => f.getClasses().map((c) => c.getName() ?? '')),
    );
    const input = [`${type}Key`, `${type}Reference`, `${type}KeyInput`].find((n) => !taken.has(n));
    if (input === undefined) {
      keep(`the names ${type}Key and ${type}Reference are taken`);
      return;
    }
    const start = cls.getStart(true);
    const indent = this._edits.indentOf(start);
    const lines = [
      this._noteLine({
        kind: 'new',
        reason: 'input-dto',
        fields: {
          derived: `the key fields of ${type} (@key ${keys.map((k) => `"${k}"`).join(', ')})`,
        },
      }),
      `@Fqn(${this._fqnArg(input, true)})`,
      `class ${input} {`,
      ...fields.flatMap((f) => [
        `  @Field('${f.type.leyyo}${f.isOptional && !f.type.leyyo.endsWith('| undefined') ? ' | undefined' : ''}')`,
        `  ${f.key}${f.isOptional ? '?' : '!'}: ${f.type.ts};`,
      ]),
      '}',
      '',
      '',
    ];
    this._need(LEYYO.core, 'Fqn', 'Field', 'Input', 'Output');
    this._need(LEYYO.federation, 'GraphqlReference');
    this._edits.insert(
      this._edits.lineStartOf(start),
      lines.map((l) => (l === '' ? l : `${indent}${l}`)).join('\n'),
    );
    const out = [
      `@GraphqlReference(${keys.length === 1 ? `'${keys[0] ?? ''}'` : `[${keys.map((k) => `'${k}'`).join(', ')}]`})`,
      `@Input(${input})`,
      `@Output('${this._fqn(type)}')`,
    ];
    for (const d of method.getDecorators()) {
      if (d !== reference) {
        out.push(...this._methodDecorator(d));
      }
    }
    this._writeMethodHead(method, out, [`${param.getName()}: ${input}`], []);
    const typename = method
      .getBodyOrThrow()
      .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
      .some((p) => p.getName() === '__typename');
    if (typename) {
      this._wrap(method.getStart(), method.getEnd(), {
        kind: 'review',
        reason: 'graphql',
        fields: {
          why: `${param.getName()}.__typename is no field of ${input}: the input pipeline drops what the DTO does not declare; the type is always ${type} here`,
          was: shortText(reference.getText()),
        },
      });
    }
    this._done(method.getStart(), `${shortText(reference.getText())} → @GraphqlReference`, 'route');
  }

  /** The field sets of the resolvable keys of an entity: `@Directive('@key(...)')` or `@GraphqlKey`. */
  private _keysOf(entity: ClassDeclaration): string[] {
    const keys: string[] = [];
    for (const d of entity.getDecorators()) {
      const [arg] = d.getArguments();
      if (arg === undefined || !Node.isStringLiteral(arg)) {
        continue;
      }
      const text =
        d.getName() === 'GraphqlKey'
          ? d.getText()
          : d.getName() === 'Directive'
            ? federationOf(arg.getLiteralText())
            : undefined;
      const match = text === undefined ? null : /^@GraphqlKey\('([^']*)'(.*)\)$/s.exec(text);
      if (match !== null && !/resolvable\s*:\s*false/.test(match[2] ?? '')) {
        keys.push(match[1] ?? '');
      }
    }
    return keys;
  }

  /** The type of a key field of an entity: its `@Field` (a thunk or a converted type), else its TypeScript type. */
  private _keyFieldType(prop: PropertyDeclaration): GraphqlType | undefined {
    const ts = prop.getTypeNode()?.getText();
    for (const d of prop.getDecorators()) {
      if (d.getName() !== 'Field') {
        continue;
      }
      const [first] = d.getArguments();
      if (first !== undefined && Node.isStringLiteral(first)) {
        return ts === undefined ? undefined : { leyyo: first.getLiteralText(), ts };
      }
      const args = graphqlArgsOf(d.getArguments());
      if (args.thunk !== undefined) {
        const t = graphqlTypeOf(args.thunk, undefined, (n) => this._graphqlNamed(n));
        return t === undefined ? undefined : { leyyo: t.leyyo, ts: ts ?? t.ts };
      }
    }
    const leyyo = ts === undefined ? undefined : this._typeOf(ts);
    return leyyo === undefined || ts === undefined ? undefined : { leyyo, ts };
  }

  // ----- PubSub of NestJS (graphql-subscriptions) -----

  /** The PubSub a call is made on: a declared one by its name, an injected one as `this.x`. */
  private _pubsubCallee(
    call: Node,
  ): { readonly local?: string; readonly text: string } | undefined {
    if (!Node.isCallExpression(call)) {
      return undefined;
    }
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) {
      return undefined;
    }
    const receiver = callee.getExpression();
    if (Node.isIdentifier(receiver) && this._pubsubs.has(receiver.getText())) {
      return { local: receiver.getText(), text: receiver.getText() };
    }
    if (
      Node.isPropertyAccessExpression(receiver) &&
      receiver.getExpression().getKind() === SyntaxKind.ThisKeyword
    ) {
      const cls = call.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
      const member = receiver.getName();
      const type =
        cls?.getProperty(member)?.getTypeNode()?.getText() ??
        cls
          ?.getConstructors()[0]
          ?.getParameters()
          .find((p) => p.getName() === member)
          ?.getTypeNode()
          ?.getText();
      return isPubsubType(this._sf, type) ? { text: receiver.getText() } : undefined;
    }
    return undefined;
  }

  /**
   * `pubSub.publish('<trigger>', payload)` → `pubsubs.get().publish('<channel>', { data: payload })`
   * for a PubSub declared in the file; a publish on an injected PubSub, or of a trigger without a
   * channel, is a `manual` region naming the call to write.
   */
  private _pubsubPublishes(): void {
    const wrapped = new Set<Node>();
    for (const call of this._sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      const on = this._pubsubCallee(call);
      if (
        on === undefined ||
        !Node.isPropertyAccessExpression(callee) ||
        callee.getName() !== 'publish' ||
        this._inRegion(call.getStart())
      ) {
        continue;
      }
      const [first, payload, ...more] = call.getArguments();
      const trigger =
        first !== undefined &&
        (Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first))
          ? first.getLiteralText()
          : undefined;
      const channel =
        trigger === undefined
          ? undefined
          : (this._facts.channels.get(trigger) ?? channelOf(trigger, undefined));
      const text =
        channel === undefined || payload === undefined || more.length > 0
          ? undefined
          : `pubsubs.get().publish('${channel}', { data: ${payload.getText()} })`;
      if (on.local !== undefined && text !== undefined && trigger !== undefined) {
        this._edits.replace(call.getStart(), call.getEnd(), text);
        this._need(LEYYO.pubsub, 'pubsubs');
        this.channels.set(trigger, channel ?? '');
        this._pubsubDone.set(on.local, (this._pubsubDone.get(on.local) ?? 0) + 1);
        this._done(
          call.getStart(),
          `${on.text}.publish('${trigger}') → pubsubs.get().publish('${channel ?? ''}')`,
          'publish',
        );
        continue;
      }
      const statement =
        call.getFirstAncestor(
          (a) =>
            Node.isExpressionStatement(a) ||
            Node.isReturnStatement(a) ||
            Node.isVariableStatement(a),
        ) ?? call;
      if (wrapped.has(statement)) {
        continue;
      }
      wrapped.add(statement);
      this._wrap(statement.getStart(), statement.getEnd(), {
        kind: 'manual',
        reason: 'pubsub',
        fields: {
          problem:
            on.local === undefined
              ? `${shortText(call.getText())}: a PubSub of NestJS injected into the class`
              : `${shortText(call.getText())}: its trigger is no string literal with a channel (no subscription iterates it, and it is no <domain>.<event-name>)`,
          fix:
            text === undefined
              ? "pubsubs.get().publish('<domain>.<event-name>', { data }) of @leyyo/pubsub, on the channel the subscription reads"
              : `${text} of @leyyo/pubsub (the main connection); drop the PubSub provider and its injection`,
        },
      });
    }
  }

  /**
   * The declarations of the PubSubs of the file: deleted when every use converted, else a `manual`
   * region (the subscriptions and publishes left still use it).
   */
  private _pubsubDeclarations(): void {
    const done = new Set<Node>();
    for (const [name, statement] of this._pubsubs) {
      if (done.has(statement)) {
        continue;
      }
      done.add(statement);
      const names = [...this._pubsubs].filter(([, s]) => s === statement).map(([n]) => n);
      const isDone = names.every((n) => {
        const uses = this._sf
          .getDescendantsOfKind(SyntaxKind.Identifier)
          .filter(
            (id) =>
              id.getText() === n &&
              id.getFirstAncestorByKind(SyntaxKind.VariableStatement) !== statement,
          ).length;
        return uses > 0 && (this._pubsubDone.get(n) ?? 0) === uses;
      });
      if (isDone) {
        this._edits.remove(statement.getStart(true), statement.getEnd());
        this._done(
          statement.getStart(),
          `${name}: the PubSub of NestJS → pubsubs.get()`,
          'statement',
        );
        continue;
      }
      this._wrap(statement.getStart(), statement.getEnd(), {
        kind: 'manual',
        reason: 'pubsub',
        fields: {
          problem: `${shortText(statement.getText())}: a PubSub of NestJS that code the converter left still uses`,
          fix: 'pubsubs.get() of @leyyo/pubsub (the main connection): publish(channel, { data }), and iterate(channel, { signal }) in a subscription; delete it once nothing uses it',
        },
      });
    }
  }

  /**
   * `registerEnumType(Status, { name })` → `defineEnum(Status, fqn)`, with a `contract` region when
   * the GraphQL names of its values change (NestJS publishes the keys, Leyyo the values);
   * `createUnionType({ name, types })` → a type of its members and `graphqlUnions.name(...)`.
   * Whether the statement converted.
   */
  private _graphqlStatement(s: Node, name: string): boolean {
    const call = s
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((c) => c.getExpression().getText() === name);
    const [first, second] = call?.getArguments() ?? [];
    if (call === undefined || first === undefined) {
      return false;
    }
    const indent = this._edits.indentOf(s.getStart());
    if (name === 'registerEnumType') {
      const enumName = first.getText();
      const decl = this._sf
        .getProject()
        .getSourceFiles()
        .map((f) => f.getEnum(enumName))
        .find((e) => e !== undefined);
      if (decl === undefined) {
        return false;
      }
      const changed: string[] = [];
      for (const m of decl.getMembers()) {
        const value = m.getInitializer();
        const graphqlName =
          value !== undefined && Node.isStringLiteral(value)
            ? graphqlEnumName(value.getLiteralText())
            : undefined;
        if (graphqlName !== m.getName()) {
          changed.push(
            `${m.getName()} → ${graphqlName ?? `(${value?.getText() ?? 'no value'}: no name)`}`,
          );
        }
      }
      this._definedEnums.add(enumName);
      this._need(LEYYO.core, 'defineEnum');
      const line = `defineEnum(${enumName}, ${this._fqnArg(enumName)});`;
      const named =
        second !== undefined && Node.isObjectLiteralExpression(second)
          ? second.getProperty('name')
          : undefined;
      const odd =
        named !== undefined &&
        Node.isPropertyAssignment(named) &&
        named.getInitializer()?.getText().slice(1, -1) !== enumName;
      const lines =
        changed.length === 0 && !odd
          ? [line]
          : this._region(
              {
                kind: 'contract',
                reason: 'graphql-schema',
                fields: {
                  clients: `${odd ? `the enum is published as ${enumName}; ` : ''}${changed.length === 0 ? '' : `the GraphQL names of ${enumName} change, NestJS published its keys, Leyyo its values: ${changed.join(', ')}`}`,
                  was: shortText(s.getText()),
                },
              },
              [line],
            );
      this._edits.replace(s.getStart(), s.getEnd(), lines.join(`\n${indent}`));
      this._done(s.getStart(), `registerEnumType(${enumName}) → defineEnum`, 'statement');
      return true;
    }
    // createUnionType
    const decl = call.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
    const members = decl === undefined ? undefined : this._facts.unions.get(decl.getName());
    if (decl === undefined || members === undefined || !Node.isObjectLiteralExpression(first)) {
      return false;
    }
    const unionName = decl.getName();
    const isExported = s.getText().startsWith('export ');
    this._need(LEYYO.graphql, 'graphqlUnions');
    const lines = [
      `${isExported ? 'export ' : ''}type ${unionName} = ${members.join(' | ')};`,
      `graphqlUnions.name('${unionName}', [${members.join(', ')}]);`,
    ];
    const hasResolve = first.getProperty('resolveType') !== undefined;
    const text = hasResolve
      ? this._region(
          {
            kind: 'review',
            reason: 'graphql-schema',
            fields: {
              why: 'Leyyo tells the members of a union apart by their class (a resolver answers instances) or by __typename (variants.define); resolveType is gone',
              was: shortText(s.getText()),
            },
          },
          lines,
        )
      : lines;
    this._edits.replace(s.getStart(), s.getEnd(), text.join(`\n${indent}`));
    this._done(s.getStart(), `createUnionType(${unionName}) → graphqlUnions.name`, 'statement');
    return true;
  }

  // ----- tokens -----

  /** The constants used as keys of providers, declared again as typed tokens. */
  private _tokenDeclarations(): void {
    for (const v of this._sf.getVariableDeclarations()) {
      const fact = this._facts.idTokens.get(v.getName());
      const init = v.getInitializer();
      if (
        fact === undefined ||
        init === undefined ||
        init.getText().startsWith('token<') ||
        this._inRegion(v.getStart())
      ) {
        continue;
      }
      const hasNamespace = this._facts.prefix !== undefined;
      if (hasNamespace) {
        this._needLocal(projectLayout.namespaceIn(this._root()), 'FQN');
      }
      this._edits.replace(
        init.getStart(),
        init.getEnd(),
        `token<${fact.type}>(${tokenFqnArg(fact, hasNamespace)})`,
      );
      this._need(LEYYO.core, 'token');
      this._done(v.getStart(), `${shortText(v.getText())} → a typed token`, 'token');
    }
  }

  // ----- enums -----

  /** Registers the enums of the file that `@IsEnum` names with `defineEnum` (a `new` note). */
  private _enums(): void {
    const text = this._sf.getFullText();
    for (const e of this._sf.getEnums()) {
      const name = e.getName();
      if (
        this._definedEnums.has(name) ||
        !this._facts.usedEnums.has(name) ||
        text.includes(`defineEnum(${name}`) ||
        this._inRegion(e.getStart())
      ) {
        continue;
      }
      const note = this._noteLine({
        kind: 'new',
        reason: 'enum-registration',
        fields: { why: `@IsEnum named it; Leyyo casts and checks ${name} by its registration` },
      });
      this._edits.insert(e.getEnd(), `\n${note}\ndefineEnum(${name}, ${this._fqnArg(name)});`);
      this._need(LEYYO.core, 'defineEnum');
    }
  }

  // ----- exceptions -----

  /** Renames the exceptions of NestJS to the errors of `@leyyo/core`, wherever they are used. */
  private _exceptions(): void {
    for (const id of this._sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
      const nest = this._nest(id.getText());
      if (
        nest === undefined ||
        id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) !== undefined ||
        this._inRegion(id.getStart())
      ) {
        continue;
      }
      const parent = id.getParent();
      const isNew = Node.isNewExpression(parent) && parent.getExpression() === id;
      if (nest.name === 'HttpException') {
        if (isNew) {
          this._httpException(parent);
        }
        continue;
      }
      const mapped = EXCEPTIONS[nest.name];
      if (mapped === undefined) {
        continue;
      }
      if (!this._edits.replace(id.getStart(), id.getEnd(), mapped)) {
        continue;
      }
      this._need(LEYYO.core, mapped);
      if (isNew) {
        const args = parent.getArguments();
        const statement = id.getFirstAncestor((a) => Node.isStatement(a)) ?? id;
        if (args.length > 1) {
          this._wrap(statement.getStart(), statement.getEnd(), {
            kind: 'review',
            reason: 'exception-options',
            fields: {
              why: `the second argument of ${mapped} is the params of the error; cause, description and errorCode of NestJS are no params`,
              was: parent.getText(),
            },
          });
        } else if (args[0] !== undefined && Node.isObjectLiteralExpression(args[0])) {
          this._wrap(statement.getStart(), statement.getEnd(), {
            kind: 'contract',
            reason: 'exception-body',
            fields: {
              clients: `the answer body was this object; Leyyo answers the error's name and its params`,
              was: parent.getText(),
            },
          });
        }
      }
      this._done(id.getStart(), `${nest.name} → ${mapped}`, 'error');
    }
  }

  private _httpException(node: Node): void {
    if (!Node.isNewExpression(node)) {
      return;
    }
    const [message, status] = node.getArguments();
    const statement = node.getFirstAncestor((a) => Node.isStatement(a)) ?? node;
    const key = status?.getText().split('.').at(-1) ?? '';
    const mapped = STATUS_ERRORS[key];
    if (mapped === undefined || message === undefined) {
      this._wrap(statement.getStart(), statement.getEnd(), {
        kind: 'manual',
        reason: 'http-exception',
        fields: {
          problem: `${shortText(node.getText())}: a status the converter cannot read`,
          fix: 'the error class of its status (NotFoundError, ...) of @leyyo/core, or an own one (leyyo generate error <Name>)',
        },
      });
      this._kept.add('HttpException');
      this._kept.add('HttpStatus');
      return;
    }
    if (
      this._edits.replace(node.getStart(), node.getEnd(), `new ${mapped}(${message.getText()})`)
    ) {
      this._need(LEYYO.core, mapped);
      this._done(node.getStart(), `HttpException(${key}) → ${mapped}`, 'error');
    }
  }

  // ----- the entry point -----

  /** The item of a statement of the entry point the converter does not convert. */
  private _entryFlag(method: string | undefined, text: string): Flag {
    const problem = `${shortText(text)} sets up the NestJS application, which is gone`;
    const manual = (reason: ConvertReason, fix: string): Flag => ({
      kind: 'manual',
      reason,
      fields: { problem, fix },
    });
    if (/\b(?:SwaggerModule|DocumentBuilder)\b/.test(text)) {
      return manual(
        'swagger',
        '@leyyo/doc writes the API document from the routes (leyyo openapi)',
      );
    }
    switch (method ?? '') {
      case 'useGlobalGuards':
        return manual('guard', `${PIPELINE_FACES['CanActivate']?.fix ?? ''}. ${APP_GUARD_OPEN}`);
      case 'useGlobalFilters':
        return manual('exception-filter', PIPELINE_FACES['ExceptionFilter']?.fix ?? '');
      case 'useGlobalInterceptors':
        return manual('interceptor', PIPELINE_FACES['NestInterceptor']?.fix ?? '');
      case 'useGlobalPipes':
        return manual('pipe', PIPELINE_FACES['PipeTransform']?.fix ?? '');
      case 'use':
        return manual('middleware', PIPELINE_FACES['NestMiddleware']?.fix ?? '');
      case 'enableCors':
        return manual(
          'cors-options',
          'the cors option of the HTTP server: .http({ cors: { origins: [...] } })',
        );
      case 'enableVersioning':
        return manual('app-setup', '@Version of @leyyo/common-http on the routes');
      case 'connectMicroservice':
      case 'startAllMicroservices':
        return manual('microservice', 'a broker host of leyyo/broker-mono, attached at the start');
      case 'setGlobalPrefix':
        return manual(
          'app-setup',
          "the contextPath of the HTTP server: .http({ contextPath: '...' })",
        );
      default:
        return {
          kind: 'unknown',
          reason: 'unknown-setup',
          fields: {
            problem: `${shortText(text)}: a statement of the start the converter does not know`,
          },
        };
    }
  }

  /**
   * `app.useGlobalPipes(new ValidationPipe({ ... }))`: Leyyo casts and validates every input and
   * drops the fields a DTO does not declare, so `whitelist` and `transform` are redundant;
   * `forbidNonWhitelisted` becomes `INPUT_EXTRA=reject`, written as code in a `review` region (to
   * move to the environment); other options are a `review` note.
   */
  private _validationPipe(text: string, arg: string, file = this._rel): string[] {
    // Options that are no object literal of true/false values (a variable, a factory) are not
    // known, so the pipe is no plain redundancy.
    const inner = /^new\s+ValidationPipe\(([\s\S]*)\)$/.exec(arg)?.[1]?.trim() ?? '';
    const isObject = /^\{[\s\S]*\}$/.test(inner);
    const pairs = (isObject ? inner : '')
      .replace(/^\{|\}$/g, '')
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p !== '')
      .map((p) => /^(\w+)\s*:\s*(true|false)$/.exec(p));
    const known = new Set(['whitelist', 'transform', 'forbidNonWhitelisted']);
    const isPlain =
      (inner === '' || isObject) &&
      pairs.every((p) => p !== null && known.has(p[1] ?? '')) &&
      !pairs.some((p) => p?.[1] === 'whitelist' && p[2] === 'false');
    if (!isPlain) {
      return [
        this._noteLine(
          {
            kind: 'review',
            reason: 'validation-options',
            fields: {
              why: 'every @Input is cast and validated by its @Field and rules, and the fields a DTO does not declare are dropped (INPUT_EXTRA=strip; reject or allow per DTO with @Dto({ extra })); the other options of the pipe have no switch',
              was: text,
            },
          },
          file,
        ),
      ];
    }
    const isReject = pairs.some((p) => p?.[1] === 'forbidNonWhitelisted' && p[2] === 'true');
    if (!isReject) {
      return [
        this._noteLine(
          {
            kind: 'redundant',
            reason: 'validation-pipe',
            fields: {
              was: text,
              why: 'every @Input is cast and validated by its @Field and rules; the fields a DTO does not declare are dropped',
            },
          },
          file,
        ),
      ];
    }
    return this._region(
      {
        kind: 'review',
        reason: 'validation-options',
        fields: {
          why: 'forbidNonWhitelisted is INPUT_EXTRA=reject of InputConfig (an input with a field its DTO does not declare fails); set it in the environment of every deploy and remove this line, or keep it here',
          was: text,
        },
      },
      ["process.env['INPUT_EXTRA'] ??= 'reject';"],
      file,
    );
  }

  /**
   * The classes of `app.useGlobalGuards(new A(), new B())` when every one became Leyyo middleware
   * of the kind; `undefined` otherwise.
   */
  private _globalMiddleware(args: string, kind: PipelineKind): string[] | undefined {
    const names = args.split(',').map((a) => /^new\s+(\w+)\(\s*\)$/.exec(a.trim())?.[1]);
    return names.length > 0 &&
      names.every((n) => n !== undefined && this._facts.pipeline.get(n) === kind)
      ? (names as string[])
      : undefined;
  }

  /**
   * What the entry point holds besides its imports and the function that starts NestJS: the other
   * statements, the calls of that function that do more than call it (`bootstrap().catch(...)`),
   * and its name. Without such a function every statement is one of the start.
   */
  private _besidesBootstrap(
    create: Node | undefined,
    bootstrap: Node | undefined,
  ): {
    readonly statements: readonly Node[];
    readonly calls: readonly Node[];
    readonly name: string | undefined;
  } {
    const others = this._sf.getStatements().filter((s) => !Node.isImportDeclaration(s));
    if (create === undefined || bootstrap === undefined) {
      return { statements: others, calls: [], name: undefined };
    }
    const name = Node.isFunctionDeclaration(bootstrap)
      ? bootstrap.getName()
      : bootstrap.getParentIfKind(SyntaxKind.VariableDeclaration)?.getName();
    const statements: Node[] = [];
    const calls: Node[] = [];
    for (const s of others) {
      const isHome = s === bootstrap || s.getDescendants().includes(bootstrap);
      if (isHome && !Node.isExpressionStatement(s)) {
        // Other variables of the same statement (`const a = 1, bootstrap = ...`) are rare: kept.
        if (Node.isVariableStatement(s) && s.getDeclarations().length > 1) {
          statements.push(s);
        }
        continue;
      }
      const start = Node.isExpressionStatement(s) ? startOf(s.getExpression()) : undefined;
      if (start === undefined || !(isHome || start.target.getText() === name)) {
        statements.push(s);
      } else if (!start.isPlain) {
        calls.push(s);
      }
    }
    return { statements, calls, name };
  }

  /**
   * An item for every option of `NestFactory.create(AppModule, ...)`, which is gone; whether
   * `cors: true` opened the server to every origin.
   */
  private _createOptions(create: CallExpression | undefined, body: string[]): boolean {
    let isAllCors = false;
    const manual = (reason: ConvertReason, text: string, fix: string): void => {
      body.push(
        ...this._region(
          {
            kind: 'manual',
            reason,
            fields: {
              problem: `${shortText(text)}: an option of NestFactory.create, which is gone`,
              fix,
            },
          },
          [],
        ),
      );
    };
    for (const arg of create?.getArguments().slice(1) ?? []) {
      if (!Node.isObjectLiteralExpression(arg)) {
        manual('app-setup', arg.getText(), OPTION_FIX);
        continue;
      }
      for (const property of arg.getProperties()) {
        const text = property.getText();
        if (/^cors\s*:\s*true$/.test(text)) {
          isAllCors = true;
          this._done(property.getStart(), `${text} → cors: { origins: '*' }`, 'statement');
        } else if (/^cors\s*:\s*false$/.test(text)) {
          this._done(property.getStart(), `${text} → no cors`, 'statement');
        } else if (/^cors\b/.test(text)) {
          manual(
            'cors-options',
            text,
            'the cors option of the HTTP server: .http({ cors: { origins: [...] } })',
          );
        } else {
          manual('app-setup', text, OPTION_FIX);
        }
      }
    }
    return isAllCors;
  }

  /** Writes the entry point (`main.ts`) of the application anew: the side effects and the start. */
  private _entry(): string {
    const create = this._sf
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((c) => c.getExpression().getText() === 'NestFactory.create');
    const moduleName = create?.getArguments()[0]?.getText();
    const moduleImport = this._sf
      .getImportDeclarations()
      .find((d) => d.getNamedImports().some((n) => n.getName() === moduleName));
    const body: string[] = [];
    let port = '3000';
    let contextPath: string | undefined;
    let cors: string | undefined;
    const app = create?.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getName() ?? 'app';
    const bootstrap = create?.getFirstAncestor(
      (a) =>
        Node.isFunctionDeclaration(a) || Node.isArrowFunction(a) || Node.isFunctionExpression(a),
    );
    const inner =
      bootstrap !== undefined &&
      (Node.isFunctionDeclaration(bootstrap) ||
        Node.isFunctionExpression(bootstrap) ||
        Node.isArrowFunction(bootstrap))
        ? (bootstrap.getBody()?.getChildrenOfKind(SyntaxKind.SyntaxList)[0]?.getChildren() ?? [])
        : [];
    const outer = this._besidesBootstrap(create, bootstrap);
    const statements: readonly Node[] = [...outer.statements, ...inner];
    const keep = (flag: Flag, text: string): void => {
      body.push(...this._region(flag, [text]));
    };
    const loggers = new Set<string>();
    let isRootLogger = false;
    const coreNames = new Set<string>(['lifecycle']);
    let host: string | undefined;
    const isAllCors = this._createOptions(create, body);
    if (isAllCors) {
      cors = "{ origins: '*' }";
    }
    for (const s of statements) {
      const text = s.getText();
      if (create !== undefined && s.getDescendants().includes(create)) {
        if (!isPlainCreate(s, create)) {
          keep(this._entryFlag(undefined, text), text);
          this._keepNode(s);
        }
        continue;
      }
      if (outer.statements.includes(s) && usesName(s, outer.name)) {
        keep(this._entryFlag(undefined, text), text);
        this._keepNode(s);
        continue;
      }
      const made = /^(?:const|let)\s+(\w+)\s*=\s*new\s+(\w+)\([^)]*\);?$/.exec(text);
      if (made?.[1] !== undefined && this._nest(made[2] ?? '')?.name === 'Logger') {
        loggers.add(made[1]);
        isRootLogger = true;
        body.push(`const ${made[1]} = rootLogger.named('${this._fqn('Main')}');`);
        this._done(s.getStart(), `${shortText(text)} → logger.named`, 'logger');
        continue;
      }
      const logCall = /^(\w+)\.(\w+)\(([\s\S]*)\);?$/.exec(text);
      const owner = logCall?.[1] ?? '';
      if (logCall !== null && (loggers.has(owner) || this._nest(owner)?.name === 'Logger')) {
        const method = LOG_METHODS[logCall[2] ?? ''];
        const target = loggers.has(owner) ? owner : 'rootLogger';
        isRootLogger ||= target === 'rootLogger';
        if (method === undefined) {
          keep(
            {
              kind: 'manual',
              reason: 'nest-logger',
              fields: {
                problem: `${shortText(text)}: a method of the Logger of NestJS`,
                fix: 'logger.named(fqn) of @leyyo/core: trace, debug, info, warn, error, fatal',
              },
            },
            text,
          );
          this._keepNode(s);
          continue;
        }
        const line = `${target}.${method}(${logCall[3] ?? ''});`;
        this._done(s.getStart(), `${shortText(text)} → ${target}.${method}`, 'logger');
        if (/^\s*(['"])[^'"]*\1\s*$/.test(logCall[3] ?? '')) {
          body.push(line);
        } else {
          body.push(
            ...this._region(
              {
                kind: 'review',
                reason: 'log-message',
                fields: {
                  why: "a Leyyo log message is a fixed sentence, the variable parts go in the fields (log.info('listening', { port })); NestJS took a context there",
                  was: shortText(text),
                },
              },
              [line],
            ),
          );
        }
        continue;
      }
      const call = new RegExp(`^(?:await\\s+)?${app}\\.(\\w+)\\(([\\s\\S]*)\\);?$`).exec(text);
      const method = call?.[1];
      const arg = call?.[2]?.trim() ?? '';
      // `useGlobalPipes(new ValidationPipe(), new SanitizePipe())`: the redundant pipe or
      // interceptor is only dropped when it stands alone; with others the statement stays.
      const argCount =
        s.getFirstDescendantByKind(SyntaxKind.CallExpression)?.getArguments().length ?? 0;
      if (method === 'listen') {
        const [at, ...others] =
          s.getFirstDescendantByKind(SyntaxKind.CallExpression)?.getArguments() ?? [];
        const given = at?.getText() ?? port;
        port = /^\d+$/.test(given) ? given : `Number(${given})`;
        for (const other of others) {
          if (host === undefined && Node.isStringLiteral(other)) {
            host = other.getText();
            continue;
          }
          body.push(
            ...this._region(
              {
                kind: 'manual',
                reason: 'app-setup',
                fields: {
                  problem: `${shortText(other.getText())}: an argument of listen the converter does not take over`,
                  fix: 'an address goes into the host of .http({ host }); what a callback did goes after await lifecycle.start()',
                },
              },
              [],
            ),
          );
        }
        this._done(s.getStart(), `${shortText(text)} → .http({ port })`, 'statement');
      } else if (method === 'setGlobalPrefix' && /^['"][^'"]*['"]$/.test(arg)) {
        contextPath = arg.slice(1, -1).replace(/^\/+/, '');
        this._done(s.getStart(), `${shortText(text)} → contextPath`, 'statement');
      } else if (method === 'enableCors' && arg === '') {
        cors = "{ origins: '*' }";
        this._done(s.getStart(), `${shortText(text)} → cors: { origins: '*' }`, 'statement');
      } else if (
        method === 'useGlobalPipes' &&
        argCount === 1 &&
        /^new\s+ValidationPipe\(/.test(arg)
      ) {
        body.push(...this._validationPipe(text, arg));
      } else if (
        method === 'useGlobalInterceptors' &&
        argCount === 1 &&
        /^new\s+ClassSerializerInterceptor\(/.test(arg)
      ) {
        const isPlain = /^new\s+ClassSerializerInterceptor\([^,]*\)$/.test(arg);
        body.push(
          this._noteLine(
            isPlain
              ? {
                  kind: 'redundant',
                  reason: 'serializer-interceptor',
                  fields: {
                    was: text,
                    why: '@Output writes the fields of the output DTO; @Exclude and @Expose of @leyyo/core',
                  },
                }
              : {
                  kind: 'review',
                  reason: 'serializer-options',
                  fields: {
                    why: '@Output writes the fields of the output DTO; groups and the other options of the serializer have no switch',
                    was: text,
                  },
                },
          ),
        );
      } else if (
        (method === 'useGlobalGuards' || method === 'useGlobalInterceptors') &&
        this._globalMiddleware(arg, method === 'useGlobalGuards' ? 'check' : 'interceptor') !==
          undefined
      ) {
        const names =
          this._globalMiddleware(arg, method === 'useGlobalGuards' ? 'check' : 'interceptor') ?? [];
        for (const n of names) {
          body.push(`pipeline.use(registry.get(${n}));`);
        }
        coreNames.add('pipeline');
        coreNames.add('registry');
        this._done(s.getStart(), `${shortText(text)} → pipeline.use`, 'statement');
      } else if (method === 'enableShutdownHooks') {
        body.push(
          this._noteLine({
            kind: 'redundant',
            reason: 'shutdown-hooks',
            fields: { was: text, why: 'the lifecycle always handles the signals' },
          }),
        );
      } else if (
        method !== undefined ||
        /\bLogger\b|\bapp\b/.test(text) ||
        usesName(s, app) ||
        s
          .getDescendantsOfKind(SyntaxKind.Identifier)
          .some((i) => this._nest(i.getText()) !== undefined)
      ) {
        if (/\bLogger\b/.test(text) && method === undefined) {
          keep(
            {
              kind: 'manual',
              reason: 'nest-logger',
              fields: {
                problem: 'the Logger of NestJS',
                fix: 'logger.named(fqn) of @leyyo/core (log → info, verbose → debug)',
              },
            },
            text,
          );
        } else {
          keep(this._entryFlag(method, text), text);
        }
        this._keepNode(s);
      } else {
        // A statement of the application's own (`const port = ...`) stays, with its comments.
        body.push(
          [
            ...s
              .getLeadingCommentRanges()
              .map((c) => c.getText())
              .filter((c) => !c.includes('leyyo-convert#')),
            text,
          ].join('\n'),
        );
      }
    }
    if (create === undefined) {
      body.push(
        ...this._region(
          {
            kind: 'unknown',
            reason: 'unknown-setup',
            fields: { problem: 'NestFactory without create(...)' },
          },
          [],
        ),
      );
    }
    const imports = this._sf
      .getImportDeclarations()
      .filter((d) => d !== moduleImport)
      .map((d) => {
        if (!isNestModule(d.getModuleSpecifierValue())) {
          return d.getText();
        }
        // Only what a statement that stays in its region still reads.
        const names = d
          .getNamedImports()
          .filter((n) => this._kept.has(n.getAliasNode()?.getText() ?? n.getName()))
          .map((n) => n.getText());
        return names.length === 0
          ? ''
          : `import { ${names.join(', ')} } from '${d.getModuleSpecifierValue()}';`;
      })
      .filter((t) => t !== '');
    const blocks = [
      ...new Set(
        this._facts.moduleBlocks.flatMap((b) => [
          ...b.notes,
          ...b.targets.map((t) => `import '${this._specOf(t)}';`),
        ]),
      ),
    ];
    const named = new Map<string, Set<string>>();
    for (const i of this._facts.moduleBlocks.flatMap((b) => b.imports)) {
      const set = named.get(i.target) ?? new Set<string>();
      i.names.forEach((n) => set.add(n));
      named.set(i.target, set);
    }
    for (const [target, names] of named) {
      blocks.push(
        `import { ${[...names].sort((a, b) => a.localeCompare(b, 'en')).join(', ')} } from '${this._specOf(target)}';`,
      );
    }
    const moduleStatements = this._facts.moduleBlocks.flatMap((b) => b.statements);
    for (const n of ['container', 'pipeline', 'registry']) {
      if (moduleStatements.some((s) => new RegExp(`\\b${n}\\.`).test(s))) {
        coreNames.add(n);
      }
    }
    const options = [
      `port: ${port}`,
      ...(host === undefined ? [] : [`host: ${host}`]),
      ...(contextPath === undefined ? [] : [`contextPath: '${contextPath}'`]),
      ...(cors === undefined ? [] : [`cors: ${cors}`]),
    ];
    const lines = [
      '// The entry point: imports the application for its side effects (its controllers and services',
      '// join the container on import), attaches the HTTP server and starts the lifecycle.',
      ...imports,
      ...(this._facts.moduleBlocks.length === 0 && moduleImport !== undefined
        ? [`import '${moduleImport.getModuleSpecifierValue()}';`]
        : blocks),
      `import { ${[...coreNames, ...(isRootLogger ? ['logger as rootLogger'] : [])].sort((a, b) => a.localeCompare(b, 'en')).join(', ')} } from '@leyyo/core';`,
      "import { NodeHttpProvider } from '@leyyo/server-node';",
      '',
      ...moduleStatements,
      ...body,
      ...outer.calls.map((c) =>
        this._noteLine({
          kind: 'review',
          reason: 'app-setup',
          fields: {
            why: 'a start that fails rejects await lifecycle.start() below, which ends the process with code 1; what else the handler of the start did goes around it',
            was: shortText(c.getText()),
          },
        }),
      ),
      this._noteLine({
        kind: 'contract',
        reason: 'error-body',
        fields: {
          clients:
            "an error answers Leyyo's body (the error's name and its params), not NestJS's { statusCode, message, error }; the statuses stay, except an input that fails its validation: 422 Unprocessable Content, where the ValidationPipe of NestJS answered 400 Bad Request",
        },
      }),
      `NodeHttpProvider.create().http({ ${options.join(', ')} }).attach();`,
      'await lifecycle.start();',
      '',
    ];
    this._done(
      create?.getStart() ?? 0,
      'entry point → lifecycle.start() with the NodeHttpProvider',
      'statement',
    );
    this._need(LEYYO.core, 'lifecycle');
    this._need(LEYYO.serverNode, 'NodeHttpProvider');
    return this._finish(lines.join('\n'));
  }

  /** The import specifier of an absolute file (without extension) from this file. */
  private _specOf(target: string): string {
    if (!path.isAbsolute(target)) {
      return target;
    }
    let spec = path
      .relative(path.dirname(this._sf.getFilePath()), target)
      .split(path.sep)
      .join('/');
    if (!spec.startsWith('.')) {
      spec = `./${spec}`;
    }
    const project = this._sf.getProject();
    if (project.getSourceFile(`${target}.ts`) !== undefined || fs.existsSync(`${target}.ts`)) {
      return `${spec}.ts`;
    }
    return spec;
  }

  /** A path relative to the project, from the folder of `this._rel`. */
  private _relOf(file: string): string {
    const root = this._sf.getFilePath().slice(0, -this._rel.length);
    return path.relative(root, file).split(path.sep).join('/');
  }

  // ----- imports -----

  /** Fixes the imports of the converted text: drops what NestJS left, adds what Leyyo needs. */
  private _finish(text: string): string {
    this._sf.replaceWithText(text);
    const used = new Set<string>();
    for (const id of this._sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) === undefined) {
        used.add(id.getText());
      }
    }
    // A Leyyo name written with the text of a NestJS one (`@Get()`, `@MinLength(3)`) takes its place.
    for (const names of this.needs.values()) {
      for (const n of names) {
        if (this._nest(n) !== undefined) {
          this._rebound.add(n);
        }
      }
    }
    const clashes: string[] = [];
    for (const name of this._rebound) {
      if (this._kept.has(name) && used.has(name)) {
        clashes.push(name);
      }
    }
    for (const decl of [...this._sf.getImportDeclarations()]) {
      const spec = decl.getModuleSpecifierValue();
      if (spec === 'reflect-metadata') {
        decl.remove();
        continue;
      }
      if (FRAMEWORK_TYPES.has(spec)) {
        // The types of rxjs and Express a converted pipeline class no longer uses.
        for (const named of decl.getNamedImports()) {
          if (!used.has(named.getAliasNode()?.getText() ?? named.getName())) {
            named.remove();
          }
        }
        if (decl.getNamedImports().length === 0 && decl.getDefaultImport() === undefined) {
          decl.remove();
        }
        continue;
      }
      if (isNestModule(spec)) {
        for (const named of decl.getNamedImports()) {
          const local = named.getAliasNode()?.getText() ?? named.getName();
          if (!used.has(local) || (this._rebound.has(local) && !this._kept.has(local))) {
            named.remove();
          }
        }
        const left = decl.getNamedImports();
        if (
          left.length === 0 &&
          decl.getDefaultImport() === undefined &&
          decl.getNamespaceImport() === undefined
        ) {
          decl.remove();
        } else if (left.length > 0 && decl.getDefaultImport() === undefined) {
          // What is left for the regions, on one line.
          const names = left.map((n) => n.getText()).join(', ');
          decl.replaceWithText(
            `import ${decl.isTypeOnly() ? 'type ' : ''}{ ${names} } from '${spec}';`,
          );
        }
        continue;
      }
      let named = decl.getNamedImports();
      if (spec.startsWith('.') && named.length > 0) {
        // A union of createUnionType that only a type thunk named.
        for (const n of named) {
          const local = n.getAliasNode()?.getText() ?? n.getName();
          if (this._facts.unions.has(n.getName()) && !used.has(local)) {
            n.remove();
          }
        }
        named = decl.getNamedImports();
        if (named.length === 0 && decl.getDefaultImport() === undefined) {
          decl.remove();
          continue;
        }
      }
      const defaultName = decl.getDefaultImport()?.getText();
      if (
        defaultName !== undefined &&
        spec.startsWith('.') &&
        named.length === 0 &&
        !used.has(defaultName) &&
        this._facts.config.registered.has(defaultName)
      ) {
        // The registerAs result is a section now, imported by its class name.
        decl.remove();
        continue;
      }
      if (
        this._isModuleFile &&
        this._facts.entry === undefined &&
        spec.startsWith('.') &&
        named.length > 0 &&
        decl.getDefaultImport() === undefined &&
        named.every((n) => !used.has(n.getAliasNode()?.getText() ?? n.getName()))
      ) {
        decl.replaceWithText(`import '${spec}';`);
      } else if (
        this._isModuleFile &&
        named.length > 0 &&
        decl.getDefaultImport() === undefined &&
        named.every((n) => !used.has(n.getAliasNode()?.getText() ?? n.getName()))
      ) {
        // Its classes moved to the entry point.
        decl.remove();
      }
    }
    for (const [module, names] of this.needs) {
      const wanted = [...names].filter((n) => used.has(n)).sort((a, b) => a.localeCompare(b, 'en'));
      if (wanted.length === 0) {
        continue;
      }
      const existing = this._sf
        .getImportDeclarations()
        .find((d) => d.getModuleSpecifierValue() === module && !d.isTypeOnly());
      if (existing === undefined) {
        this._sf.addImportDeclaration({ moduleSpecifier: module, namedImports: wanted });
      } else {
        const have = new Set(existing.getNamedImports().map((n) => n.getName()));
        existing.addNamedImports(wanted.filter((n) => !have.has(n)));
      }
    }
    for (const [file, names] of this._localNeeds) {
      const wanted = [...names].filter((n) => used.has(n)).sort((a, b) => a.localeCompare(b, 'en'));
      if (wanted.length === 0 || file === this._sf.getFilePath()) {
        continue;
      }
      let spec = path
        .relative(path.dirname(this._sf.getFilePath()), file)
        .split(path.sep)
        .join('/');
      if (!spec.startsWith('.')) {
        spec = `./${spec}`;
      }
      const existing = this._sf.getImportDeclaration((d) => d.getModuleSpecifierValue() === spec);
      if (existing === undefined) {
        this._sf.addImportDeclaration({ moduleSpecifier: spec, namedImports: wanted });
      } else {
        const have = new Set(existing.getNamedImports().map((n) => n.getName()));
        existing.addNamedImports(wanted.filter((n) => !have.has(n)));
      }
    }
    this._extensions();
    for (const r of requestHeaders.rename(this._sf, this._rel)) {
      this._changes.push({ line: r.line, what: r.what, unit: 'header' });
    }
    // Removed classes leave blank lines behind; at most one in a row, one newline at the end.
    let out = `${this._sf
      .getFullText()
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd()}\n`;
    const top: string[] = [];
    const moved = this._facts.moves.get(this._sf.getFilePath());
    if (moved !== undefined && !out.includes(`> from: ${moved.from}`)) {
      top.push(
        this._noteLine({
          kind: 'moved',
          reason: moved.reason ?? 'exception-file',
          fields: { from: moved.from, ...(moved.was === undefined ? {} : { was: moved.was }) },
        }),
      );
    }
    if (this._changes.length > 0) {
      // A file an earlier run changed keeps one note: its id, its counts and the new ones.
      const earlier = /^\/\/ leyyo-convert#(\d+):replaced > \d+ changes?: ([^\n]*)\n/m.exec(out);
      const units = new Map<string, number>();
      let total = this._changes.length;
      let item: DraftItem;
      if (earlier === null) {
        item = this._item('replaced', undefined, {});
      } else {
        out = out.replace(earlier[0], '');
        item = {
          id: Number(earlier[1]),
          kind: 'replaced',
          reason: undefined,
          file: this._rel,
          fields: {},
        };
        this.items.push(item);
        for (const [, count, unit] of (earlier[2] ?? '').matchAll(/(\d+) (\w+)/g)) {
          const word = unit ?? '';
          // The units were written in the plural only for a count above one (`plural`).
          const one =
            Number(count) === 1
              ? word
              : word.endsWith('ses')
                ? word.slice(0, -2)
                : word.replace(/s$/, '');
          units.set(one, (units.get(one) ?? 0) + Number(count));
          total += Number(count);
        }
      }
      for (const c of this._changes) {
        units.set(c.unit, (units.get(c.unit) ?? 0) + 1);
      }
      item.summary = `${String(total)} ${plural('change', total)}: ${[...units]
        .sort(([, a], [, b]) => b - a)
        .map(([u, n]) => `${String(n)} ${plural(u, n)}`)
        .join(', ')}`;
      item.changes = this._changes.map((c) => `${String(c.line)}: ${c.what}`);
      top.push(convertMarkers.note(item.id, 'replaced', undefined, {}, item.summary));
    }
    for (const name of clashes) {
      top.push(
        ...this._region(
          {
            kind: 'manual',
            reason: 'name-clash',
            fields: {
              problem: `${name} is used both as the NestJS and as the Leyyo name in this file`,
              fix: 'finish the regions that keep the NestJS one first, then import the Leyyo one',
            },
          },
          [],
        ),
      );
    }
    if (top.length > 0) {
      out = `${top.join('\n')}\n${out}`;
    }
    return out;
  }

  /**
   * Whether the relative imports of the file need a change to run as ES modules: a missing
   * `.ts` extension, or a name that is only a type imported as a value (`_extensions`).
   */
  get hasImportsToFix(): boolean {
    return relativeImports.changesOf(this._sf, false).length > 0;
  }

  /**
   * Writes the `.ts` extension of every relative import, as Node.js resolves ES modules, and
   * imports the names that are only types (interfaces, type aliases) with `import type`: Node
   * strips the types, so a value import of an interface stops the start (cli-539).
   */
  private _extensions(): void {
    const changes = relativeImports.changesOf(this._sf);
    for (const what of changes) {
      this._changes.push({ line: 1, what, unit: 'import' });
    }
  }

  // ----- helpers -----

  /** Where a local name came from, when it is one of NestJS or its validation libraries. */
  private _nest(local: string): Imported | undefined {
    const imported = this._imports.get(local);
    return imported !== undefined && isNestModule(imported.module) ? imported : undefined;
  }

  private _fqn(name: string): string {
    return this._facts.prefix === undefined ? name : `${this._facts.prefix}.${name}`;
  }

  /**
   * The FQN of `name` as code, built from the namespace of the project (its namespace file,
   * written by the conversion), so `leyyo/prefer-fqn-of` passes: `FQN` where a class decorator
   * names its own class (`@Fqn(FQN)` adds the class name), `FQN.of('Name')` elsewhere; a string
   * without a prefix.
   */
  private _fqnArg(name: string, isOwnClass = false): string {
    if (this._facts.moves.get(this._sf.getFilePath())?.reason === 'types-file') {
      // A file moved to the {name}-types workspace: the namespace of the application is no
      // file of that package.
      return `'${this._fqn(name)}'`;
    }
    if (this._facts.prefix === undefined) {
      return `'${name}'`;
    }
    this._needLocal(projectLayout.namespaceIn(this._root()), 'FQN');
    return isOwnClass ? 'FQN' : `FQN.of('${name}')`;
  }

  private _need(module: string, ...names: string[]): void {
    let set = this.needs.get(module);
    if (set === undefined) {
      set = new Set();
      this.needs.set(module, set);
    }
    for (const n of names) {
      set.add(n);
    }
  }

  /** A name to import from a file of the project (relative to it). */
  private _needLocal(rel: string, name: string): void {
    const file = path.join(this._root(), rel);
    let set = this._localNeeds.get(file);
    if (set === undefined) {
      set = new Set();
      this._localNeeds.set(file, set);
    }
    set.add(name);
  }

  /** The project folder. */
  private _root(): string {
    return this._sf.getFilePath().slice(0, -this._rel.length);
  }

  private _rebind(module: string, name: string): void {
    this._rebound.add(name);
    this._need(module, name);
  }

  private _done(pos: number, what: string, unit: string): void {
    this._changes.push({ line: this._edits.lineOf(pos), what, unit });
  }
}
