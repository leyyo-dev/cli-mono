import fs from 'node:fs';
import path from 'node:path';
import type { ManifestProblem } from './checks.ts';
import { builtManifest } from './built-manifest.ts';
import { dependencyFile } from './dependency-file.ts';
import { readManifest } from './extract.ts';
import { installedDir } from './installed.ts';
import type { Manifest } from './manifest.ts';

const KINDS = ['dependencies', 'peerDependencies', 'devDependencies'];

/**
 * The manifests of the dependencies of the package in `dir` that have one: a package installed
 * from the registry by its `dist/leyyo.manifest.json`, a package of the same monorepo (a link)
 * read from its sources. Packages without a manifest are left out, and so is one whose manifest or
 * package.json cannot be read: `dependencyFile.collect` tells of it (common-2069).
 */
export function dependencyManifests(dir: string): Manifest[] {
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const names = new Set(KINDS.flatMap((k) => Object.keys(json[k] ?? {})));
  const manifests: Manifest[] = [];
  for (const name of [...names].sort()) {
    const installed = installedDir(dir, name);
    if (installed === undefined) {
      continue;
    }
    const real = fs.realpathSync(installed);
    // Read for every dependency, so a broken package.json is told also of one without a manifest.
    if (dependencyFile.read(real, 'package.json') === undefined) {
      continue;
    }
    const isLinked = !real.split(path.sep).includes('node_modules');
    const manifest =
      isLinked && fs.existsSync(path.join(real, 'src'))
        ? readManifest(real)
        : builtManifest.read(real);
    if (manifest !== undefined) {
      manifests.push(manifest);
    }
  }
  return manifests;
}

/**
 * Problems across packages: an FQN the package defines twice, or one a dependency defines too;
 * the runtime fails on them only when both are loaded (`leyyo.core.fqn.duplicated`).
 */
export function crossProblems(manifest: Manifest, deps: readonly Manifest[]): ManifestProblem[] {
  const owners = new Map<string, string>();
  for (const dep of deps) {
    for (const e of dep.entries) {
      if (e.fqn !== undefined) {
        owners.set(e.fqn, dep.package.name);
      }
    }
  }
  const problems: ManifestProblem[] = [];
  const seen = new Map<string, string>();
  for (const e of manifest.entries) {
    if (e.fqn === undefined) {
      continue;
    }
    const other = owners.get(e.fqn);
    const twice = seen.get(e.fqn);
    if (other !== undefined) {
      problems.push({
        rule: 'leyyo.core.fqn.duplicated',
        file: e.file,
        message: `${e.name} has the FQN ${e.fqn}, which ${other} defines too`,
      });
    } else if (twice !== undefined) {
      problems.push({
        rule: 'leyyo.core.fqn.duplicated',
        file: e.file,
        message: `${e.name} and ${twice} have the same FQN ${e.fqn}`,
      });
    }
    seen.set(e.fqn, e.name);
  }
  return problems;
}
