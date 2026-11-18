import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The file `graphqlSchema.write` writes, relative to the package. */
export const SCHEMA_FILE = 'dist/schema.graphql';

/** What `graphqlSchema.write` did: the file it wrote, or why it wrote none. */
export type GraphqlSchemaResult =
  | { readonly isWritten: true; readonly file: string }
  | { readonly isWritten: false; readonly reason: string };

/**
 * Writes the GraphQL SDL of a package to a file without starting it, so a subgraph is published
 * from CI (`rover subgraph publish --schema dist/schema.graphql`, `wgc`). The SDL is the output of
 * the schema builder of `@leyyo/graphql` over the resolvers the package's decorators register: the
 * package's built entry is imported in a Node.js process of its own, which exits as soon as the file
 * is written, so timers the package starts on import never hold it and nothing of the package stays
 * in the caller's process. `@leyyo/graphql` and `graphql` are the package's own, found from its
 * folder; this package never depends on them.
 */
export interface GraphqlSchema {
  /**
   * Writes the SDL of the package in `dir` to `<dir>/dist/schema.graphql`: the resolvers its built
   * entry registers (every `@GraphqlResolver` class, as `graphqlEngine.create()` takes them by
   * default). The entry is `exports['.']` of its package.json, else `main`, else
   * `dist/index.js`; an application's `index.ts` registers its classes without starting it (its
   * `main.ts` starts it). Answers why nothing was written: no `@leyyo/graphql` in the package's
   * reach, no built entry, or an entry that fails to load or has no `@GraphqlQuery`.
   */
  write(dir: string): GraphqlSchemaResult;
}

/** What the child process prints before the reason it failed. */
const FAILED = 'LEYYO_SCHEMA_FAILED:';

/**
 * Imports `@leyyo/graphql` (`argv[1]`), `graphql` (`argv[2]`) and the package (`argv[3]`), writes
 * the SDL to `argv[4]` and exits at once; a failure is printed after `FAILED`. With
 * `@leyyo/graphql-federation` in reach (`argv[5]`, empty otherwise) the SDL is the subgraph's, with
 * its federation directives (`graphqlFederation.sdl()`, what `_service { sdl }` answers).
 */
const SCRIPT = `const done = (code) => process.exit(code);
try {
  const g = await import(process.argv[1]);
  const { printSchema } = await import(process.argv[2]);
  await import(process.argv[3]);
  const federation = process.argv[5] ? await import(process.argv[5]) : undefined;
  const sdl = federation
    ? federation.graphqlFederation.sdl()
    : printSchema(g.schemaBuilder.build(g.resolverClasses()));
  (await import('node:fs')).writeFileSync(process.argv[4], sdl + '\\n');
  done(0);
} catch (e) {
  process.stdout.write('${FAILED}' + (e instanceof Error ? e.message : String(e)), () => done(0));
}`;

class GraphqlSchemaImpl implements GraphqlSchema {
  write(dir: string): GraphqlSchemaResult {
    const json = this._package(dir);
    if (json === undefined) {
      return { isWritten: false, reason: `no package.json in ${dir}` };
    }
    const graphql = this._resolve(path.join(dir, 'package.json'), '@leyyo/graphql');
    if (graphql === undefined) {
      return {
        isWritten: false,
        reason: '@leyyo/graphql is not installed for the package; add it to its dependencies',
      };
    }
    const graphqlJs = this._resolve(graphql, 'graphql');
    if (graphqlJs === undefined) {
      return { isWritten: false, reason: 'graphql (the peer of @leyyo/graphql) is not installed' };
    }
    const entry = path.join(dir, this._entryOf(json));
    if (!fs.existsSync(entry)) {
      return {
        isWritten: false,
        reason: `the built entry ${path.relative(dir, entry)} is missing; run it after tsc`,
      };
    }
    const federation = this._resolve(path.join(dir, 'package.json'), '@leyyo/graphql-federation');
    const file = path.join(dir, SCHEMA_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        SCRIPT,
        pathToFileURL(graphql).href,
        pathToFileURL(graphqlJs).href,
        pathToFileURL(entry).href,
        file,
        federation === undefined ? '' : pathToFileURL(federation).href,
      ],
      { cwd: dir, encoding: 'utf8' },
    );
    const output = result.stdout;
    const at = output.indexOf(FAILED);
    if (at !== -1) {
      return { isWritten: false, reason: output.slice(at + FAILED.length) };
    }
    if (result.status !== 0 || !fs.existsSync(file)) {
      return {
        isWritten: false,
        reason: `the package did not load (exit ${String(result.status)}): ${result.stderr.trim()}`,
      };
    }
    return { isWritten: true, file };
  }

  /** The package.json of `dir`; `undefined` when it has none. */
  private _package(dir: string): PackageJson | undefined {
    const file = path.join(dir, 'package.json');
    return fs.existsSync(file)
      ? (JSON.parse(fs.readFileSync(file, 'utf8')) as PackageJson)
      : undefined;
  }

  /** The built entry of a package, relative to it: `exports['.']`, `main` or `dist/index.js`. */
  private _entryOf(json: PackageJson): string {
    const dot = typeof json.exports === 'string' ? json.exports : json.exports?.['.'];
    const entry = typeof dot === 'string' ? dot : (dot?.['import'] ?? dot?.['default']);
    return entry ?? json.main ?? 'dist/index.js';
  }

  /** The file `name` resolves to from `from` (a file), as Node.js finds it; `undefined` if none. */
  private _resolve(from: string, name: string): string | undefined {
    try {
      return createRequire(from).resolve(name);
    } catch {
      return undefined;
    }
  }
}

/** The fields of a package.json `graphqlSchema` reads. */
interface PackageJson {
  readonly main?: string;
  readonly exports?:
    string | Readonly<Record<string, string | Readonly<Record<string, string>> | undefined>>;
}

/** Writes the GraphQL SDL of a package without starting it. */
export const graphqlSchema: GraphqlSchema = new GraphqlSchemaImpl();
