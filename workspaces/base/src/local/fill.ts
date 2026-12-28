import path from 'node:path';
import {
  dependencyManifests,
  type FillOptions,
  type FillResult,
  fillTypes,
} from '@leyyo/cli-manifest';
import { projectPrettier } from './prettier.ts';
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
  if (first !== undefined) {
    projectPrettier.format(first, files, shell);
  }
  return reports;
}
