// The classes of the request pipeline of NestJS (guards, interceptors, pipes, middleware) and
// the Leyyo middleware or pipe each becomes, read from the untouched source. Kept apart from
// `NestFile`, so the project-wide facts (which names became decorators) and the conversion of
// the file use the same answer.

import {
  Node,
  SyntaxKind,
  type ClassDeclaration,
  type MethodDeclaration,
  type Type,
} from 'ts-morph';
import type { ConvertReason } from './convert-reason.ts';
import { configReadOf } from './nest-config.ts';

/** What a pipeline class becomes in Leyyo. */
export type PipelineKind = 'check' | 'interceptor' | 'pipe' | 'enricher';

/** The key of a class by its file and name: two files may each have a class of one name. */
export const classKey = (file: string, name: string): string => `${file}#${name}`;

/** A change of the source of a pipeline class: the range `[start, end)` and its new text. */
interface PipelineEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * A `next(error)` of a middleware, now `throw error;`: the range `[start, end)` of the statement
 * and its old text, wrapped in a `manual` region for a hand review.
 */
interface PipelineReject {
  readonly start: number;
  readonly end: number;
  readonly was: string;
}

/** A pipeline class that converts: what it becomes and the changes of its source. */
export interface PipelinePlan {
  readonly kind: PipelineKind;
  readonly edits: readonly PipelineEdit[];
  /** The `next(error)` statements of a middleware, each a `manual` region around its `throw`. */
  readonly rejects: readonly PipelineReject[];
  /** The Leyyo names of `@leyyo/core` the new code uses. */
  readonly needs: readonly string[];
  /** The `@Config` sections the new code reads with `config.get(X)`, by class name. */
  readonly configClasses: readonly string[];
}

/** Why a pipeline class stays as it is (a `manual` region). */
export interface PipelineStop {
  readonly reason: ConvertReason;
  readonly problem: string;
  /** The fix, when it is not the one of the kind (a `ConfigService` read it cannot convert). */
  readonly fix?: string;
}

/** The section and field of `@leyyo/core` config that replace an environment key. */
export type ConfigKeys = ReadonlyMap<string, { readonly cls: string; readonly field: string }>;

/** The interface of a pipeline class of NestJS, its method and what it becomes. */
const FACES: Readonly<Record<string, { readonly method: string; readonly kind: PipelineKind }>> = {
  CanActivate: { method: 'canActivate', kind: 'check' },
  NestInterceptor: { method: 'intercept', kind: 'interceptor' },
  PipeTransform: { method: 'transform', kind: 'pipe' },
  NestMiddleware: { method: 'use', kind: 'enricher' },
};

/** The definer of `@leyyo/core` of each kind. */
const DEFINERS: Readonly<Record<PipelineKind, string>> = {
  check: 'defineCheck',
  interceptor: 'defineInterceptor',
  pipe: 'definePipe',
  enricher: 'defineEnricher',
};

/** The reason of the region of a pipeline class that stays, by its kind. */
const REASONS: Readonly<Record<PipelineKind, ConvertReason>> = {
  check: 'guard',
  interceptor: 'interceptor',
  pipe: 'pipe',
  enricher: 'middleware',
};

/** The properties of the request of the call (`CALL_REQUEST`) a converted body may read. */
const REQUEST_PARTS = new Set(['headers', 'query', 'ip']);

const WHOLE_REQUEST = 'the whole request';

/** `context.switchToHttp().getRequest()`, the request a guard or an interceptor reads. */
const GET_REQUEST = /^(\w+)\.switchToHttp\(\)\.getRequest(?:<[^>]*>)?\(\)$/;

/**
 * The plan of a pipeline class: the Leyyo middleware or pipe it becomes, with the same name (so
 * every import of it stays), or why it stays. A `ConfigService` of `@nestjs/config` it was given
 * is read as `config.get(Section).field` of `@leyyo/core`, by the sections of `configKeys`, as a
 * service gets `@InjectConfig` (cli-542); a read of a key they lack stops the class
 * (`config-service`). `face` is the NestJS interface it implements (the
 * name in `@nestjs/common`); `fqn` is the code of its FQN (`FQN.of('OpenGuard')`); `isNest` tells
 * a local name of NestJS. `isAnswerKnown`: an earlier plan of the class found that a guard answers
 * a boolean; its types may no longer resolve once other files are converted.
 */
export function pipelinePlan(
  cls: ClassDeclaration,
  face: string,
  fqn: string,
  isNest: (local: string) => boolean,
  configKeys: ConfigKeys = new Map(),
  isAnswerKnown = false,
): PipelinePlan | PipelineStop {
  const spec = FACES[face];
  const name = cls.getName() ?? 'default';
  if (spec === undefined) {
    return { reason: 'exception-filter', problem: `${name} is a ${face} of NestJS` };
  }
  const stop = (problem: string): PipelineStop => ({
    reason:
      spec.kind === 'check' && problem.includes('ExecutionContext')
        ? 'guard-context'
        : REASONS[spec.kind],
    problem: `${name}: ${problem}`,
  });
  const method = cls.getMethod(spec.method);
  const body = method?.getBody();
  if (method === undefined || body === undefined || !Node.isBlock(body)) {
    return stop(`no ${spec.method} method with a body`);
  }
  if (cls.getDecorators().some((d) => !['Injectable'].includes(d.getName()))) {
    return stop('a decorator other than @Injectable on the class');
  }
  // The services it was given by the constructor: read from the container in the callback.
  const deps = new Map<string, string>();
  const ctor = cls.getConstructors()[0];
  if (ctor !== undefined) {
    if ((ctor.getBody()?.getChildSyntaxList()?.getChildCount() ?? 0) > 0) {
      return stop('a constructor with statements');
    }
    for (const p of ctor.getParameters()) {
      const type = p.getTypeNode()?.getText() ?? '';
      if (!p.isParameterProperty() || !/^[A-Z]\w*$/.test(type) || p.getDecorators().length > 0) {
        return stop(`the constructor parameter ${p.getName()} is no service of a class`);
      }
      if (type === 'Reflector') {
        return stop('it reads metadata with the Reflector (SetMetadata)');
      }
      deps.set(p.getName(), type);
    }
  }
  const others = cls
    .getMembers()
    .filter((m) => m !== method && m !== ctor && !Node.isConstructorDeclaration(m));
  if (others.length > 0) {
    return stop('members besides its method');
  }
  if (method.getTypeParameters().length > 0 || method.isGenerator()) {
    return stop('a generic or generator method');
  }
  const ret = method.getReturnTypeNode()?.getText() ?? '';
  if (ret.includes('Observable') && spec.kind !== 'interceptor') {
    return stop('it answers an Observable');
  }
  if (spec.kind === 'check' && !isAnswerKnown && !isBooleanAnswer(method.getReturnType())) {
    return stop(
      `it answers ${shortOf(method.getReturnType().getText(method))}, not surely a boolean or a promise of one; a check lets every truthy answer pass, an Observable too (write the return type: boolean or Promise<boolean>)`,
    );
  }
  const params = method.getParameters().map((p) => p.getName());
  const valueType = method.getParameters()[0]?.getTypeNode()?.getText() ?? 'unknown';
  if (
    spec.kind === 'pipe' &&
    !['string', 'number', 'boolean', 'unknown', 'any'].includes(valueType)
  ) {
    return stop(
      `its value is a ${valueType}; a field pipe takes unknown and answers it unchanged when it is not its type`,
    );
  }
  const edits: PipelineEdit[] = [];
  const rejects: PipelineReject[] = [];
  const needs = new Set<string>([DEFINERS[spec.kind]]);
  const configClasses = new Set<string>();
  const configs = { keys: configKeys, classes: configClasses, owner: name };
  const inner = bodyEdits(body, params, deps, spec.kind, isNest, needs, rejects, configs);
  if (typeof inner === 'string') {
    return stop(inner);
  }
  if (!Array.isArray(inner)) {
    return inner;
  }
  edits.push(...inner);
  const def = `${name.charAt(0).toLowerCase()}${name.slice(1)}Def`;
  const head = headOf(spec.kind, name, def, fqn, params, method, needs, valueType);
  edits.push({ start: cls.getStart(), end: body.getStart() + 1, text: head });
  const tail =
    spec.kind === 'pipe'
      ? `},\n});`
      : `},\n});\n\n/** ${name}, from the ${face} of NestJS. */\nexport const ${name} = ${def}.factory(() => ${def}.decorate());`;
  edits.push({ start: body.getEnd() - 1, end: cls.getEnd(), text: tail });
  return { kind: spec.kind, edits, rejects, needs: [...needs], configClasses: [...configClasses] };
}

/** The head of the definition, up to the `{` of the callback. */
function headOf(
  kind: PipelineKind,
  name: string,
  def: string,
  fqn: string,
  params: readonly string[],
  method: MethodDeclaration,
  needs: Set<string>,
  valueType: string,
): string {
  const isAsync = method.isAsync() || kind === 'interceptor';
  const value = params[0] ?? 'value';
  switch (kind) {
    case 'pipe':
      return [
        `export const ${name} = definePipe({`,
        `  fqn: ${fqn},`,
        "  mode: 'beforeValidate',",
        `  transform: (${value}: unknown) => {`,
        ...(['string', 'number', 'boolean'].includes(valueType)
          ? [`    if (typeof ${value} !== '${valueType}') {`, `      return ${value};`, '    }']
          : []),
      ].join('\n');
    case 'check':
      needs.add('ForbiddenError');
      needs.add('HandlerContext');
      return [
        `const ${def} = defineCheck({`,
        `  fqn: ${fqn},`,
        "  contexts: ['http'],",
        // A guard of NestJS decides who may call: its routes are secured for the server.
        "  tags: ['security'],",
        '  failure: ForbiddenError,',
        `  callback: ${isAsync ? 'async ' : ''}(ctx: HandlerContext) => {`,
      ].join('\n');
    case 'interceptor':
      needs.add('HandlerContext');
      return [
        `const ${def} = defineInterceptor({`,
        `  fqn: ${fqn},`,
        "  contexts: ['http'],",
        '  callback: async (ctx: HandlerContext, _options: undefined, call: () => Promise<unknown>) => {',
      ].join('\n');
    case 'enricher':
      needs.add('HandlerContext');
      needs.add('CALL_REQUEST');
      return [
        `const ${def} = defineEnricher({`,
        `  fqn: ${fqn},`,
        "  contexts: ['http'],",
        `  callback: ${isAsync ? 'async ' : ''}(ctx: HandlerContext) => {`,
        `    const ${params[0] ?? 'req'} = ctx.get(CALL_REQUEST);`,
      ].join('\n');
  }
}

/**
 * The changes inside the method body: the request from the handler context, the services from
 * the container, `next.handle()` as the call; a text when something has no counterpart.
 *
 * In a middleware only `next();` (no argument, a statement of its own) goes: an enricher hands
 * the call on by returning. `next(error);` becomes `throw error;` (the enricher fails the call
 * as the middleware did) and is added to `rejects`, for a `manual` region. Any other use of
 * `next` (`return next(err)`, `cond ? next() : next(err)`, `verify(req, next)`, `.catch(next)`)
 * keeps the class as it is.
 */
function bodyEdits(
  body: Node,
  params: readonly string[],
  deps: ReadonlyMap<string, string>,
  kind: PipelineKind,
  isNest: (local: string) => boolean,
  needs: Set<string>,
  rejects: PipelineReject[],
  configs: { keys: ConfigKeys; classes: Set<string>; owner: string },
): PipelineEdit[] | PipelineStop | string {
  const edits: PipelineEdit[] = [];
  const [first, second, third] = params;
  for (const id of body.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const text = id.getText();
    const parent = id.getParent();
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) {
      continue;
    }
    if (kind === 'pipe') {
      if (text === second) {
        return 'it reads the ArgumentMetadata of NestJS';
      }
      continue;
    }
    if (kind === 'enricher') {
      if (text === second) {
        return 'it writes the response of the HTTP framework';
      }
      if (text === third) {
        const statement = parent.getParent();
        if (
          Node.isCallExpression(parent) &&
          parent.getExpression() === id &&
          statement !== undefined &&
          Node.isExpressionStatement(statement)
        ) {
          const args = parent.getArguments();
          const [error] = args;
          if (error === undefined) {
            edits.push({ start: statement.getStart(), end: statement.getEnd(), text: '' });
            continue;
          }
          if (args.length === 1) {
            // `next(error);` → `throw error;`: only the call around the error changes, so the
            // error itself (`new UnauthorizedException()`) is converted like any other. A bare
            // `return;` right after it goes too; it could no longer be reached.
            const after = statement.getNextSibling();
            const end =
              after !== undefined &&
              Node.isReturnStatement(after) &&
              after.getExpression() === undefined
                ? after.getEnd()
                : statement.getEnd();
            edits.push(
              { start: statement.getStart(), end: error.getStart(), text: 'throw ' },
              { start: error.getEnd(), end, text: ';' },
            );
            rejects.push({
              start: statement.getStart(),
              end,
              was: body
                .getSourceFile()
                .getFullText()
                .slice(statement.getStart(), end)
                .replace(/\s*\n\s*/g, ' '),
            });
            continue;
          }
        }
        return `it hands next on (${shortOf(parent.getText())})`;
      }
      if (text === first) {
        const access = Node.isPropertyAccessExpression(parent) ? parent.getName() : undefined;
        if (access === undefined || !REQUEST_PARTS.has(access)) {
          return `it reads ${access ?? 'the whole request'} of the request; CALL_REQUEST has only the headers, the query and the ip`;
        }
      }
      continue;
    }
    if (text === first) {
      const chain = id.getFirstAncestor(
        (a) => Node.isCallExpression(a) && GET_REQUEST.test(a.getText()),
      );
      if (chain === undefined || !GET_REQUEST.test(chain.getText())) {
        return `it reads the ExecutionContext of NestJS (${shortOf(parent.getText())})`;
      }
      const other = foreignPart(chain, body);
      if (other !== undefined) {
        return `it reads ${other} of the request; CALL_REQUEST has only the headers, the query and the ip`;
      }
      edits.push({ start: chain.getStart(), end: chain.getEnd(), text: 'ctx.get(CALL_REQUEST)' });
      needs.add('CALL_REQUEST');
      continue;
    }
    if (kind === 'interceptor' && text === second) {
      const handle = parent.getParent();
      if (handle === undefined || !Node.isCallExpression(handle)) {
        return 'it hands the CallHandler on';
      }
      const piped = interceptReturn(handle);
      if (typeof piped === 'string') {
        return piped;
      }
      edits.push(piped);
      continue;
    }
    if (isNest(text) && !text.endsWith('Exception') && text !== 'HttpStatus') {
      return `it uses ${text} of NestJS`;
    }
  }
  for (const access of body.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    if (access.getExpression().getKind() !== SyntaxKind.ThisKeyword) {
      continue;
    }
    const type = deps.get(access.getName());
    if (type === undefined) {
      return `it reads this.${access.getName()}, which is no service of the constructor`;
    }
    if (type === 'ConfigService' && isNest(type)) {
      const read = configEdit(access, configs);
      if ('reason' in read) {
        return read;
      }
      edits.push(read);
      needs.add('config');
      continue;
    }
    edits.push({ start: access.getStart(), end: access.getEnd(), text: `container.get(${type})` });
    needs.add('container');
  }
  return edits;
}

/** Whether a guard surely answers a boolean, nothing, or a promise of them. */
function isBooleanAnswer(type: Type): boolean {
  if (type.isUnion()) {
    return type.getUnionTypes().every((t) => isBooleanAnswer(t));
  }
  const [inner] = type.getTypeArguments();
  if (type.getSymbol()?.getName() === 'Promise' && inner !== undefined) {
    return isBooleanAnswer(inner);
  }
  return (
    type.isBoolean() ||
    type.isBooleanLiteral() ||
    type.isUndefined() ||
    type.isNull() ||
    type.isVoid() ||
    type.isNever()
  );
}

/**
 * What a body reads of the request at `chain` (`context.switchToHttp().getRequest()`) that
 * `CALL_REQUEST` lacks (`user`, `the whole request`); `undefined` when it has all of it. The
 * request may be read in place, taken apart, or kept in a variable.
 */
function foreignPart(chain: Node, body: Node): string | undefined {
  const partOf = (node: Node): string | undefined => {
    const parent = node.getParent();
    if (!Node.isPropertyAccessExpression(parent) || parent.getExpression() !== node) {
      return WHOLE_REQUEST;
    }
    return REQUEST_PARTS.has(parent.getName()) ? undefined : parent.getName();
  };
  const declaration = chain.getParent();
  if (!Node.isVariableDeclaration(declaration)) {
    return partOf(chain);
  }
  const target = declaration.getNameNode();
  if (Node.isObjectBindingPattern(target)) {
    return target
      .getElements()
      .map((e) =>
        e.getDotDotDotToken() === undefined
          ? (e.getPropertyNameNode() ?? e.getNameNode()).getText()
          : WHOLE_REQUEST,
      )
      .find((n) => !REQUEST_PARTS.has(n));
  }
  if (!Node.isIdentifier(target)) {
    return WHOLE_REQUEST;
  }
  return body
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .filter((i) => {
      const parent = i.getParent();
      const isName =
        (Node.isPropertyAccessExpression(parent) || Node.isPropertyAssignment(parent)) &&
        parent.getNameNode() === i;
      return i !== target && i.getText() === target.getText() && !isName;
    })
    .map(partOf)
    .find((n) => n !== undefined);
}

/**
 * `this.config.get('SHOP_API_KEY')` of a `ConfigService` as `config.get(AppConfig).shopApiKey`:
 * the whole call replaced, its section noted; a read the sections lack stops the class.
 */
function configEdit(
  access: Node,
  configs: { keys: ConfigKeys; classes: Set<string>; owner: string },
): PipelineEdit | PipelineStop {
  const call = access.getParent()?.getParent();
  const read = call === undefined ? undefined : configReadOf(call);
  const at = read === undefined ? undefined : configs.keys.get(read.key);
  if (call === undefined || at === undefined) {
    return {
      reason: 'config-service',
      problem: `${configs.owner}: ${shortOf((call ?? access).getText())} reads the ConfigService of @nestjs/config in a way the converter does not know`,
      fix: 'a @Config DTO in src/config/ (leyyo generate config <Name>), read in the callback with config.get(<Name>) of @leyyo/core',
    };
  }
  configs.classes.add(at.cls);
  return { start: call.getStart(), end: call.getEnd(), text: `config.get(${at.cls}).${at.field}` };
}

/**
 * `return next.handle()` and its `pipe(map(...))` / `pipe(tap(...))` as the call of the
 * interceptor: the new text of the whole return statement.
 */
function interceptReturn(handle: Node): PipelineEdit | string {
  const statement = handle.getFirstAncestor((a) => Node.isReturnStatement(a));
  if (statement === undefined || !Node.isReturnStatement(statement)) {
    return 'next.handle() is not returned';
  }
  const expr = statement.getExpression();
  if (expr === handle) {
    return { start: statement.getStart(), end: statement.getEnd(), text: 'return call();' };
  }
  const pipe = handle.getParent()?.getParent();
  if (
    expr === undefined ||
    pipe === undefined ||
    expr !== pipe ||
    !Node.isCallExpression(pipe) ||
    pipe.getArguments().length !== 1
  ) {
    return 'next.handle() goes through an rxjs chain the converter does not know';
  }
  const [op] = pipe.getArguments();
  if (op === undefined || !Node.isCallExpression(op) || op.getArguments().length !== 1) {
    return 'next.handle() goes through an rxjs chain the converter does not know';
  }
  const opName = op.getExpression().getText();
  const fn = op.getArguments()[0];
  if (!['map', 'tap'].includes(opName) || fn === undefined || !Node.isArrowFunction(fn)) {
    return `next.handle() goes through ${opName} of rxjs, which the converter does not know`;
  }
  const [param] = fn.getParameters();
  const local = param?.getName() ?? 'result';
  const fnBody = fn.getBody();
  const value = Node.isBlock(fnBody)
    ? `(() => ${fnBody.getText()})()`
    : fnBody.getText().replace(/^\((.*)\)$/s, '$1');
  const text =
    opName === 'map'
      ? `const ${local} = await call();\n    return ${value};`
      : `const ${local} = await call();\n    ${Node.isBlock(fnBody) ? `${value};` : `${value};`}\n    return ${local};`;
  return { start: statement.getStart(), end: statement.getEnd(), text };
}

function shortOf(text: string): string {
  const one = text.replace(/\s+/g, ' ');
  return one.length > 60 ? `${one.slice(0, 57)}...` : one;
}
