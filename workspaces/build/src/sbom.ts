import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkedDir } from '@leyyo/cli-manifest';

/** The file a package ships its SBOM in, below its folder. */
export const SBOM_FILE = 'dist/leyyo.sbom.json';

/** The CycloneDX version the SBOM follows. */
const SPEC_VERSION = '1.6';

/** The hash algorithms of npm's `integrity`, by their CycloneDX names. */
const HASHES: Readonly<Record<string, string>> = {
  sha1: 'SHA-1',
  sha256: 'SHA-256',
  sha384: 'SHA-384',
  sha512: 'SHA-512',
};

/** A license of a CycloneDX component. */
export type SbomLicense =
  | { readonly license: { readonly id: string } | { readonly name: string } }
  | { readonly expression: string };

/** A component of the SBOM: the package itself or one of its dependencies. */
export interface SbomComponent {
  readonly type: 'library';
  /** The package URL, also the reference the `dependencies` use. */
  readonly 'bom-ref': string;
  /** The npm scope (`@leyyo`), when the package has one. */
  readonly group?: string;
  readonly name: string;
  readonly version: string;
  /** `pkg:npm/%40scope/name@version`. */
  readonly purl: string;
  readonly licenses?: readonly SbomLicense[];
  /** The hashes of the tarball, from the `integrity` of package-lock.json. */
  readonly hashes?: readonly { readonly alg: string; readonly content: string }[];
  /** The tarball the lockfile resolved. */
  readonly externalReferences?: readonly { readonly type: 'distribution'; readonly url: string }[];
}

/** The content of `dist/leyyo.sbom.json`: CycloneDX JSON, with no date, so the file stays stable. */
export interface SbomDocument {
  readonly bomFormat: 'CycloneDX';
  readonly specVersion: string;
  readonly version: 1;
  readonly metadata: {
    readonly tools: {
      readonly components: readonly {
        readonly type: 'application';
        readonly group: string;
        readonly name: string;
        readonly version: string;
      }[];
    };
    readonly component: SbomComponent;
  };
  /** The production dependencies, deep, sorted by reference. */
  readonly components: readonly SbomComponent[];
  /** Which component depends on which, the package first, then sorted by reference. */
  readonly dependencies: readonly { readonly ref: string; readonly dependsOn: readonly string[] }[];
}

/** What `packageSbom.write` did. */
export type PackageSbomResult =
  | {
      readonly isWritten: true;
      readonly file: string;
      /** The number of dependencies listed. */
      readonly components: number;
      /** Where the versions were read: the lockfile, or the installed tree without one. */
      readonly source: string;
    }
  | { readonly isWritten: false; readonly reason: string };

/** What `packageSbom.of` read. */
export type PackageSbomDocument =
  | { readonly document: SbomDocument; readonly source: 'package-lock.json' | 'node_modules' }
  | { readonly document?: undefined; readonly reason: string };

/**
 * The SBOM a package ships (`dist/leyyo.sbom.json`; `docs/release.md` of leyyo/common-mono,
 * "Supply chain"): its production dependencies, deep, as CycloneDX JSON. The versions come from
 * `package-lock.json` of the package's folder or the nearest folder above it (a monorepo's lock at
 * its root), else, without a lockfile that knows the package, from the installed tree
 * (`node_modules`).
 */
export interface PackageSbom {
  /** The SBOM of the package in `dir` as `write` would write it; writes nothing. */
  of(dir: string): PackageSbomDocument;
  /**
   * Writes `dist/leyyo.sbom.json` of the package in `dir`. Its own `dependencies` and
   * `optionalDependencies` are followed, never its `devDependencies` or `peerDependencies` (the
   * application installs those); a dependency follows its own dependencies, optional ones and
   * peers, as npm installs them. Not written when the package.json has no name or version, or a
   * dependency that is not optional is neither in the lockfile nor installed.
   */
  write(dir: string): PackageSbomResult;
}

/** One package of a tree: a lockfile entry or an installed package.json. */
interface Entry {
  readonly name: string;
  readonly version: string | undefined;
  readonly license: unknown;
  readonly integrity: string | undefined;
  readonly resolved: string | undefined;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly optionalDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
  readonly optionalPeers: readonly string[];
}

/** The packages of a project, by location, and how a name resolves from a location. */
interface Tree {
  readonly source: 'package-lock.json' | 'node_modules';
  /** The location of the package itself. */
  readonly start: string;
  /** The package at a location reached by `name`; an alias (`npm:ms@2`) has its real name. */
  at(location: string, name?: string): Entry | undefined;
  resolve(from: string, name: string): string | undefined;
}

type Json = Record<string, unknown>;

/** A field that should be a map of names to ranges. */
function rangesOf(value: unknown): Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string'))
    : {};
}

/** The peers a package marks optional (`peerDependenciesMeta`). */
function optionalPeersOf(value: unknown): string[] {
  return Object.entries(typeof value === 'object' && value !== null ? value : {})
    .filter(([, meta]) => (meta as { optional?: unknown } | undefined)?.optional === true)
    .map(([name]) => name);
}

/** A package.json or a lockfile entry as an `Entry`. */
function entryOf(json: Json, name: string): Entry {
  const text = (key: string): string | undefined =>
    typeof json[key] === 'string' ? json[key] : undefined;
  return {
    name: text('name') ?? name,
    version: text('version'),
    license: json['license'],
    integrity: text('integrity'),
    resolved: text('resolved'),
    dependencies: rangesOf(json['dependencies']),
    optionalDependencies: rangesOf(json['optionalDependencies']),
    peerDependencies: rangesOf(json['peerDependencies']),
    optionalPeers: optionalPeersOf(json['peerDependenciesMeta']),
  };
}

/** The JSON in a file, or `undefined`. */
function readJson(file: string): Json | undefined {
  try {
    const json: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof json === 'object' && json !== null && !Array.isArray(json)
      ? (json as Json)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The packages of a `package-lock.json` (version 2 or 3), by their keys. */
class LockTree implements Tree {
  readonly source = 'package-lock.json';

  constructor(
    private readonly _packages: Readonly<Record<string, Json>>,
    readonly start: string,
  ) {}

  at(location: string, name = location): Entry | undefined {
    const json = this._packages[location];
    if (json === undefined) {
      return undefined;
    }
    // The lockfile names a package only where its folder does not: an alias, a workspace.
    return entryOf(json, name);
  }

  resolve(from: string, name: string): string | undefined {
    for (let current = from; ;) {
      const candidate = `${current === '' ? '' : `${current}/`}node_modules/${name}`;
      const json = this._packages[candidate];
      if (json !== undefined) {
        // A workspace is linked: its entry lives under its folder.
        return json['link'] === true && typeof json['resolved'] === 'string'
          ? json['resolved']
          : candidate;
      }
      if (current === '') {
        return undefined;
      }
      const at = current.lastIndexOf('/node_modules/');
      current = at === -1 ? '' : current.slice(0, at);
    }
  }
}

/** The installed packages (`node_modules`), resolved as Node.js resolves them. */
class InstalledTree implements Tree {
  readonly source = 'node_modules';

  constructor(readonly start: string) {}

  at(location: string): Entry | undefined {
    const json = readJson(path.join(location, 'package.json'));
    return json === undefined ? undefined : entryOf(json, path.basename(location));
  }

  resolve(from: string, name: string): string | undefined {
    return linkedDir(from, name);
  }
}

class PackageSbomImpl implements PackageSbom {
  write(dir: string): PackageSbomResult {
    const made = this.of(dir);
    if (made.document === undefined) {
      return { isWritten: false, reason: made.reason };
    }
    const file = path.join(path.resolve(dir), SBOM_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(made.document, null, 2)}\n`);
    return {
      isWritten: true,
      file,
      components: made.document.components.length,
      source: made.source,
    };
  }

  of(dir: string): PackageSbomDocument {
    const root = path.resolve(dir);
    const json = readJson(path.join(root, 'package.json'));
    const self = json === undefined ? undefined : entryOf(json, '');
    if (self?.version === undefined || self.name === '') {
      return { reason: `no package.json with a name and a version in ${root}` };
    }
    const tree = this._treeOf(fs.realpathSync(root));
    const components = new Map<string, SbomComponent>();
    const edges = new Map<string, Set<string>>();
    const top = this._component(self);
    edges.set(top['bom-ref'], new Set());
    const queue: { readonly location: string; readonly ref: string; readonly entry: Entry }[] = [
      { location: tree.start, ref: top['bom-ref'], entry: self },
    ];
    const seen = new Set<string>();
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { location, ref, entry } = next;
      const isSelf = entry === self;
      const wanted: [string, boolean][] = [
        ...Object.keys(entry.dependencies).map((n): [string, boolean] => [n, false]),
        ...Object.keys(entry.optionalDependencies).map((n): [string, boolean] => [n, true]),
        // The application installs the peers of the package itself; npm installs the others'.
        ...(isSelf
          ? []
          : Object.keys(entry.peerDependencies).map((n): [string, boolean] => [n, true])),
      ];
      for (const [name, isOptional] of wanted) {
        const at = tree.resolve(location, name);
        const found = at === undefined ? undefined : tree.at(at, name);
        if (at === undefined || found?.version === undefined) {
          if (isOptional) {
            continue;
          }
          return {
            reason: `${name}, a dependency of ${entry.name}, is not in ${tree.source} (run npm install)`,
          };
        }
        const component = this._component(found);
        const target = component['bom-ref'];
        components.set(target, components.get(target) ?? component);
        edges.get(ref)?.add(target);
        if (!seen.has(at)) {
          seen.add(at);
          edges.set(target, edges.get(target) ?? new Set());
          queue.push({ location: at, ref: target, entry: found });
        }
      }
    }
    const document: SbomDocument = {
      bomFormat: 'CycloneDX',
      specVersion: SPEC_VERSION,
      version: 1,
      metadata: {
        tools: {
          components: [
            { type: 'application', group: '@leyyo', name: 'build', version: this._own() },
          ],
        },
        component: top,
      },
      components: [...components.values()].sort((a, b) =>
        a['bom-ref'].localeCompare(b['bom-ref'], 'en'),
      ),
      dependencies: [...edges.entries()]
        .map(([key, targets]) => ({
          ref: key,
          dependsOn: [...targets].sort((a, b) => a.localeCompare(b, 'en')),
        }))
        .sort((a, b) =>
          a.ref === top['bom-ref']
            ? -1
            : b.ref === top['bom-ref']
              ? 1
              : a.ref.localeCompare(b.ref, 'en'),
        ),
    };
    return { document, source: tree.source };
  }

  /**
   * The lockfile of the nearest folder (from `dir` up) that has one, when it knows the package;
   * else the installed tree.
   */
  private _treeOf(dir: string): Tree {
    for (let current = dir; ; current = path.dirname(current)) {
      const lock = readJson(path.join(current, 'package-lock.json'));
      const packages = lock?.['packages'];
      if (typeof packages === 'object' && packages !== null) {
        const start = path.relative(current, dir).split(path.sep).join('/');
        if ((packages as Json)[start] !== undefined) {
          return new LockTree(packages as Record<string, Json>, start);
        }
        break;
      }
      if (path.dirname(current) === current) {
        break;
      }
    }
    return new InstalledTree(dir);
  }

  /** The component of a package. */
  private _component(entry: Entry): SbomComponent {
    const version = entry.version ?? '';
    const slash = entry.name.startsWith('@') ? entry.name.indexOf('/') : -1;
    const group = slash === -1 ? undefined : entry.name.slice(0, slash);
    const name = slash === -1 ? entry.name : entry.name.slice(slash + 1);
    const purl = `pkg:npm/${group === undefined ? '' : `${encodeURIComponent(group)}/`}${encodeURIComponent(name)}@${encodeURIComponent(version)}`;
    const licenses = this._licenses(entry.license);
    const hashes = this._hashes(entry.integrity);
    // An address of a private registry may hold a user.
    const url = entry.resolved?.replace(/^(https?:\/\/)[^/?#]*@/, '$1');
    return {
      type: 'library',
      'bom-ref': purl,
      ...(group === undefined ? {} : { group }),
      name,
      version,
      purl,
      ...(licenses.length === 0 ? {} : { licenses }),
      ...(hashes.length === 0 ? {} : { hashes }),
      ...(url !== undefined && /^https?:\/\//.test(url)
        ? { externalReferences: [{ type: 'distribution' as const, url }] }
        : {}),
    };
  }

  /** The license of a package: an SPDX id, an SPDX expression, or a name. */
  private _licenses(license: unknown): SbomLicense[] {
    const text =
      typeof license === 'string'
        ? license
        : typeof (license as { type?: unknown } | null)?.type === 'string'
          ? (license as { type: string }).type
          : undefined;
    if (text === undefined || text.trim() === '') {
      return [];
    }
    if (/\s(OR|AND|WITH)\s/.test(text) || text.startsWith('(')) {
      return [{ expression: text }];
    }
    return /^[A-Za-z0-9.+-]+$/.test(text) && text !== 'UNLICENSED'
      ? [{ license: { id: text } }]
      : [{ license: { name: text } }];
  }

  /** The hashes of an `integrity` (Subresource Integrity), in hex. */
  private _hashes(integrity: string | undefined): { alg: string; content: string }[] {
    return (integrity ?? '').split(/\s+/).flatMap((part) => {
      const dash = part.indexOf('-');
      const alg = HASHES[part.slice(0, dash)];
      return dash === -1 || alg === undefined
        ? []
        : [{ alg, content: Buffer.from(part.slice(dash + 1), 'base64').toString('hex') }];
    });
  }

  /** The version of this package, for the tool of the metadata. */
  private _own(): string {
    const json = readJson(fileURLToPath(new URL('../package.json', import.meta.url)));
    return typeof json?.['version'] === 'string' ? json['version'] : '0.0.0';
  }
}

/** The SBOM a package ships. */
export const packageSbom: PackageSbom = new PackageSbomImpl();
