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

/**
 * The parts of a semver version; `undefined` when it is not one.
 * @see Semantic Versioning 2.0 2
 */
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

/**
 * Semver precedence: above 0 when `a` is greater, the same as the commit guard.
 * @see Semantic Versioning 2.0 11
 */
export function compareSemver(a: string, b: string): number {
  const [x, y] = [parseSemver(a), parseSemver(b)];
  if (x === undefined || y === undefined) {
    return a.localeCompare(b, 'en');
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
 * The next version, as `npm version` / semver `inc` raise it: `build` raises the last number
 * (`1.2.3` → `1.2.4`, `1.2.0-beta.1` → `1.2.0-beta.2`, `1.2.0-beta` → `1.2.0-beta.1`); `patch`,
 * `minor`, `major` the semver step, where a pre-release of that step is released as it is
 * (`1.3.0-beta.1` + `minor` → `1.3.0`, `2.0.0-beta.3` + `major` → `2.0.0`); `beta` / `rc` start
 * or raise that pre-release: of the same version when it is a pre-release whose new one is
 * greater (`1.3.0-beta.2` + `rc` → `1.3.0-rc.1`), else of the next patch (`1.2.3` + `beta` →
 * `1.2.4-beta.1`); a version is taken as it is.
 * @throws {DeveloperError} `leyyo.cli.version.invalid` for a version or step that is no semver.
 */
export function nextVersion(version: string, step: BumpStep = 'build'): string {
  const parsed = parseSemver(version);
  if (parsed === undefined) {
    throw invalid(version);
  }
  const [major, minor, patch] = parsed.numbers;
  const pre = parsed.pre;
  const isPre = pre.length > 0;
  const of = (x: number, y: number, z: number): string => `${String(x)}.${String(y)}.${String(z)}`;
  switch (step) {
    case 'build': {
      if (!isPre) {
        return of(major, minor, patch + 1);
      }
      const parts = [...pre];
      const last = parts.at(-1) ?? '';
      if (/^\d+$/.test(last)) {
        parts[parts.length - 1] = String(Number(last) + 1);
      } else {
        parts.push('1');
      }
      return `${of(major, minor, patch)}-${parts.join('.')}`;
    }
    case 'patch':
      return isPre ? of(major, minor, patch) : of(major, minor, patch + 1);
    case 'minor':
      return isPre && patch === 0 ? of(major, minor, 0) : of(major, minor + 1, 0);
    case 'major':
      return isPre && minor === 0 && patch === 0 ? of(major, 0, 0) : of(major + 1, 0, 0);
    case 'beta':
    case 'rc': {
      if (pre[0] === step) {
        return nextVersion(version, 'build');
      }
      const same = `${of(major, minor, patch)}-${step}.1`;
      return isPre && compareSemver(same, version) > 0
        ? same
        : `${of(major, minor, patch + 1)}-${step}.1`;
    }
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
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly scripts?: Readonly<Record<string, unknown>>;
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

/** The characters that make a workspace entry a glob (`packages/*`). */
const GLOB = /[*?[\]{}]/;

/**
 * The folders of the workspaces of a root package.json, relative to the root: an entry as it is,
 * or a glob (`packages/*`, as npm allows) expanded to the folders under it with a package.json,
 * in name order.
 * @throws {DeveloperError} `leyyo.cli.version.workspace-negation` for an entry that starts with
 * `!`, which npm does not take either.
 */
function workspaceDirs(root: string, workspaces: readonly string[]): string[] {
  return workspaces.flatMap((workspace) => {
    if (workspace.startsWith('!')) {
      throw new DeveloperError(
        'leyyo.cli.version.workspace-negation',
        `The workspace entry ${workspace} of ${root} excludes; the CLI reads only folders and globs`,
        {
          root,
          workspace,
          hint: 'npm takes folders and globs in "workspaces"; an entry that excludes others has no meaning there, so the versions of the project could not be told.',
          fix: 'List the workspaces by their folders or by a glob that matches only them ("packages/*").',
        },
      );
    }
    const dir = workspace.replace(/\/+$/, '');
    if (!GLOB.test(dir)) {
      return [dir];
    }
    return fs
      .globSync(path.posix.join(dir, 'package.json'), { cwd: root })
      .map((file) => path.posix.dirname(file.split(path.sep).join('/')))
      .sort();
  });
}

/**
 * The files that hold the version of a project (leyyo rule `ver.2.3`), relative to its root:
 * every workspace of a monorepo (the projects of an Angular workspace in it), the projects of an
 * Angular library, or the root package.json. A workspace given as a glob (`packages/*`) counts
 * with every folder under it that has a package.json.
 * @throws {DeveloperError} `leyyo.cli.version.workspace-negation`, see `workspaceDirs`.
 */
export function versionFiles(
  root: string,
  read: (file: string) => PackageFile | undefined = (f) => readPackage(path.join(root, f)),
): string[] {
  const rootPackage = read('package.json');
  if (has(rootPackage, 'x-monorepo') || rootPackage?.workspaces !== undefined) {
    return workspaceDirs(root, rootPackage?.workspaces ?? []).flatMap((workspace) => {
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
  /**
   * The versions asked for that were kept: already at or above the one the step gives (raised by
   * an earlier run for the same change, or by hand); `to` is the version kept.
   */
  readonly kept: readonly RaisedVersion[];
  /** Every file written, package-lock.json included. */
  readonly files: readonly string[];
}

/** The kinds of dependencies whose ranges `bump` keeps in step. */
const RANGE_KINDS = ['dependencies', 'peerDependencies', 'devDependencies'] as const;

/**
 * Raises the versions of the given version files (all of them without a list) by `step`; packages
 * version on their own (leyyo rule `ver`). The step is taken from the version in `baseOf` (the
 * version in HEAD, `headVersions`) when it is given, else from the version in the file, so a
 * second run for the same change raises nothing: a version already at or above the one the step
 * gives is kept (`kept`), never lowered. A package of the project whose range a raised version
 * leaves gets the range `^<new>` (an exact version the new one) and is raised too (the build number; a major of a peer gives a
 * major), and so on. package-lock.json follows.
 * @throws {DeveloperError} `leyyo.cli.version.none` without a version,
 * `leyyo.cli.version.invalid` for one that is no semver, `leyyo.cli.version.lower` for a version
 * given as the step that is below the one in a file, `leyyo.cli.version.broken-lock` for a
 * package-lock.json that is no JSON.
 */
export function bump(
  root: string,
  step: BumpStep = 'build',
  only?: readonly string[],
  baseOf?: (file: string) => string | undefined,
): BumpResult {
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
  const kept: RaisedVersion[] = [];
  const written = new Set<string>();
  const raise = (file: string, by: BumpStep): void => {
    const json = jsons.get(file);
    if (json === undefined || [...raised, ...kept].some((r) => r.file === file)) {
      return;
    }
    const from = json['version'] as string;
    if (parseSemver(from) === undefined) {
      throw invalid(from);
    }
    const base = baseOf?.(file);
    const to = nextVersion(base !== undefined && parseSemver(base) !== undefined ? base : from, by);
    const name = typeof json['name'] === 'string' ? json['name'] : undefined;
    if (compareSemver(to, from) <= 0) {
      if (compareSemver(to, from) < 0 && parseSemver(by) !== undefined) {
        throw new DeveloperError(
          'leyyo.cli.version.lower',
          `${by} is below ${from}, the version of ${name ?? file}`,
          {
            file,
            version: from,
            step: by,
            hint: 'leyyo bump never lowers a version; a fresh start of every package at one version is leyyo reset.',
            fix: `Give a version above ${from}, or a step (build, patch, minor, major, beta, rc).`,
          },
        );
      }
      // Raised already, by an earlier bump of the same change or by hand.
      kept.push({ file, name, from, to: from });
      return;
    }
    json['version'] = to;
    written.add(file);
    raised.push({ file, name, from, to });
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
        if (ranges === undefined || range === undefined || !leaves(source.to, range)) {
          continue;
        }
        // An exact pin stays exact (cli-700): `@leyyo/create` pins its `@leyyo/cli`, so every
        // release of the CLI raises create and `npm create` never reuses a CLI npx cached.
        ranges[source.name] = parseSemver(range) === undefined ? `^${source.to}` : source.to;
        written.add(file);
        raise(file, kind === 'peerDependencies' && isMajor ? 'major' : 'build');
      }
    }
  }
  // The lock is read before any file is written, so a broken lock leaves nothing half written.
  const lock = written.size === 0 ? undefined : readLock(root);
  for (const file of written) {
    writeJson(path.join(root, file), jsons.get(file));
  }
  return { raised, kept, files: syncLock(root, lock, [...written], jsons) };
}

/** The lock of package-lock.json, when it exists. */
interface Lock {
  packages?: Record<string, Record<string, unknown>>;
}

/**
 * package-lock.json of a project, `undefined` without one.
 * @throws {DeveloperError} `leyyo.cli.version.broken-lock` for a lock that is no JSON.
 */
function readLock(root: string): Lock | undefined {
  const lockFile = path.join(root, 'package-lock.json');
  if (!fs.existsSync(lockFile)) {
    return undefined;
  }
  try {
    return JSON.parse(fs.readFileSync(lockFile, 'utf8')) as Lock;
  } catch (e) {
    throw new DeveloperError(
      'leyyo.cli.version.broken-lock',
      `package-lock.json of ${root} cannot be read: ${e instanceof Error ? e.message : String(e)}`,
      {
        root,
        hint: 'The versions and ranges are written into package-lock.json too, so the lock must be JSON; a merge left conflict markers in it, or it was cut off.',
        fix: 'Resolve the conflict of package-lock.json or write it again (npm install --package-lock-only), then run the command again.',
      },
    );
  }
}

/**
 * Writes the versions and ranges of the given package.json files into the entries of the lock
 * read before (`readLock`), when there is one; answers the files with package-lock.json added.
 */
function syncLock(
  root: string,
  lock: Lock | undefined,
  files: readonly string[],
  jsons: ReadonlyMap<string, Record<string, unknown>>,
): string[] {
  const lockFile = path.join(root, 'package-lock.json');
  if (files.length === 0 || lock === undefined) {
    return [...files];
  }
  for (const file of files) {
    const dir = path.posix.dirname(file);
    const entry = lock.packages?.[dir === '.' ? '' : dir];
    const json = jsons.get(file);
    if (entry === undefined || json === undefined) {
      continue;
    }
    if (typeof entry['version'] === 'string' && typeof json['version'] === 'string') {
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
  return [...files, 'package-lock.json'];
}

/** What `reset` wrote. */
export interface ResetResult {
  /** The versions moved (`name`, `from`, `to`). */
  readonly moved: readonly RaisedVersion[];
  /** Every file written, package-lock.json included. */
  readonly files: readonly string[];
}

/**
 * Sets every package of the project to `version` and every range on a package of its scope (the
 * scope of the root package's name, `@leyyo`) to `^<version>`, also in the root package.json; a
 * range that links a package of the repository (`*`, `workspace:`, `file:`, `link:`) stays.
 * package-lock.json follows; `npm install` resolves the new ranges later. The one exception to
 * versioning on its own (leyyo rule `mon.8.1`): a fresh start of every package at one version,
 * which the pre-commit hook takes only from `leyyo reset`.
 * @throws {DeveloperError} `leyyo.cli.version.invalid` for a version that is no semver,
 * `leyyo.cli.version.none` without a version file, `leyyo.cli.version.unreadable` for a version
 * file that is missing or no JSON, `leyyo.cli.version.broken-lock` for a package-lock.json that is
 * no JSON.
 */
export function reset(root: string, version: string): ResetResult {
  if (parseSemver(version) === undefined) {
    throw invalid(version);
  }
  const rootJson = readPackage(path.join(root, 'package.json')) as
    Record<string, unknown> | undefined;
  const rootName = typeof rootJson?.['name'] === 'string' ? rootJson['name'] : '';
  const scope = rootName.startsWith('@') ? `${rootName.split('/')[0] ?? ''}/` : undefined;
  const jsons = new Map<string, Record<string, unknown>>();
  for (const file of versionFiles(root)) {
    const json = readPackage(path.join(root, file)) as Record<string, unknown> | undefined;
    if (json === undefined) {
      // Skipped, its package would stay at its old version without a word.
      throw new DeveloperError(
        'leyyo.cli.version.unreadable',
        `The version file ${file} of ${root} is missing or no JSON`,
        {
          root,
          file,
          hint: 'A reset moves every package of the project to one version; a version file it cannot read would keep its old version unseen.',
          fix: `Fix ${file} (a merge conflict, a stray character), or take its workspace out of "workspaces" of the root package.json, then run the reset again.`,
        },
      );
    }
    if (typeof json['version'] === 'string') {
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
  if (rootJson !== undefined && !jsons.has('package.json')) {
    jsons.set('package.json', rootJson);
  }
  const moved: RaisedVersion[] = [];
  const written = new Set<string>();
  for (const [file, json] of jsons) {
    const from = json['version'];
    if (typeof from === 'string' && from !== version) {
      json['version'] = version;
      written.add(file);
      const name = typeof json['name'] === 'string' ? json['name'] : undefined;
      moved.push({ file, name, from, to: version });
    }
    if (scope === undefined) {
      continue;
    }
    for (const kind of RANGE_KINDS) {
      const ranges = json[kind] as Record<string, string> | undefined;
      for (const [name, range] of Object.entries(ranges ?? {})) {
        if (
          ranges === undefined ||
          !name.startsWith(scope) ||
          range === '*' ||
          /^(?:workspace|file|link):/.test(range) ||
          range === `^${version}` ||
          range === version
        ) {
          continue;
        }
        // An exact pin stays exact (cli-700).
        ranges[name] = parseSemver(range) === undefined ? `^${version}` : version;
        written.add(file);
      }
    }
  }
  const lock = written.size === 0 ? undefined : readLock(root);
  for (const file of written) {
    writeJson(path.join(root, file), jsons.get(file));
  }
  return { moved, files: syncLock(root, lock, [...written], jsons) };
}

/** A comparator of a range: an operator and a full version. */
type Comparator = readonly ['<' | '<=' | '>' | '>=' | '=', string];

/** A partial version of a range: `1`, `1.2`, `1.2.3-beta.1`, with `x`, `X` or `*` as wildcards. */
const PARTIAL =
  /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The comparators of one part of a range (`^1.2`, `>=1 <2`, `1.x`, `~1.2.3`), as npm desugars
 * them; `undefined` when it is no version range.
 */
function comparatorsOf(text: string): Comparator[] | undefined {
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text);
  if (hyphen !== null) {
    const [from, to] = [
      comparatorsOf(`>=${hyphen[1] ?? ''}`),
      comparatorsOf(`<=${hyphen[2] ?? ''}`),
    ];
    return from === undefined || to === undefined ? undefined : [...from, ...to];
  }
  const tokens = text
    .replace(/(\^|~|>=|<=|>|<|=)\s+/g, '$1')
    .split(/\s+/)
    .filter((t) => t !== '');
  const out: Comparator[] = [];
  for (const token of tokens) {
    const match = /^(\^|~>?|>=|<=|>|<|=)?(.*)$/.exec(token);
    const op = match?.[1] ?? '';
    const partial = PARTIAL.exec(match?.[2] ?? '');
    if (partial === null) {
      return undefined;
    }
    const parts = [partial[1], partial[2], partial[3]].map((p) =>
      p === undefined || /^[xX*]$/.test(p) ? undefined : Number(p),
    );
    // A number after a wildcard is no version (`1.x.3`).
    const known = parts.findIndex((p) => p === undefined);
    if (known !== -1 && parts.slice(known).some((p) => p !== undefined)) {
      return undefined;
    }
    const [x, y, z] = parts;
    const pre = partial[4] === undefined ? '' : `-${partial[4]}`;
    const full = (a: number, b: number, c: number, tail = ''): string =>
      `${String(a)}.${String(b)}.${String(c)}${tail}`;
    if (x === undefined) {
      // `*`, `x`: every version; `<*`, `>*`: none.
      out.push(op === '<' || op === '>' ? ['<', '0.0.0-0'] : ['>=', '0.0.0']);
      continue;
    }
    // The first version above a partial one: `1` → `2.0.0-0`, `1.2` → `1.3.0-0`.
    const above = y === undefined ? full(x + 1, 0, 0, '-0') : full(x, y + 1, 0, '-0');
    const low = full(x, y ?? 0, z ?? 0, pre);
    switch (op) {
      case '^': {
        const upper =
          x > 0 || y === undefined
            ? full(x + 1, 0, 0, '-0')
            : y > 0 || z === undefined
              ? full(0, y + 1, 0, '-0')
              : full(0, 0, z + 1, '-0');
        out.push(['>=', low], ['<', upper]);
        break;
      }
      case '~':
      case '~>':
        out.push(['>=', low], ['<', above]);
        break;
      case '>':
        out.push(z === undefined ? ['>=', above.replace(/-0$/, '')] : ['>', low]);
        break;
      case '>=':
        out.push(['>=', low]);
        break;
      case '<':
        out.push(['<', z === undefined ? full(x, y ?? 0, 0, '-0') : low]);
        break;
      case '<=':
        out.push(z === undefined ? ['<', above] : ['<=', low]);
        break;
      default:
        out.push(
          ...(z === undefined
            ? ([
                ['>=', low],
                ['<', above],
              ] as Comparator[])
            : [['=', low] as Comparator]),
        );
    }
  }
  return out.length === 0 ? [['>=', '0.0.0']] : out;
}

/** The sets of a range joined by `||`; `undefined` when it is no version range (a tag, a path). */
function rangeOf(range: string): Comparator[][] | undefined {
  const sets = range.split('||').map((part) => comparatorsOf(part.trim()));
  return sets.some((s) => s === undefined) ? undefined : (sets as Comparator[][]);
}

/**
 * Whether `range` is a version range npm compares versions with (`^4.1`, `1.x`, `>=1 <2`, `*`);
 * `workspace:`, `file:`, `link:`, `npm:` aliases, git and URL specifiers and tags are not.
 */
export function isVersionRange(range: string): boolean {
  return rangeOf(range.trim()) !== undefined;
}

/**
 * Whether `version` is in `range`, as npm reads it: partial versions (`^4.1`, `1`), x-ranges
 * (`1.x`, `*`), `^`, `~`, comparators (`>=1 <2`), hyphens (`1 - 2`) and `||`; a pre-release only
 * when a comparator of the same `x.y.z` carries one. A specifier that is no version range is
 * never satisfied; `leaves` keeps those as they are.
 */
export function satisfies(version: string, range: string): boolean {
  const v = parseSemver(version);
  const sets = rangeOf(range.trim());
  if (v === undefined || sets === undefined) {
    return false;
  }
  return sets.some((set) => {
    const isIn = set.every(([op, bound]) => {
      const d = compareSemver(version, bound);
      return op === '<'
        ? d < 0
        : op === '<='
          ? d <= 0
          : op === '>'
            ? d > 0
            : op === '>='
              ? d >= 0
              : d === 0;
    });
    if (!isIn || v.pre.length === 0) {
      return isIn;
    }
    return set.some(([, bound]) => {
      const b = parseSemver(bound);
      return b !== undefined && b.pre.length > 0 && b.numbers.join('.') === v.numbers.join('.');
    });
  });
}

/**
 * Whether `version` is above `range`: outside it with every lower bound of it met (`3.0.0` above
 * `^2.1.0`, not `1.9.0`), so a move from the range to `version` or past it crosses `version`.
 * Never for a specifier that is no version range.
 */
export function isAbove(version: string, range: string): boolean {
  const sets = rangeOf(range.trim());
  if (parseSemver(version) === undefined || sets === undefined || satisfies(version, range)) {
    return false;
  }
  return sets.every((set) =>
    set.every(([op, bound]) => {
      const d = compareSemver(version, bound);
      return op === '>=' ? d >= 0 : op === '>' || op === '=' ? d > 0 : true;
    }),
  );
}

/**
 * Whether a new `version` leaves `range`, so the range has to become `^<version>`: only a version
 * range can be left; `*` (every version, a link inside a monorepo), `workspace:`, `file:`,
 * `link:`, git and URL specifiers and tags stay as they are.
 */
export function leaves(version: string, range: string): boolean {
  const text = range.trim();
  if (text === '' || text === '*' || text === 'x' || text === 'X' || !isVersionRange(text)) {
    return false;
  }
  return !satisfies(version, text);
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
