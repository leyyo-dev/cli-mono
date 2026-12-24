import fs from 'node:fs';
import path from 'node:path';
import type { ManifestProblem } from './checks.ts';
import { builtManifest } from './built-manifest.ts';
import { dependencyFile } from './dependency-file.ts';
import { readManifest } from './extract.ts';
import { installedDir } from './installed.ts';
import type { Manifest, ManifestEntry } from './manifest.ts';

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
  const seen = new Map<string, ManifestEntry>();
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
        message: sameFqnText(e, twice, e.fqn, manifest.fqnPrefix),
      });
    }
    seen.set(e.fqn, e);
  }
  return problems;
}

/** Two objects of a package with one FQN: where each is, and how one gets an FQN of its own. */
function sameFqnText(
  e: ManifestEntry,
  other: ManifestEntry,
  fqn: string,
  prefix: string | undefined,
): string {
  const at = (o: ManifestEntry): string => `${o.name} (${o.file}:${String(o.line)})`;
  const text = `${at(e)} and ${at(other)} have the same FQN ${fqn}; the start fails once both are loaded`;
  // The name the FQN ends in: the one of the class, or the one written (`FQN.of('NewReview')`).
  const last = fqn.slice(fqn.lastIndexOf('.') + 1);
  if (e.name !== other.name || prefix === undefined || fqn !== `${prefix}.${last}`) {
    return `${text}. Give one of them another FQN`;
  }
  // The folders of the two files, from the package down: the first that only this one has.
  const folders = other.file.split('/');
  const area = e.file
    .split('/')
    .slice(0, -1)
    .find((f, index) => f !== folders[index] && /^[a-z][\w-]*$/.test(f));
  const byName = `FQN.of('${area === undefined ? 'Other' : upperFirst(area)}${last}')`;
  if (last !== e.name) {
    return `${text}. Both are given the name ${last}: write ${byName} on one of them`;
  }
  return `${text}: @Fqn(FQN) names a class by the namespace and its name alone, whatever its folder. ${
    area === undefined
      ? `Write ${byName} in place of FQN on one of them`
      : `Write FQN.sub('${area}') in place of FQN on ${e.file} (${prefix}.${area}.${e.name}), or ${byName}`
  }`;
}

/** `back-office` → `BackOffice`. */
function upperFirst(folder: string): string {
  return folder.replace(/(?:^|-)(\w)/g, (_all, letter: string) => letter.toUpperCase());
}
