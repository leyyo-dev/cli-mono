import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { RULES_URL } from '../constants.ts';
import { classShapes } from '../class-shape.ts';
import { moduleClasses, type ModuleClass } from '../module-classes.ts';
import { sourceFiles } from '../source-files.ts';
import { stringNodes, type StringNode } from '../string-nodes.ts';

/** The package of the route decorators, `@HttpApi` and `@Path`. */
const HTTP = '@leyyo/common-http';
const ROUTES: ReadonlySet<string> = new Set([
  'Get',
  'Post',
  'Put',
  'Patch',
  'Delete',
  'Head',
  'Options',
]);
/** The parameters of a route path: `:bikeId`, `:bikeId(\d+)` and the rest of the path, `*path`. */
const PARAM = /(?<=(?:^|\/)[:*])[A-Za-z_]\w*(?=\(|\/|$)/g;
/** How many base classes of an input are followed. */
const MAX_DEPTH = 8;

/** The `@Path()` fields of an input, as far as its files say them. */
interface PathFields {
  readonly names: readonly string[];
  /** Every field: one without a source reads the parameter of its name too. */
  readonly all: ReadonlySet<string>;
  /** Whether every base class was read; else a parameter may have a field the rule cannot see. */
  readonly isComplete: boolean;
}

/**
 * `leyyo/route-param` (cli-1168): the `@Path()` fields of a route's input and the parameters of its
 * path have the same names. A rename of the field leaves the path behind, since it is a string;
 * the start then closes the route and it answers 500 (`leyyo.server.route.param.unknown`). The
 * input is the class of `@Input(X)`, else of the first parameter, read from the file or from a
 * file of the package it imports; an input of another package and a path that is no literal are
 * left alone.
 *
 * `--fix` renames the parameter in the path when one field and one parameter are left over: the
 * addresses the route answers stay the same, a parameter's name is never sent.
 */
export const routeParam: Rule.RuleModule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    docs: {
      description: 'Name the parameters of a route path as the @Path fields of its input',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      renamed:
        "{{input}} reads the path parameter '{{field}}' and the route has '{{param}}': the start closes the route and it answers 500",
      unknown:
        "{{input}} reads the path parameter '{{field}}' and the route '{{route}}' has none of that name: the start closes the route and it answers 500",
      unread:
        "no field of {{input}} reads '{{param}}' of the route: the start closes the route and it answers 500",
    },
  },
  create(context) {
    if (!sourceFiles.isShipped(context.filename)) {
      return {};
    }
    const module = moduleClasses.linted(context);
    /** Whether a decorator is `name` of `from`; the package's own files may re-export it. */
    const nameFrom = (decorator: TSESTree.Decorator, from: string): string | undefined => {
      const found = classShapes.nameOf(context, decorator);
      return found?.from === from ? found.name : undefined;
    };
    const checkMethod = (method: TSESTree.MethodDefinition, basePath: string): void => {
      const routes = method.decorators.filter((d) => ROUTES.has(nameFrom(d, HTTP) ?? ''));
      const input = routes.length === 0 ? undefined : inputOf(method, nameFrom);
      const cls = input === undefined ? undefined : moduleClasses.find(context, module, input);
      if (cls === undefined || input === undefined) {
        return;
      }
      const fields = pathFieldsOf(context, cls);
      for (const route of routes) {
        const [given] =
          route.expression.type === AST_NODE_TYPES.CallExpression ? route.expression.arguments : [];
        if (given !== undefined && !stringNodes.isString(given)) {
          continue;
        }
        const own = given === undefined ? '' : stringNodes.valueOf(given);
        const params = [...paramsOf(basePath), ...paramsOf(own)];
        const unknown = fields.names.filter((f) => !params.includes(f));
        const unread = fields.isComplete ? params.filter((p) => !fields.all.has(p)) : [];
        const loc = (given ?? route).loc;
        const [field] = unknown;
        const [param] = unread;
        if (
          unknown.length === 1 &&
          unread.length === 1 &&
          field !== undefined &&
          param !== undefined
        ) {
          const fix =
            given !== undefined && paramsOf(own).includes(param)
              ? renameParam(context, given, param, field)
              : undefined;
          context.report({
            loc,
            messageId: 'renamed',
            data: { input, field, param },
            ...(fix === undefined ? {} : { fix }),
          });
          continue;
        }
        for (const f of unknown) {
          context.report({
            loc,
            messageId: 'unknown',
            data: { input, field: f, route: `${basePath}${own}` },
          });
        }
        for (const p of unread) {
          context.report({ loc, messageId: 'unread', data: { input, param: p } });
        }
      }
    };
    return {
      ClassDeclaration(node) {
        const cls = node as unknown as TSESTree.ClassDeclaration;
        const basePath = basePathOf(cls, nameFrom);
        if (basePath === undefined) {
          return;
        }
        for (const member of cls.body.body) {
          if (member.type === AST_NODE_TYPES.MethodDefinition) {
            checkMethod(member, basePath);
          }
        }
      },
    };
  },
};

/** The names of the parameters of a route path. */
function paramsOf(route: string): string[] {
  return [...route.matchAll(PARAM)].map((m) => m[0]);
}

/** Renames a parameter where it stands in the path, its pattern kept. */
function renameParam(
  context: Rule.RuleContext,
  node: StringNode,
  from: string,
  to: string,
): Rule.ReportFixer | undefined {
  const start = node.range[0] + 1;
  const text = context.sourceCode.text.slice(start, node.range[1] - 1);
  const found = [...text.matchAll(PARAM)].filter((m) => m[0] === from);
  const [at] = found;
  return at === undefined || found.length > 1
    ? undefined
    : (fixer) => fixer.replaceTextRange([start + at.index, start + at.index + from.length], to);
}

/**
 * The base path of a class with routes: of `@HttpApi('/bikes')`, else of
 * `@Controller({ path: '/bikes' })`; `undefined` for another class and for one that is no literal.
 */
function basePathOf(
  cls: TSESTree.ClassDeclaration,
  nameFrom: (decorator: TSESTree.Decorator, from: string) => string | undefined,
): string | undefined {
  for (const decorator of cls.decorators) {
    const isApi = nameFrom(decorator, HTTP) === 'HttpApi';
    if (!isApi && nameFrom(decorator, '@leyyo/server') !== 'Controller') {
      continue;
    }
    const [given] =
      decorator.expression.type === AST_NODE_TYPES.CallExpression
        ? decorator.expression.arguments
        : [];
    if (given === undefined) {
      return '';
    }
    if (isApi) {
      return stringNodes.isString(given) ? stringNodes.valueOf(given) : undefined;
    }
    if (given.type !== AST_NODE_TYPES.ObjectExpression) {
      return undefined;
    }
    let path = '';
    for (const p of given.properties) {
      if (p.type !== AST_NODE_TYPES.Property || p.computed) {
        // `...options` and `[key]` may hold the path.
        return undefined;
      }
      if (p.key.type === AST_NODE_TYPES.Identifier && p.key.name === 'path') {
        if (!stringNodes.isString(p.value)) {
          return undefined;
        }
        path = stringNodes.valueOf(p.value);
      }
    }
    return path;
  }
  return undefined;
}

/** The name of the class a route method takes: of `@Input(X)`, else the type of its first parameter. */
function inputOf(
  method: TSESTree.MethodDefinition,
  nameFrom: (decorator: TSESTree.Decorator, from: string) => string | undefined,
): string | undefined {
  const input = method.decorators.find((d) => nameFrom(d, '@leyyo/core') === 'Input');
  if (input?.expression.type === AST_NODE_TYPES.CallExpression) {
    const [given] = input.expression.arguments;
    return given?.type === AST_NODE_TYPES.Identifier ? given.name : undefined;
  }
  const [first] = method.value.params;
  const type =
    first?.type === AST_NODE_TYPES.Identifier ? first.typeAnnotation?.typeAnnotation : undefined;
  return type?.type === AST_NODE_TYPES.TSTypeReference &&
    type.typeArguments === undefined &&
    type.typeName.type === AST_NODE_TYPES.Identifier
    ? type.typeName.name
    : undefined;
}

/** The `@Path()` fields of a class and of the base classes its files name. */
function pathFieldsOf(context: Rule.RuleContext, input: ModuleClass): PathFields {
  const names = new Set<string>();
  const declared = new Set<string>();
  let current: ModuleClass | undefined = input;
  for (let depth = 0; current !== undefined && depth < MAX_DEPTH; depth++) {
    const { node, program }: ModuleClass = current;
    for (const member of node.body.body) {
      if (
        (member.type !== AST_NODE_TYPES.PropertyDefinition &&
          member.type !== AST_NODE_TYPES.AccessorProperty) ||
        member.key.type !== AST_NODE_TYPES.Identifier ||
        member.computed
      ) {
        continue;
      }
      const { name } = member.key;
      const isPath = member.decorators.some((d) => {
        const found = classShapes.nameIn(program, d);
        return found?.name === 'Path' && found.from === HTTP;
      });
      // A field written again in a subclass keeps what the subclass says.
      if (isPath && !declared.has(name)) {
        names.add(name);
      }
      declared.add(name);
    }
    if (node.superClass === null) {
      return { names: [...names], all: declared, isComplete: true };
    }
    current =
      node.superClass.type === AST_NODE_TYPES.Identifier
        ? moduleClasses.find(context, current, node.superClass.name)
        : undefined;
  }
  return { names: [...names], all: declared, isComplete: false };
}
