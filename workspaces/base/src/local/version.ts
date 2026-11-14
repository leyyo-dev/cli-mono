import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';

/** A semver version split into its parts. */
interface Parsed {
  readonly numbers: readonly [number, number, number];
  readonly pre: readonly string[];
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/;

/**
 * How `bump` raises a version: `build` (the default), `patch`, `minor`, `major`, `beta`, `rc`,
 * or a version such as `4.2.0`.
 */
export type BumpStep = string;

/** The parts of a semver version; `undefined` when it is not one. */
export function parseSemver(version: string): Parsed | undefined {
  const match = SEMVER.exec(version);
  if (match === null) {
    return undefined;
  }
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split('.'),
  };
}

/** Semver precedence: above 0 when `a` is greater, the same as the commit guard. */
export function compareSemver(a: string, b: string): number {
  const [x, y] = [parseSemver(a), parseSemver(b)];
  if (x === undefined || y === undefined) {
    return a.localeCompare(b);
  }
  for (let index = 0; index < 3; index++) {
    const d = (x.numbers[index] ?? 0) - (y.numbers[index] ?? 0);
    if (d !== 0) {
      return d;
    }
  }
  if (x.pre.length === 0 || y.pre.length === 0) {
    return y.pre.length - x.pre.length;
  }
  for (let index = 0; index < Math.max(x.pre.length, y.pre.length); index++) {
    const [left, right] = [x.pre[index], y.pre[index]];
    if (left === undefined || right === undefined) {
      return left === undefined ? -1 : 1;
    }
    if (left === right) {
      continue;
    }
    const [isLeftNumber, isRightNumber] = [/^\d+$/.test(left), /^\d+$/.test(right)];
    if (isLeftNumber && isRightNumber) {
      return Number(left) - Number(right);
    }
    if (isLeftNumber !== isRightNumber) {
      return isLeftNumber ? -1 : 1;
    }
    return left < right ? -1 : 1;
  }
  return 0;
}

/**
 * The next version: `build` raises the last number (`1.2.3` → `1.2.4`, `1.2.0-beta.1` →
 * `1.2.0-beta.2`, `1.2.0-beta` → `1.2.0-beta.1`); `patch`, `minor`, `major` the semver step;
 * `beta` / `rc` start or raise that pre-release of the next patch; a version is taken as it is.
 * @throws {DeveloperError} `leyyo.cli.version.invalid` for a version or step that is no semver.
 */
export function nextVersion(version: string, step: BumpStep = 'build'): string {
  const parsed = parseSemver(version);
  if (parsed === undefined) {
    throw invalid(version);
  }
  const [major, minor, patch] = parsed.numbers;
  const pre = parsed.pre;
  switch (step) {
    case 'build': {
      if (pre.length === 0) {
        return `${String(major)}.${String(minor)}.${String(patch + 1)}`;
      }
      const parts = [...pre];
      const last = parts.at(-1) ?? '';
      if (/^\d+$/.test(last)) {
        parts[parts.length - 1] = String(Number(last) + 1);
      } else {
        parts.push('1');
      }
      return `${String(major)}.${String(minor)}.${String(patch)}-${parts.join('.')}`;
    }
    case 'patch':
      return pre.length > 0
        ? `${String(major)}.${String(minor)}.${String(patch)}`
        : `${String(major)}.${String(minor)}.${String(patch + 1)}`;
    case 'minor':
      return `${String(major)}.${String(minor + 1)}.0`;
    case 'major':
      return `${String(major + 1)}.0.0`;
    case 'beta':
    case 'rc':
      return pre[0] === step
        ? nextVersion(version, 'build')
        : `${String(major)}.${String(minor)}.${String(patch + 1)}-${step}.1`;
    default:
      if (parseSemver(step) === undefined) {
        throw invalid(step);
      }
      return step;
  }
}

function invalid(value: string): DeveloperError {
  return new DeveloperError(
    'leyyo.cli.version.invalid',
    `${value} is not a semver version or a step`,
    {
      value,
      hint: 'Versions are semver (1.2.3, 1.2.0-beta.1); a step is build, patch, minor, major, beta or rc.',
      fix: 'Correct the version in package.json to x.y.z[-pre], or call leyyo bump [build|patch|minor|major|beta|rc|<x.y.z>].',
    },
  );
}

/** A package.json as the version tools read it. */
export interface PackageFile {
  readonly name?: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly keywords?: readonly string[];
  readonly workspaces?: readonly string[];
  readonly readmeBanner?: { readonly text?: string };
  readonly main?: string;
  readonly exports?: unknown;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

/** A package.json, `undefined` when it is missing or broken. */
export function readPackage(file: string): PackageFile | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as PackageFile;
  } catch {
    return undefined;
  }
}

/** Writes JSON keeping the indentation of the file. */
function writeJson(file: string, data: unknown): void {
  const indent = /^[ \t]+/m.exec(fs.readFileSync(file, 'utf8'))?.[0] ?? '  ';
  fs.writeFileSync(file, `${JSON.stringify(data, null, indent)}\n`);
}

const has = (pkg: PackageFile | undefined, keyword: string): boolean =>
  pkg?.keywords?.includes(keyword) === true;

/** `projects/<name>/package.json` of the Angular workspace in `dir` (relative to `root`). */
function ngProjectFiles(root: string, dir: string): string[] {
  const projects = path.join(root, dir, 'projects');
  if (!fs.existsSync(projects)) {
    return [];
  }
  return fs
    .readdirSync(projects)
    .map((name) => path.posix.join(dir, 'projects', name, 'package.json'))
    .filter((file) => fs.existsSync(path.join(root, file)));
}

/**
 * The files that hold the version of a project (leyyo rule `ver.2.3`), relative to its root:
 * every workspace of a monorepo (the projects of an Angular workspace in it), the projects of an
 * Angular library, or the root package.json.
 */
export function versionFiles(
  root: string,
  read: (file: string) => PackageFile | undefined = (f) => readPackage(path.join(root, f)),
): string[] {
  const rootPackage = read('package.json');
  if (has(rootPackage, 'x-monorepo') || rootPackage?.workspaces !== undefined) {
    return (rootPackage?.workspaces ?? []).flatMap((workspace) => {
      const file = path.posix.join(workspace, 'package.json');
      return has(read(file), 'x-ng-component') ? ngProjectFiles(root, workspace) : [file];
    });
  }
  if (has(rootPackage, 'x-ng-component')) {
    return ngProjectFiles(root, '');
  }
  return ['package.json'];
}

/** One version raised by `bump`. */
export interface RaisedVersion {
  /** The version file, relative to the root. */
  readonly file: string;
  /** The package's name. */
  readonly name: string | undefined;
  readonly from: string;
  readonly to: string;
}

/** What `bump` did. */
export interface BumpResult {
  /** The versions raised: the ones asked for, then the packages whose ranges they left. */
  readonly raised: readonly RaisedVersion[];
  /** Every file written, package-lock.json included. */
  readonly files: readonly string[];
}

/** The kinds of dependencies whose ranges `bump` keeps in step. */
const RANGE_KINDS = ['dependencies', 'peerDependencies', 'devDependencies'] as const;

/**
 * Raises the versions of the given version files (all of them without a list), each from its own
 * version by `step`; packages version on their own (leyyo rule `ver`). A package of the project
 * whose range a raised version leaves gets the range `^<new>` and is raised too (the build
 * number; a major of a peer gives a major), and so on. package-lock.json follows.
 * @throws {DeveloperError} `leyyo.cli.version.none` without a version,
 * `leyyo.cli.version.invalid` for one that is no semver.
 */
export function bump(root: string, step: BumpStep = 'build', only?: readonly string[]): BumpResult {
  const all = versionFiles(root);
  const jsons = new Map<string, Record<string, unknown>>();
  for (const file of all) {
    const json = readPackage(path.join(root, file)) as Record<string, unknown> | undefined;
    if (json !== undefined && typeof json['version'] === 'string') {
      jsons.set(file, json);
    }
  }
  if (jsons.size === 0) {
    throw new DeveloperError('leyyo.cli.version.none', `No version file in ${root}`, {
      root,
      hint: 'The version lives in the root package.json, in every workspace of a monorepo, or in the projects of an Angular library.',
      fix: 'Add "version": "0.1.0" to those package.json files (in a monorepo, list the workspaces in the root package.json).',
    });
  }
  const raised: RaisedVersion[] = [];
  const written = new Set<string>();
  const raise = (file: string, by: BumpStep): void => {
    const json = jsons.get(file);
    if (json === undefined || raised.some((r) => r.file === file)) {
      return;
    }
    const from = json['version'] as string;
    if (parseSemver(from) === undefined) {
      throw invalid(from);
    }
    const to = nextVersion(from, by);
    json['version'] = to;
    written.add(file);
    raised.push({
      file,
      name: typeof json['name'] === 'string' ? json['name'] : undefined,
      from,
      to,
    });
  };
  for (const file of only ?? [...jsons.keys()]) {
    raise(file, step);
  }
  // The packages of the project whose ranges a raised version leaves, until none is left; the
  // array iterator also visits the versions raised while it runs.
  for (const source of raised) {
    if (source.name === undefined) {
      continue;
    }
    const isMajor =
      (parseSemver(source.to)?.numbers[0] ?? 0) > (parseSemver(source.from)?.numbers[0] ?? 0);
    for (const [file, json] of jsons) {
      for (const kind of RANGE_KINDS) {
        const ranges = json[kind] as Record<string, string> | undefined;
        const range = ranges?.[source.name];
        if (
          ranges === undefined ||
          range === undefined ||
          range === '*' ||
          satisfies(source.to, range)
        ) {
          continue;
        }
        ranges[source.name] = `^${source.to}`;
        written.add(file);
        raise(file, kind === 'peerDependencies' && isMajor ? 'major' : 'build');
      }
    }
  }
  for (const file of written) {
    writeJson(path.join(root, file), jsons.get(file));
  }
  const files = [...written];
  const lockFile = path.join(root, 'package-lock.json');
  if (files.length > 0 && fs.existsSync(lockFile)) {
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as {
      packages?: Record<string, Record<string, unknown>>;
    };
    for (const file of files) {
      const dir = path.posix.dirname(file);
      const entry = lock.packages?.[dir === '.' ? '' : dir];
      const json = jsons.get(file);
      if (entry === undefined || json === undefined) {
        continue;
      }
      if (typeof entry['version'] === 'string') {
        entry['version'] = json['version'];
      }
      for (const kind of RANGE_KINDS) {
        const ranges = entry[kind] as Record<string, string> | undefined;
        for (const name of Object.keys(ranges ?? {})) {
          const next = (json[kind] as Record<string, string> | undefined)?.[name];
          if (ranges !== undefined && next !== undefined) {
            ranges[name] = next;
          }
        }
      }
    }
    writeJson(lockFile, lock);
    files.push('package-lock.json');
  }
  return { raised, files };
}

/**
 * Whether `version` is in `range`: `*` (or empty, `x`), an exact version, `^`, `~` and `>=`
 * ranges, as npm reads them (a pre-release only within its own `x.y.z`). Other ranges (tags,
 * `||`, hyphens) never are, so they are raised.
 */
export function satisfies(version: string, range: string): boolean {
  const text = range.trim();
  if (text === '*' || text === '' || text === 'x') {
    return true;
  }
  const match = /^(\^|~|>=)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(text);
  const [v, floor] = [parseSemver(version), parseSemver(match?.[2] ?? '')];
  if (match === null || v === undefined || floor === undefined) {
    return false;
  }
  const base = match[2] ?? '';
  if (compareSemver(version, base) < 0) {
    return false;
  }
  const [major, minor, patch] = floor.numbers;
  if (
    v.pre.length > 0 &&
    (floor.pre.length === 0 || v.numbers.join('.') !== floor.numbers.join('.'))
  ) {
    return false;
  }
  switch (match[1]) {
    case undefined:
      return compareSemver(version, base) === 0;
    case '>=':
      return true;
    case '~':
      return v.numbers[0] === major && v.numbers[1] === minor;
    default:
      if (major > 0) {
        return v.numbers[0] === major;
      }
      if (minor > 0) {
        return v.numbers[0] === 0 && v.numbers[1] === minor;
      }
      return v.numbers[0] === 0 && v.numbers[1] === 0 && v.numbers[2] === patch;
  }
}

/** A package.json or package-lock.json without its versions: `version` and `packages.*.version`. */
export function withoutVersions(json: unknown): unknown {
  if (typeof json !== 'object' || json === null) {
    return json;
  }
  const rest: Record<string, unknown> = { ...(json as Record<string, unknown>) };
  delete rest['version'];
  const packages = rest['packages'];
  if (typeof packages === 'object' && packages !== null) {
    const stripped: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(packages)) {
      stripped[key] = withoutVersions(entry);
    }
    rest['packages'] = stripped;
  }
  return rest;
}

/**
 * The version files whose package changed, of the changed files given (relative to the root): a
 * file in the folder of a version file changes its package (the version file itself only when
 * more than its version changed, `isVersionOnly`); a file of an Angular workspace outside its
 * `projects/` changes all of its libraries; in a project of one package every file does.
 * package-lock.json and the other files of a monorepo's root change none.
 */
export function changedPackages(
  root: string,
  files: readonly string[],
  isVersionOnly: (file: string) => boolean,
  all: readonly string[] = versionFiles(root),
): string[] {
  const changed = files.filter(
    (f) => f !== 'package-lock.json' && !(all.includes(f) && isVersionOnly(f)),
  );
  return all.filter((file) => {
    const dir = path.posix.dirname(file);
    const ng = /^(?:(.*)\/)?projects\/[^/]+$/.exec(dir);
    return changed.some((f) => {
      if (dir === '.' || f.startsWith(`${dir}/`)) {
        return true;
      }
      if (ng === null) {
        return false;
      }
      const ngRoot = ng[1] === undefined ? '' : `${ng[1]}/`;
      return f.startsWith(ngRoot) && !f.startsWith(`${ngRoot}projects/`);
    });
  });
}
