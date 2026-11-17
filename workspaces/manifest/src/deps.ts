import fs from 'node:fs';
import path from 'node:path';
import type { ManifestProblem } from './checks.ts';
import { readManifest } from './extract.ts';
import type { Manifest } from './manifest.ts';

/** The file of the manifest in a package: `dist/leyyo.manifest.json` (`cli.3.5`). */
export const MANIFEST_FILE = path.join('dist', 'leyyo.manifest.json');

const KINDS = ['dependencies', 'peerDependencies', 'devDependencies'];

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

/**
 * The manifests of the dependencies of the package in `dir` that have one: a package installed
 * from the registry by its `dist/leyyo.manifest.json`, a package of the same monorepo (a link)
 * read from its sources. Packages without a manifest are left out.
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
    const isLinked = !real.split(path.sep).includes('node_modules');
    const file = path.join(real, MANIFEST_FILE);
    if (isLinked && fs.existsSync(path.join(real, 'src'))) {
      manifests.push(readManifest(real));
    } else if (fs.existsSync(file)) {
      manifests.push(JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest);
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
