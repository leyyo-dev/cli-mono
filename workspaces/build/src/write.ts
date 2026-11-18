import fs from 'node:fs';
import path from 'node:path';
import { MANIFEST_FILE, readManifest, unfilledFields } from '@leyyo/cli-manifest';
import { bundleAssets } from './bundle-assets.ts';
import { graphqlSchema } from './schema.ts';

/** Writes the manifest of the package in `dir` to `dist/leyyo.manifest.json`; answers the file. */
export function writeManifest(dir: string): string {
  const file = path.join(dir, MANIFEST_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(readManifest(dir), null, 2)}\n`);
  return file;
}

/**
 * The command line of `leyyo-build`: `leyyo-build manifest [dir]` writes the manifest of the
 * package in `dir` (the current folder by default); it fails, writing nothing, while a `@Field()`
 * of the package is still empty (`leyyo fill`). `leyyo-build assets <out> [dir]` puts the assets of
 * the application in `dir` and of its packages next to a bundle in `<out>` (`bundleAssets`).
 * `leyyo-build schema [dir]` writes the GraphQL SDL of the package in `dir` to
 * `dist/schema.graphql` from its built entry (`graphqlSchema`); it fails when it cannot.
 * Answers the exit code.
 */
export function runBuild(
  args: readonly string[],
  cwd: string,
  out: NodeJS.WritableStream = process.stdout,
): number {
  const [command, first, second] = args;
  if (command === 'assets' && first !== undefined) {
    const result = bundleAssets.copy(path.resolve(cwd, second ?? '.'), path.resolve(cwd, first));
    out.write(
      `assets copied: ${[...result.packages, ...(result.isAppCopied ? ['(application)'] : [])].join(', ') || 'none'}\n`,
    );
    return 0;
  }
  if (command === 'schema') {
    const result = graphqlSchema.write(path.resolve(cwd, first ?? '.'));
    if (!result.isWritten) {
      out.write(`schema not written: ${result.reason}\n`);
      return 1;
    }
    out.write(`schema written: ${path.relative(cwd, result.file)}\n`);
    return 0;
  }
  if (command !== 'manifest') {
    out.write(
      'usage: leyyo-build manifest [dir] | leyyo-build assets <out> [dir] | leyyo-build schema [dir]\n',
    );
    return command === undefined || command === 'help' ? 0 : 1;
  }
  const dir = first;
  const root = path.resolve(cwd, dir ?? '.');
  const unfilled = unfilledFields(root);
  if (unfilled.length > 0) {
    for (const problem of unfilled) {
      out.write(`${problem.file}:${String(problem.line)} ${problem.message}\n`);
    }
    return 1;
  }
  const file = writeManifest(root);
  out.write(`manifest written: ${path.relative(cwd, file)}\n`);
  return 0;
}
