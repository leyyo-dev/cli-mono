import fs from 'node:fs';
import path from 'node:path';
import { readManifest } from './extract.ts';
import { unfilledFields } from './fill.ts';

/** The file of the manifest in a package: `dist/leyyo.manifest.json` (`cli.3.5`). */
export const MANIFEST_FILE = path.join('dist', 'leyyo.manifest.json');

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
 * of the package is still empty (`leyyo fill`). Answers the exit code.
 */
export function runBuild(
  args: readonly string[],
  cwd: string,
  out: NodeJS.WritableStream = process.stdout,
): number {
  const [command, dir] = args;
  if (command !== 'manifest') {
    out.write('usage: leyyo-build manifest [dir]\n');
    return command === undefined || command === 'help' ? 0 : 1;
  }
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
