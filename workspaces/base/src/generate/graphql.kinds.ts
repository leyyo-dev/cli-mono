import path from 'node:path';
import { findClass } from './basic.kinds.ts';
import { addTest, folderOf, needs, withFqn, type Kind } from './kind.ts';
import { baseWordsOf, camelOf, kebabOf, pascalOf, sentenceOf } from './names.ts';
import { sdlImport } from './sdl-import.ts';

/**
 * A GraphQL resolver with one query to start from: `leyyo generate resolver Order`, or with the
 * type its `@GraphqlField`s belong to, `--type OrderDto`.
 */
const resolver: Kind = {
  description:
    'A GraphQL resolver (@GraphqlResolver) with one query to start from: [--type <DtoClass> for its @GraphqlField methods]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'resolver');
    const cls = `${pascalOf(words)}Resolver`;
    const query = camelOf(words);
    const file = path.join(folderOf(input), `${kebabOf(words)}.resolver.ts`);
    const type = input.options['type'];
    const typeFile = type === undefined ? undefined : findClass(input, type);
    const prefix = input.workspace.fqnPrefix(input.draft);
    const content = withFqn(input, file, [
      `import { DeveloperError, Output } from '@leyyo/core';`,
      `import { GraphqlQuery, GraphqlResolver } from '@leyyo/graphql';`,
      ...(type === undefined || typeFile === undefined
        ? []
        : [`import { ${type} } from '${input.workspace.specifier(file, typeFile)}';`]),
      '',
      `/** The GraphQL fields of ${words.join(' ')}. */`,
      `@GraphqlResolver(${type ?? ''})`,
      `export class ${cls} {`,
      `  /** ${sentenceOf(words)}. */`,
      '  @GraphqlQuery()',
      `  @Output('string')`,
      `  ${query}(): Promise<string> {`,
      '    return Promise.reject(',
      `      new DeveloperError('${prefix}.${kebabOf(words)}.not-implemented', '${cls}.${query} is not written yet'),`,
      '    );',
      '  }',
      '}',
      '',
    ]).join('\n');
    input.draft.create(file, content);
    needs(input, '@leyyo/graphql');
    input.workspace.addExport(input.draft, file, [cls]);
    addTest(
      input,
      file,
      cls,
      [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
      [['is a resolver', [`assert.equal(stereotypes.of(${cls})?.kind, 'resolver');`]]],
    );
  },
};

/**
 * Leyyo code from a GraphQL SDL (schema first): `leyyo generate graphql Catalog --from
 * schema.graphql`.
 */
const graphql: Kind = {
  description:
    'Leyyo code from a GraphQL SDL: DTOs, literals, unions, resolver stubs and federation decorators, with a test that the schema keeps the SDL: --from schema.graphql [--dir catalog]',
  /**
   *
   */
  run: (input) => {
    sdlImport.run(input);
  },
};

/** The kinds of GraphQL. */
export const graphqlKinds: Readonly<Record<string, Kind>> = { resolver, graphql };
