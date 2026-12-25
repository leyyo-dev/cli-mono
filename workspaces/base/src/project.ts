import fs from 'node:fs';
import path from 'node:path';
import { stagedFileOf } from './local/git.ts';
import { compareSemver, isAbove } from './local/version.ts';
import type { Shell } from './shell.ts';

/** One published package of a project: a workspace, or a library inside an Angular workspace. */
export interface PackageInfo {
  readonly name: string;
  readonly version: string;
  /** The folder of its package.json. */
  readonly dir: string;
  /** Its dependencies of every kind (dependencies, peer, dev), by name. */
  readonly ranges: Readonly<Record<string, string>>;
}

/** What git says about a project. */
export interface GitState {
  /** Changed, staged or untracked files. */
  readonly dirty: number;
  /** Commits not pushed and not pulled; `undefined` without an upstream. */
  readonly ahead: number | undefined;
  readonly behind: number | undefined;
}

interface PackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly workspaces?: readonly string[];
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

const KINDS = ['dependencies', 'peerDependencies', 'devDependencies'] as const;

/**
 * A project of the cluster: a folder with a package.json, usually a monorepo. Its packages are
 * its workspaces (the libraries of an Angular workspace inside it), or itself.
 */
export class Project {
  readonly name: string;
  readonly pwd: string;
  /** Projects whose packages this one uses. */
  ancestors: Project[] = [];
  /** Projects that use the packages of this one. */
  descendants: Project[] = [];
  /** Changed by the developer: uncommitted files or a staged message. */
  isChanged = false;
  /**
   * Committed but not published: commits not pushed, or a version of its packages the registry
   * lacks (`leyyo commit` without `leyyo publish`); read by the cluster's publish.
   */
  isPending = false;
  /** Uses a project that will be published; it publishes too when a new version leaves its ranges. */
  isAffected = false;
  /** The projects whose publish makes this one publish. */
  affectedBy: Project[] = [];
  git: GitState | undefined;
  private _packages: PackageInfo[] = [];

  constructor(pwd: string) {
    this.pwd = pwd;
    const root = readJson(path.join(pwd, 'package.json'));
    this.name = root?.name ?? path.basename(pwd);
    this.reload();
  }

  /** Whether the folder is a project: it has a package.json. */
  static isProject(pwd: string): boolean {
    return fs.existsSync(path.join(pwd, 'package.json'));
  }

  /** Its published packages. */
  get packages(): readonly PackageInfo[] {
    return this._packages;
  }

  /** The highest version of its packages; `undefined` without any. */
  get version(): string | undefined {
    return this._packages
      .map((p) => p.version)
      .sort(compareVersions)
      .at(-1);
  }

  /** Names of the packages of other projects it uses. */
  get uses(): ReadonlySet<string> {
    const own = new Set(this._packages.map((p) => p.name));
    return new Set(this._packages.flatMap((p) => Object.keys(p.ranges)).filter((n) => !own.has(n)));
  }

  /** Reads the package.json files again, e.g. after a version bump. */
  reload(): void {
    this._packages = packagesOf(this.pwd);
  }

  /** The message staged for the next commit (`leyyo stage`), kept in `.git`. */
  get staged(): string | undefined {
    const file = this._stagedFile;
    return file !== undefined && fs.existsSync(file)
      ? fs.readFileSync(file, 'utf8').trim() || undefined
      : undefined;
  }

  /** Stages a commit message, or drops it with `undefined`. */
  stage(message: string | undefined): void {
    const file = this._stagedFile;
    if (file === undefined) {
      return;
    }
    if (message === undefined) {
      fs.rmSync(file, { force: true });
    } else {
      fs.writeFileSync(file, `${message}\n`);
    }
  }

  /** Reads what git says about it; nothing for a folder that is not a repository. */
  readGit(shell: Shell): void {
    if (!fs.existsSync(path.join(this.pwd, '.git'))) {
      this.git = undefined;
      return;
    }
    const dirty = shell
      .capture('git', ['status', '--porcelain'], this.pwd)
      .split('\n')
      .filter((l) => l.trim() !== '').length;
    let ahead: number | undefined;
    let behind: number | undefined;
    try {
      const [left, right] = shell
        .capture('git', ['rev-list', '--left-right', '--count', '@{u}...HEAD'], this.pwd)
        .split(/\s+/)
        .map(Number);
      behind = left;
      ahead = right;
    } catch {
      // No upstream: nothing pushed or pulled to count.
    }
    this.git = { dirty, ahead, behind };
    this.isChanged = dirty > 0 || this.staged !== undefined;
  }

  /**
   * The ranges of the project that the given versions are above, as `name@version` (never `*`,
   * `workspace:`, `file:` and other specifiers that are no version range, `isAbove`). A version
   * below a range is an older checkout of the used project, never a reason to lower the range.
   */
  leftBy(versions: ReadonlyMap<string, string>): string[] {
    const left = new Set<string>();
    for (const pkg of this._packages) {
      for (const [name, version] of versions) {
        const range = pkg.ranges[name];
        if (range !== undefined && isAbove(version, range)) {
          left.add(`${name}@${version}`);
        }
      }
    }
    return [...left];
  }

  /**
   * Sets the range `^<version>` in every package.json of the project whose range the version
   * is above, e.g. after it was published; a range that holds it, one that needs a newer version
   * and specifiers that are no version range (`*`, `workspace:`, `file:`) stay.
   */
  useVersions(versions: ReadonlyMap<string, string>): void {
    for (const pkg of this._packages) {
      const file = path.join(pkg.dir, 'package.json');
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      let isChanged = false;
      for (const kind of KINDS) {
        const ranges = json[kind] as Record<string, string> | undefined;
        for (const [name, version] of versions) {
          const current = ranges?.[name];
          if (ranges !== undefined && current !== undefined && isAbove(version, current)) {
            ranges[name] = `^${version}`;
            isChanged ||= current !== ranges[name];
          }
        }
      }
      if (isChanged) {
        fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
      }
    }
    this.reload();
  }

  private get _stagedFile(): string | undefined {
    return stagedFileOf(this.pwd);
  }
}

function readJson(file: string): PackageJson | undefined {
  return fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as PackageJson)
    : undefined;
}

function infoOf(dir: string, json: PackageJson): PackageInfo | undefined {
  if (json.name === undefined || json.version === undefined) {
    return undefined;
  }
  const ranges: Record<string, string> = {};
  for (const kind of KINDS) {
    Object.assign(ranges, json[kind]);
  }
  return { name: json.name, version: json.version, dir, ranges };
}

/** The packages of a project: its workspaces (and the libraries of Angular workspaces), or itself. */
function packagesOf(pwd: string): PackageInfo[] {
  const root = readJson(path.join(pwd, 'package.json'));
  if (root === undefined) {
    return [];
  }
  if (root.workspaces === undefined) {
    const self = infoOf(pwd, root);
    return self === undefined ? [] : [self];
  }
  const out: PackageInfo[] = [];
  for (const workspace of root.workspaces) {
    const dir = path.join(pwd, workspace);
    const json = readJson(path.join(dir, 'package.json'));
    const info = json === undefined ? undefined : infoOf(dir, json);
    if (info !== undefined) {
      out.push(info);
      continue;
    }
    // An Angular workspace: its libraries are in projects/<name>.
    const projects = path.join(dir, 'projects');
    if (fs.existsSync(projects)) {
      for (const entry of fs.readdirSync(projects)) {
        const lib = path.join(projects, entry);
        const libJson = readJson(path.join(lib, 'package.json'));
        const libInfo = libJson === undefined ? undefined : infoOf(lib, libJson);
        if (libInfo !== undefined) {
          out.push(libInfo);
        }
      }
    }
  }
  return out;
}

/**
 * Orders versions from low to high by semver precedence (`compareSemver`): a pre-release before its
 * version, `beta.2` before `rc.1`.
 */
export function compareVersions(a: string, b: string): number {
  return compareSemver(a, b);
}
