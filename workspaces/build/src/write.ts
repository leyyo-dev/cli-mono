import fs from 'node:fs';
import path from 'node:path';
import { namespaceTool } from '@leyyo/core';
import { MANIFEST_FILE, packageNamespace, readManifest, unfilledFields } from '@leyyo/cli-manifest';
import { bundleAssets } from './bundle-assets.ts';
import { llmsDoc } from './llms.ts';
import { graphqlSchema } from './schema.ts';

/**
 * Writes the manifest of the package in `dir` to `dist/leyyo.manifest.json`, and its `llms.md`
 * next to it (`dist/llms.md`, cli-416); answers the manifest file.
 */
export function writeManifest(dir: string): string {
  const file = path.join(dir, MANIFEST_FILE);
  const manifest = readManifest(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  llmsDoc.write(dir, manifest);
  return file;
}

/**
 * Checks the derived namespace of the package in `dir` against the lock of its package.json
 * (common-220) and writes the lock when it is missing, or when `isRename` confirms a new one.
 * Answers the lines to report when the derivation left the lock; nothing then is written.
 * A prefix written in `src/namespace.ts` always wins and is not locked.
 */
export function checkNamespace(dir: string, isRename: boolean): readonly string[] {
  const current = packageNamespace.of(dir);
  if (current?.derivedFrom === undefined) {
    return [];
  }
  const lock = packageNamespace.lockOf(dir);
  const warning = isRename
    ? undefined
    : namespaceTool.check(current.derivedFrom, current.prefix, lock);
  if (warning !== undefined) {
    const fix = warning.params['fix'];
    return [
      `${warning.message} (${warning.key})`,
      ...(typeof fix === 'string' ? fix.split('\n').map((line) => `  ${line}`) : []),
    ];
  }
  if (lock?.prefix !== current.prefix || lock.derivedFrom !== current.derivedFrom) {
    packageNamespace.writeLock(dir, current);
  }
  return [];
}

/**
 * The command line of `leyyo-build`: `leyyo-build manifest [dir] [--rename-namespace]` writes the
 * manifest of the package in `dir` (the current folder by default); it fails, writing nothing,
 * while a `@Field()` of the package is still empty (`leyyo fill`), or while its derived namespace
 * left the lock of its package.json (`checkNamespace`; `--rename-namespace` confirms the new one). `leyyo-build assets <out> [dir]` puts the assets of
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
  const isRename = args.includes('--rename-namespace');
  const [command, first, second] = args.filter((a) => a !== '--rename-namespace');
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
      'usage: leyyo-build manifest [dir] [--rename-namespace] | leyyo-build assets <out> [dir] | leyyo-build schema [dir]\n',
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
  const changed = checkNamespace(root, isRename);
  if (changed.length > 0) {
    for (const line of changed) {
      out.write(`${line}\n`);
    }
    return 1;
  }
  const file = writeManifest(root);
  out.write(`manifest written: ${path.relative(cwd, file)}\n`);
  return 0;
}
