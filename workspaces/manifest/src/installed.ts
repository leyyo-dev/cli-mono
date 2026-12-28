import fs from 'node:fs';
import path from 'node:path';

/** The file of the manifest in a package: `dist/leyyo.manifest.json` (`cli.3.5`). */
export const MANIFEST_FILE = path.join('dist', 'leyyo.manifest.json');

/**
 * The file of the summary of the manifest in a package: `dist/leyyo.summary.json`, what a running
 * service reads at its start (`manifestSummaries`).
 */
export const SUMMARY_FILE = path.join('dist', 'leyyo.summary.json');

/** The folder of package `name` as Node.js finds it from `dir`: `node_modules/<name>` there or above. */
export function installedDir(dir: string, name: string): string | undefined {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    const candidate = path.join(at, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
    if (path.dirname(at) === at) {
      return undefined;
    }
  }
}

/** `installedDir` with its links resolved: the own folder of a package of the same monorepo. */
export function linkedDir(dir: string, name: string): string | undefined {
  const installed = installedDir(dir, name);
  return installed === undefined ? undefined : fs.realpathSync(installed);
}
