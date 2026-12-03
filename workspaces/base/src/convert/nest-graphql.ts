// The code-first GraphQL of `@nestjs/graphql` and its counterparts in leyyo/graphql-mono
// (`@leyyo/graphql`, `@leyyo/graphql-federation`): type thunks, options, federation directives.
// Pure functions over the untouched source; `NestFile` writes what they answer (todo [23]).

import { Node } from 'ts-morph';

/** The class decorators of `@nestjs/graphql` that make a schema type. */
export const GRAPHQL_TYPES: ReadonlySet<string> = new Set([
  'ObjectType',
  'InputType',
  'ArgsType',
  'InterfaceType',
]);

/** The method decorators of a resolver and the decorator of `@leyyo/graphql` of each. */
export const GRAPHQL_OPERATIONS: Readonly<Record<string, string>> = {
  Query: 'GraphqlQuery',
  Mutation: 'GraphqlMutation',
  Subscription: 'GraphqlSubscription',
  ResolveField: 'GraphqlField',
};

/** The scalars of `@nestjs/graphql` (and `graphql`) and the Leyyo type of each. */
const SCALARS: Readonly<Record<string, string>> = {
  Int: 'leyyo.core.Integer',
  Float: 'number',
  ID: 'leyyo.core.PlainText | leyyo.core.Integer',
  String: 'leyyo.core.PlainText',
  Boolean: 'boolean',
  Date: 'date',
  GraphQLISODateTime: 'date',
  GraphQLTimestamp: 'date',
  GraphQLInt: 'leyyo.core.Integer',
  GraphQLFloat: 'number',
  GraphQLID: 'leyyo.core.PlainText | leyyo.core.Integer',
  GraphQLString: 'leyyo.core.PlainText',
  GraphQLBoolean: 'boolean',
};

/** The TypeScript type of a Leyyo type of a scalar. */
const TS_TYPES: Readonly<Record<string, string>> = {
  'leyyo.core.Integer': 'number',
  number: 'number',
  'leyyo.core.PlainText | leyyo.core.Integer': 'string | number',
  'leyyo.core.PlainText': 'string',
  boolean: 'boolean',
  date: 'Date',
};

/** The arguments of a GraphQL decorator: its type thunk, its name and its options. */
export interface GraphqlArgs {
  /** The body of `() => X` (`X`, `[X]`). */
  readonly thunk: string | undefined;
  /** A name given as a string (`@ResolveField('total')`, `@ObjectType('Order')`) or `name:`. */
  readonly name: string | undefined;
  /** The options object, by key (the text of each value). */
  readonly options: ReadonlyMap<string, string>;
  /** Whether an argument is none of a thunk, a string and a plain options object. */
  readonly isOdd: boolean;
}

/** Reads the arguments of a decorator of `@nestjs/graphql`. */
export function graphqlArgsOf(args: readonly Node[]): GraphqlArgs {
  let thunk: string | undefined;
  let name: string | undefined;
  const options = new Map<string, string>();
  let isOdd = false;
  for (const a of args) {
    if (Node.isArrowFunction(a) && !Node.isBlock(a.getBody())) {
      thunk = a.getBody().getText();
    } else if (Node.isStringLiteral(a)) {
      name = a.getLiteralText();
    } else if (Node.isObjectLiteralExpression(a)) {
      for (const p of a.getProperties()) {
        if (Node.isPropertyAssignment(p)) {
          options.set(p.getName(), p.getInitializer()?.getText() ?? '');
        } else {
          isOdd = true;
        }
      }
    } else {
      isOdd = true;
    }
  }
  const named = options.get('name');
  if (named !== undefined && /^(['"]).*\1$/.test(named)) {
    name = named.slice(1, -1);
  }
  const type = options.get('type');
  if (thunk === undefined && type !== undefined) {
    thunk = /^\(?\w*\)?\s*=>\s*(.+)$/s.exec(type)?.[1];
  }
  return { thunk, name, options, isOdd };
}

/** A Leyyo type of a field or an output, and its TypeScript type. */
export interface GraphqlType {
  readonly leyyo: string;
  readonly ts: string;
}

/**
 * The Leyyo type of a type thunk (`Int`, `[Order]`) with its `nullable` option; `named` gives
 * the Leyyo type of a name of the project (a DTO, an enum, a union), `undefined` for others.
 */
export function graphqlTypeOf(
  thunk: string,
  nullable: string | undefined,
  named: (name: string) => GraphqlType | undefined,
): GraphqlType | undefined {
  const list = /^\[\s*(\w+)\s*\]$/.exec(thunk.trim())?.[1];
  const one = list ?? thunk.trim();
  if (!/^\w+$/.test(one)) {
    return undefined;
  }
  const scalar = SCALARS[one];
  const item: GraphqlType | undefined =
    scalar === undefined ? named(one) : { leyyo: scalar, ts: TS_TYPES[scalar] ?? 'unknown' };
  if (item === undefined) {
    return undefined;
  }
  const isItems = nullable === "'items'" || nullable === "'itemsAndList'";
  const isList = nullable === 'true' || nullable === "'itemsAndList'";
  let type = item;
  if (list !== undefined) {
    const wrap = (t: string): string => (/[ |]/.test(t) ? `(${t})` : t);
    type = isItems
      ? { leyyo: `List<${item.leyyo} | undefined>`, ts: `(${item.ts} | undefined)[]` }
      : item.leyyo.includes('|')
        ? { leyyo: `List<${item.leyyo}>`, ts: `${wrap(item.ts)}[]` }
        : { leyyo: `${item.leyyo}[]`, ts: `${wrap(item.ts)}[]` };
  }
  const isNull = list === undefined ? nullable === 'true' : isList;
  return isNull ? { leyyo: `${type.leyyo} | undefined`, ts: `${type.ts} | undefined` } : type;
}

/** A federation directive of `@Directive('@key(fields: "id")')` as a decorator of Leyyo. */
export function federationOf(directive: string): string | undefined {
  const match = /^@(\w+)(?:\((.*)\))?$/s.exec(directive.trim());
  if (match === null) {
    return undefined;
  }
  const [, name = '', args = ''] = match;
  const value = (key: string): string | undefined =>
    new RegExp(`${key}\\s*:\\s*"([^"]*)"`).exec(args)?.[1];
  switch (name) {
    case 'key': {
      const fields = value('fields');
      if (fields === undefined) {
        return undefined;
      }
      const isStub = /resolvable\s*:\s*false/.test(args);
      return `@GraphqlKey('${fields}'${isStub ? ', { resolvable: false }' : ''})`;
    }
    case 'requires':
    case 'provides': {
      const fields = value('fields');
      return fields === undefined
        ? undefined
        : `@Graphql${name === 'requires' ? 'Requires' : 'Provides'}('${fields}')`;
    }
    case 'tag': {
      const tag = value('name');
      return tag === undefined ? undefined : `@GraphqlTag('${tag}')`;
    }
    case 'shareable':
    case 'external':
    case 'inaccessible':
      return args === '' ? `@Graphql${name.charAt(0).toUpperCase()}${name.slice(1)}()` : undefined;
    default:
      return undefined;
  }
}

/** The GraphQL name of an enum key or value as `graphqlEnum` of `@leyyo/graphql` writes it. */
export function graphqlEnumName(value: string): string | undefined {
  if (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value)) {
    const name = value.toUpperCase().replace(/-/g, '_');
    return /^\d/.test(name) ? `_${name}` : name;
  }
  if (/^[A-Z0-9]+([ _][A-Z0-9]+)*$/.test(value)) {
    return value.replace(/ /g, '_');
  }
  return /^[a-z0-9]+(_[a-z0-9]+)+$/.test(value) ? value : undefined;
}

/**
 * The test a converted project gets: the schema of its resolvers against the one NestJS wrote; `id`
 * is the id of its one test (`catalog-t1`).
 */
export function schemaTestText(
  id: string,
  sdl: string,
  resolvers: readonly string[],
  note: string,
): string {
  return [
    note,
    "import { readFileSync } from 'node:fs';",
    "import { describe, test } from 'vitest';",
    "import { testMatch } from '@leyyo/core/testing';",
    "import { graphqlSdl, resolverClasses, schemaBuilder } from '@leyyo/graphql';",
    "import { printSchema } from 'graphql';",
    ...resolvers.map((r) => `import '${r}';`),
    '',
    `describe('the GraphQL schema', () => {`,
    `  test('[${id}] keeps the schema NestJS wrote: no field added, removed or retyped', () => {`,
    `    const sdl = readFileSync(new URL('${sdl}', import.meta.url), 'utf8');`,
    '    const schema = schemaBuilder.build(resolverClasses());',
    '    testMatch.same(',
    '      graphqlSdl.breakingChanges(sdl, schema).map((c) => c.description),',
    '      [],',
    '    );',
    '    // The other way round: what the code has and the SDL lacks.',
    '    testMatch.same(',
    '      graphqlSdl',
    '        .breakingChanges(printSchema(schema), graphqlSdl.schemaOf(sdl))',
    '        .map((c) => c.description),',
    '      [],',
    '    );',
    '  });',
    '});',
    '',
  ].join('\n');
}
