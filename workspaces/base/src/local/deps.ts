import fs from 'node:fs';
import path from 'node:path';
import { compareVersions } from '../project.ts';
import type { Shell } from '../shell.ts';
import { packageDirs } from './files.ts';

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
  /** A range of it is below the registry's version (`npm.2.1`). */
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
}

/** Options of `updateDependencies`. */
export interface UpdateOptions extends DependencyOptions {
  /** Answers the changes without writing them. */
  readonly isDryRun?: boolean;
  /** Runs `npm install` after a change; `true` by default. */
  readonly isInstall?: boolean;
}

type Json = Record<string, unknown>;

function readJson(file: string): Json | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
  } catch {
    return undefined;
  }
}

/** The package.json files of the project: the root and every workspace. */
function packageFiles(root: string): string[] {
  const dirs = new Set([root, ...packageDirs(root)]);
  return [...dirs].map((d) => path.join(d, 'package.json')).filter((f) => fs.existsSync(f));
}

/** The lowest version a range allows: `^4.1.33` → `4.1.33`; `undefined` for `*` and tags. */
function minimumOf(range: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:-[\w.]+)?)/.exec(range)?.[1];
}

/** Every copy of the scope's packages in the `node_modules` folders of the project. */
function copiesOf(root: string, scope: string): Map<string, DependencyCopy[]> {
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
        const json = readJson(path.join(dir, 'package.json'));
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
      registry === undefined ? args : [...args, '--registry', registry],
      root,
    );
    return /^\d+\.\d+\.\d+/.test(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The dependencies of the project in a scope (`@leyyo` by default): where they are named, with
 * which ranges, their installed copies and the registry's version, so ranges below it (`npm.2.1`)
 * and second copies (`one`) are found.
 */
export function dependencyInfo(
  shell: Shell,
  root: string,
  options: DependencyOptions = {},
): DependencyInfo[] {
  const scope = options.scope ?? '@leyyo';
  const files = packageFiles(root);
  const own = new Set(files.map((f) => readJson(f)?.['name']).filter((n) => typeof n === 'string'));
  const uses = new Map<string, DependencyUse[]>();
  for (const file of files) {
    const json = readJson(file) ?? {};
    for (const kind of KINDS) {
      for (const [name, range] of Object.entries((json[kind] ?? {}) as Record<string, string>)) {
        if (name.startsWith(`${scope}/`)) {
          const use = { file: path.relative(root, file), kind, range };
          uses.set(name, [...(uses.get(name) ?? []), use]);
        }
      }
    }
  }
  const copies = copiesOf(root, scope);
  const names = [...new Set([...uses.keys(), ...copies.keys()])].sort();
  return names.map((name) => {
    const isOwn = own.has(name);
    const latest = isOwn ? undefined : latestOf(shell, name, root, options.registry);
    const named = uses.get(name) ?? [];
    const isOutdated =
      latest !== undefined &&
      named.some((u) => {
        const minimum = minimumOf(u.range);
        return minimum !== undefined && compareVersions(minimum, latest) < 0;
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
 * Raises every range of the scope's packages that is below the registry's version to
 * `^<version>` (`npm.2.1`), in every package.json of the project; links (`*`) and the project's
 * own packages stay. Then runs `npm install`, unless `isInstall` is `false`. Answers the changes.
 */
export function updateDependencies(
  shell: Shell,
  root: string,
  options: UpdateOptions = {},
): DependencyChange[] {
  const changes: DependencyChange[] = [];
  for (const info of dependencyInfo(shell, root, options)) {
    if (info.latest === undefined || info.isOwn) {
      continue;
    }
    for (const use of info.uses) {
      const minimum = minimumOf(use.range);
      if (minimum !== undefined && compareVersions(minimum, info.latest) < 0) {
        changes.push({ ...use, name: info.name, next: `^${info.latest}` });
      }
    }
  }
  if (options.isDryRun === true || changes.length === 0) {
    return changes;
  }
  for (const file of new Set(changes.map((c) => c.file))) {
    const full = path.join(root, file);
    const json = readJson(full) ?? {};
    for (const change of changes.filter((c) => c.file === file)) {
      (json[change.kind] as Record<string, string>)[change.name] = change.next;
    }
    fs.writeFileSync(full, `${JSON.stringify(json, null, 2)}\n`);
  }
  if (options.isInstall !== false) {
    shell.run('npm', ['install'], root);
  }
  return changes;
}
