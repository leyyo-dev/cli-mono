import fs from 'node:fs';
import path from 'node:path';
import { dependencyFile } from '@leyyo/cli-manifest';
import type { Shell } from '../shell.ts';
import { packageDirs } from './files.ts';
import { leaves, satisfies } from './version.ts';
import { jsonFile } from './json-file.ts';
import { ownPackage } from './own-package.ts';
import { registryArgs } from './registry-args.ts';

const KINDS = ['dependencies', 'peerDependencies', 'devDependencies'] as const;
type DependencyKind = (typeof KINDS)[number];

/** Where a package.json of the project names a dependency, and with which range. */
export interface DependencyUse {
  /** The package.json, relative to the root (`workspaces/base/package.json`). */
  readonly file: string;
  readonly kind: DependencyKind;
  readonly range: string;
}

/** An installed copy of a dependency. */
export interface DependencyCopy {
  readonly version: string;
  /** The folder in `node_modules`, relative to the root. */
  readonly dir: string;
}

/** What `dependencyInfo` knows about one dependency of a scope. */
export interface DependencyInfo {
  readonly name: string;
  readonly uses: readonly DependencyUse[];
  /** Its copies in `node_modules`; more than one breaks the `one` rule. */
  readonly copies: readonly DependencyCopy[];
  /** The version of the registry; `undefined` when it could not be asked. */
  readonly latest: string | undefined;
  /** A package of the project itself, linked inside it. */
  readonly isOwn: boolean;
  /** The registry's version is outside a range of it (a major, a minor on 0.x). */
  readonly isOutdated: boolean;
  /** More than one copy is installed (`one`). */
  readonly isDuplicate: boolean;
}

/** Options of `dependencyInfo` and `updateDependencies`. */
export interface DependencyOptions {
  /** The npm scope whose packages are looked at; `@leyyo` by default. */
  readonly scope?: string;
  /** The registry URL to ask; the one of `.npmrc` by default. */
  readonly registry?: string;
}

/** A range raised by `updateDependencies`. */
export interface DependencyChange extends DependencyUse {
  readonly name: string;
  readonly next: string;
  /**
   * The peers of the scope the new version needs and the project would not get (`@leyyo/core
   * ^3.0.0, the project gets 2.0.261`): the change is held back, not written, until they fit.
   */
  readonly misfits?: readonly string[];
}

/** Options of `updateDependencies`. */
export interface UpdateOptions extends DependencyOptions {
  /** Answers the changes without writing them. */
  readonly isDryRun?: boolean;
  /** Runs `npm install` after a change; `true` by default. */
  readonly isInstall?: boolean;
}

/** The package.json files of the project: the root and every workspace. */
export function packageFiles(root: string): string[] {
  const dirs = new Set([root, ...packageDirs(root)]);
  return [...dirs].map((d) => path.join(d, 'package.json')).filter((f) => fs.existsSync(f));
}

/** Every copy of the scope's packages in the `node_modules` folders of the project. */
export function installedCopies(root: string, scope: string): Map<string, DependencyCopy[]> {
  const found = new Map<string, DependencyCopy[]>();
  const seen = new Set<string>();
  const walk = (modules: string): void => {
    if (!fs.existsSync(modules)) {
      return;
    }
    for (const entry of fs.readdirSync(modules)) {
      const dirs = entry.startsWith('@')
        ? fs.readdirSync(path.join(modules, entry)).map((n) => path.join(modules, entry, n))
        : [path.join(modules, entry)];
      for (const dir of dirs) {
        const real = fs.realpathSync(dir);
        if (seen.has(real)) {
          continue;
        }
        seen.add(real);
        // A copy of the scope with a broken package.json is told (`dependencyFile.collect`).
        const json = path.relative(modules, dir).startsWith(`${scope}/`)
          ? dependencyFile.read(dir, 'package.json')
          : jsonFile.read(path.join(dir, 'package.json'));
        const name = json?.['name'];
        if (typeof name === 'string' && name.startsWith(`${scope}/`)) {
          const copy = { version: String(json?.['version']), dir: path.relative(root, dir) };
          found.set(name, [...(found.get(name) ?? []), copy]);
        }
        // A link (a workspace) is the project's own folder; its node_modules are walked from it.
        if (!fs.lstatSync(dir).isSymbolicLink()) {
          walk(path.join(dir, 'node_modules'));
        }
      }
    }
  };
  for (const dir of new Set([root, ...packageDirs(root)])) {
    walk(path.join(dir, 'node_modules'));
  }
  return found;
}

function latestOf(
  shell: Shell,
  name: string,
  root: string,
  registry: string | undefined,
): string | undefined {
  try {
    const args = ['view', name, 'version', '--loglevel', 'error'];
    const version = shell.capture(
      'npm',
      registry === undefined ? args : [...args, ...registryArgs(name, registry)],
      root,
    );
    return /^\d+\.\d+\.\d+/.test(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The dependencies of the project in a scope (`@leyyo` by default): where they are named, with
 * which ranges, their installed copies and the registry's version, so ranges it is outside of
 * and second copies (`one`) are found.
 */
export function dependencyInfo(
  shell: Shell,
  root: string,
  options: DependencyOptions = {},
): DependencyInfo[] {
  ownPackage.check(root);
  const scope = options.scope ?? '@leyyo';
  const files = packageFiles(root);
  const own = new Set(
    files.map((f) => jsonFile.read(f)?.['name']).filter((n) => typeof n === 'string'),
  );
  const uses = new Map<string, DependencyUse[]>();
  for (const file of files) {
    const json = jsonFile.read(file) ?? {};
    for (const kind of KINDS) {
      for (const [name, range] of Object.entries((json[kind] ?? {}) as Record<string, string>)) {
        if (name.startsWith(`${scope}/`)) {
          const use = { file: path.relative(root, file), kind, range };
          uses.set(name, [...(uses.get(name) ?? []), use]);
        }
      }
    }
  }
  const copies = installedCopies(root, scope);
  const names = [...new Set([...uses.keys(), ...copies.keys()])].sort();
  return names.map((name) => {
    const isOwn = own.has(name);
    const latest = isOwn ? undefined : latestOf(shell, name, root, options.registry);
    const named = uses.get(name) ?? [];
    const isOutdated =
      latest !== undefined &&
      named.some((u) => {
        return leaves(latest, u.range);
      });
    const found = copies.get(name) ?? [];
    return {
      name,
      uses: named,
      copies: found,
      latest,
      isOwn,
      isOutdated,
      isDuplicate: found.length > 1,
    };
  });
}

/**
 * Raises every range of the scope's packages that the registry's version is outside of (a major,
 * a minor on 0.x) to `^<version>`; a newer version inside a range is fine, in every package.json
 * of the project; links (`*`) and the project's own packages stay. The packages move together: a
 * raise whose new version needs a peer of the scope the project would not get (its peer range
 * misses the version the project ends up with) is held back with its `misfits`, and nothing of
 * that package is written. Then runs `npm install`, unless `isInstall` is `false`. Answers the
 * changes, the held ones too.
 */
export function updateDependencies(
  shell: Shell,
  root: string,
  options: UpdateOptions = {},
): DependencyChange[] {
  const raised: DependencyChange[] = [];
  const infos = dependencyInfo(shell, root, options);
  for (const info of infos) {
    if (info.latest === undefined || info.isOwn) {
      continue;
    }
    for (const use of info.uses) {
      if (leaves(info.latest, use.range)) {
        raised.push({ ...use, name: info.name, next: `^${info.latest}` });
      }
    }
  }
  // The version of each package the project gets after the update: the registry's, which every
  // range accepts once raised; the installed one when the registry could not be asked.
  const targets = new Map<string, string>();
  for (const info of infos) {
    const version = info.latest ?? info.copies[0]?.version;
    if (version !== undefined && !info.isOwn) {
      targets.set(info.name, version);
    }
  }
  const scope = options.scope ?? '@leyyo';
  const misfitsOf = new Map<string, string[]>();
  for (const name of new Set(raised.map((c) => c.name))) {
    const version = targets.get(name) ?? '';
    const found: string[] = [];
    for (const [peer, range] of Object.entries(
      peersOf(shell, `${name}@${version}`, root, options.registry),
    )) {
      const target = targets.get(peer);
      if (peer.startsWith(`${scope}/`) && target !== undefined && !satisfies(target, range)) {
        found.push(`${peer} ${range}, the project gets ${target}`);
      }
    }
    misfitsOf.set(name, found);
  }
  const all = raised.map((c) => {
    const misfits = misfitsOf.get(c.name) ?? [];
    return misfits.length === 0 ? c : { ...c, misfits };
  });
  const changes = all.filter((c) => c.misfits === undefined);
  if (options.isDryRun === true || changes.length === 0) {
    return all;
  }
  for (const file of new Set(changes.map((c) => c.file))) {
    const full = path.join(root, file);
    const json = jsonFile.read(full) ?? {};
    for (const change of changes.filter((c) => c.file === file)) {
      (json[change.kind] as Record<string, string>)[change.name] = change.next;
    }
    fs.writeFileSync(full, `${JSON.stringify(json, null, 2)}\n`);
  }
  if (options.isInstall !== false) {
    shell.run('npm', ['install'], root);
  }
  return all;
}

/** The peer dependencies of a package version on the registry; none when it cannot be asked. */
function peersOf(
  shell: Shell,
  spec: string,
  root: string,
  registry: string | undefined,
): Readonly<Record<string, string>> {
  try {
    const args = ['view', spec, 'peerDependencies', '--json', '--loglevel', 'error'];
    const output = shell.capture(
      'npm',
      registry === undefined ? args : [...args, ...registryArgs(spec, registry)],
      root,
    );
    const parsed: unknown = JSON.parse(output === '' ? '{}' : output);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? Object.fromEntries(
          Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
        )
      : {};
  } catch {
    return {};
  }
}
