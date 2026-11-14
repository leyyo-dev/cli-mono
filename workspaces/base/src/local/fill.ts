import fs from 'node:fs';
import path from 'node:path';
import { dependencyManifests } from '../manifest/deps.ts';
import { fillTypes, type FillOptions, type FillResult } from '../manifest/fill.ts';
import type { Shell } from '../shell.ts';

/** What `leyyo fill` did, or would do, in one package. */
export interface FillReport {
  /** The package folder, relative to `pwd` (`.` for the package itself). */
  readonly workspace: string;
  readonly result: FillResult;
}

/**
 * Runs `fillTypes` on each package folder with the manifests of its dependencies, then formats
 * the written files with the Prettier of the project (skipped without a shell or without one).
 */
export function fillPackages(
  dirs: readonly string[],
  pwd: string,
  options: FillOptions,
  shell?: Shell,
): FillReport[] {
  const reports = dirs.map((dir) => ({
    workspace: path.relative(pwd, dir) || '.',
    result: fillTypes(dir, dependencyManifests(dir), options),
  }));
  const files = reports.flatMap((r) => r.result.files);
  const [first] = dirs;
  if (shell !== undefined && files.length > 0 && first !== undefined) {
    for (let at = first; ; at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, 'node_modules', '.bin', 'prettier'))) {
        shell.run('npx', ['prettier', '--write', '--log-level=warn', ...files], at);
        break;
      }
      if (path.dirname(at) === at) {
        break;
      }
    }
  }
  return reports;
}
