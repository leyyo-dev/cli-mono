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

/** What `bump` did. */
export interface BumpResult {
  readonly from: string;
  readonly to: string;
  readonly files: readonly string[];
}

/**
 * Raises the version of a project and aligns it: the highest version of its version files, raised
 * by `step`, goes into every one of them and into their entries of package-lock.json.
 * @throws {DeveloperError} `leyyo.cli.version.none` without a version,
 * `leyyo.cli.version.invalid` for one that is no semver.
 */
export function bump(root: string, step: BumpStep = 'build'): BumpResult {
  const versions = new Map<string, string>();
  for (const file of versionFiles(root)) {
    const version = readPackage(path.join(root, file))?.version;
    if (typeof version === 'string') {
      if (parseSemver(version) === undefined) {
        throw invalid(version);
      }
      versions.set(file, version);
    }
  }
  if (versions.size === 0) {
    throw new DeveloperError('leyyo.cli.version.none', `No version file in ${root}`, {
      root,
      hint: 'The version lives in the root package.json, in every workspace of a monorepo, or in the projects of an Angular library.',
      fix: 'Add "version": "0.1.0" to those package.json files (in a monorepo, list the workspaces in the root package.json).',
    });
  }
  const from = [...versions.values()].reduce((a, b) => (compareSemver(b, a) > 0 ? b : a));
  const to = nextVersion(from, step);
  for (const file of versions.keys()) {
    const full = path.join(root, file);
    writeJson(full, { ...(readPackage(full) as object), version: to });
  }
  const lockFile = path.join(root, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as {
      packages?: Record<string, { version?: string }>;
    };
    for (const file of versions.keys()) {
      const dir = path.posix.dirname(file);
      const entry = lock.packages?.[dir === '.' ? '' : dir];
      if (entry !== undefined && typeof entry.version === 'string') {
        entry.version = to;
      }
    }
    writeJson(lockFile, lock);
  }
  return { from, to, files: [...versions.keys()] };
}
