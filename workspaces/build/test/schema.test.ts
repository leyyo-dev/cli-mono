import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { transformSync } from 'esbuild';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { veloFqns } from '@leyyo/test-velo';
import { graphqlSchema, runBuild, SCHEMA_FILE } from '@leyyo/build';

/** The `node_modules` of this repository, where `@leyyo/graphql` and `graphql` are installed. */
const NODE_MODULES = path.resolve(import.meta.dirname, '../../../node_modules');

/** The catalog of the Velo web shop: a bike and the query that lists them. */
const CATALOG = `import { Field, Output, setFqn } from '@leyyo/core';
import { GraphqlQuery, GraphqlResolver } from '@leyyo/graphql';

export class BikeDto {
  @Field('string') model!: string;
  @Field('leyyo.core.Integer') frameSizeCm!: number;
}
setFqn(BikeDto, '${veloFqns.bike}');

@GraphqlResolver(BikeDto)
export class BikeResolver {
  @GraphqlQuery()
  @Output('${veloFqns.bike}[]')
  bikes(): BikeDto[] {
    return [];
  }
}

// A timer started on import: the schema is written all the same and the step ends.
setInterval(() => undefined, 60_000);
`;

/** The same package without a query: GraphQL needs one. */
const NO_QUERY = `import { Field, setFqn } from '@leyyo/core';

export class BikeDto {
  @Field('string') model!: string;
}
setFqn(BikeDto, '${veloFqns.bike}');
`;

/**
 * The package `@velo/catalog` in a temp folder: its built entry `dist/index.js` from `source`
 * (TC39 decorators compiled as `tsc` does), with this repository's packages when `isLinked`.
 */
function makePackage(source: string | undefined, isLinked = true): string {
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      name: '@velo/catalog',
      type: 'module',
      exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    }),
  };
  if (source !== undefined) {
    files['dist/index.js'] = transformSync(source, {
      loader: 'ts',
      format: 'esm',
      target: 'es2025',
    }).code;
  }
  const dir = testKit.tempFolder(files).path;
  if (isLinked) {
    fs.symlinkSync(NODE_MODULES, path.join(dir, 'node_modules'));
  }
  return dir;
}

/** Runs `leyyo-build` with `args` in `dir`; answers its exit code and what it printed. */
function run(
  args: readonly string[],
  dir: string,
): { readonly code: number; readonly out: string } {
  let out = '';
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      out += chunk.toString();
      done();
    },
  });
  return { code: runBuild(args, dir, sink), out };
}

describe('leyyo-build schema', () => {
  test('[cli-t263] writes the SDL of the built package to dist/schema.graphql', () => {
    const dir = makePackage(CATALOG);
    const { code, out } = run(['schema'], dir);
    assert.equal(code, 0, out);
    assert.equal(out, `schema written: ${SCHEMA_FILE}\n`);
    const sdl = fs.readFileSync(path.join(dir, SCHEMA_FILE), 'utf8');
    assert.ok(sdl.includes('type Query {\n  bikes: [Bike!]\n}'), sdl);
    assert.ok(sdl.includes('type Bike {\n  model: String!\n  frameSizeCm: Float!\n}'), sdl);
  });

  test('[cli-t264] a package without @leyyo/graphql gets no schema', () => {
    const dir = makePackage(CATALOG, false);
    const { code, out } = run(['schema'], dir);
    assert.equal(code, 1);
    assert.ok(out.includes('@leyyo/graphql is not installed for the package'), out);
    assert.equal(fs.existsSync(path.join(dir, SCHEMA_FILE)), false);
  });

  test('[cli-t265] the package must be built first', () => {
    const result = graphqlSchema.write(makePackage(undefined));
    assert.ok(!result.isWritten);
    assert.ok(result.reason.includes('dist/index.js is missing'), result.reason);
  });

  test('[cli-t266] a package without a @GraphqlQuery fails with the reason', () => {
    const result = graphqlSchema.write(makePackage(NO_QUERY));
    assert.ok(!result.isWritten);
    assert.ok(result.reason.includes('needs at least one @GraphqlQuery'), result.reason);
  });

  test('[cli-t267] a folder without a package.json', () => {
    const dir = testKit.tempFolder({}).path;
    const { code, out } = run(['schema', '.'], dir);
    assert.equal(code, 1);
    assert.ok(out.startsWith('schema not written: no package.json in'), out);
  });

  test('[cli-t688] @leyyo/graphql is an optional peer of this package, never installed with it', () => {
    const own = JSON.parse(
      fs.readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    };
    assert.ok(own.peerDependencies?.['@leyyo/graphql'] !== undefined);
    assert.equal(own.peerDependenciesMeta?.['@leyyo/graphql']?.optional, true);
    for (const name of ['@leyyo/graphql', 'graphql']) {
      assert.equal(own.dependencies?.[name], undefined, name);
      assert.equal(own.optionalDependencies?.[name], undefined, name);
    }
  });
});
