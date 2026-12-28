import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Manifest } from '@leyyo/cli-manifest';
import { logger } from '@leyyo/core';
import type { Shell } from '../shell.ts';
import { registryArgs } from './registry-args.ts';
import { registryView } from './registry-view.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('PackageSearch'));

/** How long the registry may take to answer one question: 60 seconds. */
const REGISTRY_TIMEOUT_MS = 60_000;

/** The version of the layout of a cached manifest; another one is read again. */
const CACHE_VERSION = 1;

/** How many packages one `npm pack` fetches. */
const PACK_BATCH = 40;

/** The page of an object on the site: `https://leyyo.dev/o-<fqn>/` (common-mono `docs/site-home.md`). */
const SITE = 'https://leyyo.dev';

/** One thing a published package defines that matches the words of a search. */
export interface SearchHit {
  /** Its kind in the manifest: `driver`, `validator`, `pipe`, `literal`, `error`, `config`, ... */
  readonly kind: string;
  readonly name: string;
  readonly fqn?: string;
  /** The first sentence of its JSDoc. */
  readonly doc?: string;
  /** The package that defines it; `leyyo add <package>` installs it. */
  readonly package: string;
  readonly version: string;
  /** Its page on the site, when it has an FQN. */
  readonly page?: string;
}

/** Options of `packageSearch.find`. */
export interface SearchOptions {
  /** Only this kind of the manifest (`--kind`). */
  readonly kind?: string;
  /** The scope of the packages: `@leyyo` by default. */
  readonly scope?: string;
  /** The registry URL; npm's own when left out. */
  readonly registry?: string;
  /** Where the manifests are cached: `~/.cache/leyyo/manifests` by default. */
  readonly cacheDir?: string;
}

/** A published package with its manifest; `undefined` for one that ships none. */
interface PublishedManifest {
  readonly name: string;
  readonly version: string;
  readonly manifest: Manifest | undefined;
}

/**
 * `leyyo search`: finds what the published packages of a scope define, in their manifests
 * (`dist/leyyo.manifest.json`), read from the registry without installing them. Each manifest is
 * fetched once per version and cached; a new version is fetched on the next search.
 */
export interface PackageSearch {
  /**
   * The objects whose name, FQN, kind, package or JSDoc hold every word (case is ignored),
   * sorted by a name equal to a word first, then by package and name.
   */
  find(shell: Shell, cwd: string, words: readonly string[], options?: SearchOptions): SearchHit[];
}

class PackageSearchImpl implements PackageSearch {
  find(
    shell: Shell,
    cwd: string,
    words: readonly string[],
    options: SearchOptions = {},
  ): SearchHit[] {
    const wanted = words.map((w) => w.toLowerCase()).filter((w) => w !== '');
    const hits: SearchHit[] = [];
    for (const published of this._manifests(shell, cwd, options)) {
      for (const e of published.manifest?.entries ?? []) {
        if (!e.isExported || (options.kind !== undefined && e.kind !== options.kind)) {
          continue;
        }
        const text = [e.name, e.fqn, e.kind, published.name, e.doc]
          .filter((t) => t !== undefined)
          .join(' ')
          .toLowerCase();
        if (!wanted.every((w) => text.includes(w))) {
          continue;
        }
        hits.push({
          kind: e.kind,
          name: e.name,
          ...(e.fqn === undefined ? {} : { fqn: e.fqn, page: `${SITE}/o-${e.fqn}/` }),
          ...(e.doc === undefined ? {} : { doc: e.doc }),
          package: published.name,
          version: published.version,
        });
      }
    }
    const isExact = (h: SearchHit): number => (wanted.includes(h.name.toLowerCase()) ? 0 : 1);
    return hits.sort(
      (a, b) =>
        isExact(a) - isExact(b) ||
        a.package.localeCompare(b.package, 'en') ||
        a.name.localeCompare(b.name, 'en'),
    );
  }

  /** The latest published packages of the scope with their manifests, from the cache or the registry. */
  private _manifests(shell: Shell, cwd: string, options: SearchOptions): PublishedManifest[] {
    const cacheDir = options.cacheDir ?? this._defaultCacheDir();
    const found: PublishedManifest[] = [];
    const missing: { name: string; version: string }[] = [];
    for (const { name, version } of this._published(shell, cwd, options)) {
      const cached = this._cached(cacheDir, name, version);
      if (cached === null) {
        missing.push({ name, version });
      } else {
        found.push({ name, ...cached });
      }
    }
    if (missing.length > 0) {
      // The first search reads every manifest; a later one only those of new versions.
      log.info('reading the manifests of the registry once per version', {
        packages: missing.length,
        cache: cacheDir,
      });
    }
    for (let at = 0; at < missing.length; at += PACK_BATCH) {
      found.push(...this._fetch(shell, cwd, missing.slice(at, at + PACK_BATCH), options, cacheDir));
    }
    return found;
  }

  /** The names and latest versions of the scope's packages on the registry. */
  private _published(
    shell: Shell,
    cwd: string,
    options: SearchOptions,
  ): { name: string; version: string }[] {
    const scope = options.scope ?? '@leyyo';
    const output = shell.capture(
      'npm',
      [
        'search',
        scope,
        '--json',
        '--searchlimit',
        '1000',
        ...(options.registry === undefined ? [] : registryArgs(`${scope}/`, options.registry)),
        '--loglevel',
        'error',
      ],
      cwd,
      REGISTRY_TIMEOUT_MS,
    );
    const parsed: unknown = JSON.parse(output === '' ? '[]' : output);
    const list = Array.isArray(parsed) ? (parsed as unknown[]) : [];
    const packages = new Map<string, string>();
    for (const item of list) {
      const entry = (item ?? {}) as {
        name?: unknown;
        version?: unknown;
        'dist-tags'?: { latest?: unknown };
      };
      // A registry's own package names its version by its dist-tags; a package listed through
      // the registry's uplink by `version`. The own one wins.
      const latest = entry['dist-tags']?.latest;
      const version = typeof latest === 'string' ? latest : entry.version;
      const name = entry.name;
      if (
        typeof name === 'string' &&
        typeof version === 'string' &&
        name.startsWith(`${scope}/`) &&
        (typeof latest === 'string' || !packages.has(name))
      ) {
        packages.set(name, version);
      }
    }
    return [...packages]
      .sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([name, version]) => ({ name, version }));
  }

  /** The cached manifest of a listed version, with the version packed; `null` when not cached. */
  private _cached(
    cacheDir: string,
    name: string,
    version: string,
  ): { readonly version: string; readonly manifest: Manifest | undefined } | null {
    try {
      const cached = JSON.parse(fs.readFileSync(this._file(cacheDir, name, version), 'utf8')) as {
        version?: number;
        resolved?: string;
        manifest?: Manifest | null;
      };
      if (cached.version === CACHE_VERSION && cached.manifest !== undefined) {
        return { version: cached.resolved ?? version, manifest: cached.manifest ?? undefined };
      }
    } catch {
      // Not cached yet, or a broken file: fetch it again.
    }
    return null;
  }

  /**
   * Fetches a batch of packages with one `npm pack` of their latest versions and caches their
   * manifests under the version the search named. When the batch fails (a name the registry lists
   * but cannot serve, as a proxy of another registry may), each is fetched alone; one the registry
   * does not have is cached without a manifest until its next version.
   */
  private _fetch(
    shell: Shell,
    cwd: string,
    batch: readonly { name: string; version: string }[],
    options: SearchOptions,
    cacheDir: string,
  ): PublishedManifest[] {
    try {
      return this._pack(shell, cwd, batch, options, cacheDir);
    } catch (e) {
      if (batch.length === 1) {
        const [only] = batch;
        if (only !== undefined && registryView.isNotFound(e)) {
          // Cached as a package without a manifest: its next version is fetched again.
          fs.mkdirSync(cacheDir, { recursive: true });
          fs.writeFileSync(
            this._file(cacheDir, only.name, only.version),
            `${JSON.stringify({ version: CACHE_VERSION, manifest: null })}\n`,
          );
          return [{ ...only, manifest: undefined }];
        }
        throw e;
      }
      return batch.flatMap((p) => this._fetch(shell, cwd, [p], options, cacheDir));
    }
  }

  private _pack(
    shell: Shell,
    cwd: string,
    batch: readonly { name: string; version: string }[],
    options: SearchOptions,
    cacheDir: string,
  ): PublishedManifest[] {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-search-'));
    try {
      const output = shell.capture(
        'npm',
        [
          'pack',
          ...batch.map((p) => `${p.name}@latest`),
          ...(options.registry === undefined
            ? []
            : registryArgs(batch[0]?.name ?? '', options.registry)),
          '--pack-destination',
          tmp,
          '--json',
          '--loglevel',
          'error',
        ],
        cwd,
        REGISTRY_TIMEOUT_MS * 5,
      );
      const packed = JSON.parse(output) as readonly {
        readonly name?: string;
        readonly version?: string;
        readonly filename?: string;
      }[];
      fs.mkdirSync(cacheDir, { recursive: true });
      return batch.map((p, index) => {
        const tarball = packed.find((t) => t.name === p.name) ?? packed[index];
        const version = tarball?.version ?? p.version;
        let manifest: Manifest | undefined;
        if (tarball?.filename !== undefined) {
          const into = path.join(tmp, String(index));
          fs.mkdirSync(into);
          shell.capture(
            'tar',
            ['-xzf', path.join(tmp, path.basename(tarball.filename)), '-C', into],
            tmp,
          );
          const file = path.join(into, 'package', 'dist', 'leyyo.manifest.json');
          manifest = fs.existsSync(file)
            ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest)
            : undefined;
        }
        fs.writeFileSync(
          this._file(cacheDir, p.name, p.version),
          `${JSON.stringify({ version: CACHE_VERSION, resolved: version, manifest: manifest ?? null })}\n`,
        );
        return { name: p.name, version, manifest };
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  private _file(cacheDir: string, name: string, version: string): string {
    return path.join(cacheDir, `${name.replace('/', '+')}@${version}.json`);
  }

  private _defaultCacheDir(): string {
    const base = process.env['XDG_CACHE_HOME'] ?? '';
    return path.join(base === '' ? path.join(os.homedir(), '.cache') : base, 'leyyo', 'manifests');
  }
}

/** `leyyo search`. */
export const packageSearch: PackageSearch = new PackageSearchImpl();
