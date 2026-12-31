import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import {
  compareSemver,
  MANIFEST_FILE,
  packageJson,
  readManifest,
  type Manifest,
} from '@leyyo/cli-manifest';
import type { ManifestPublication, SyncDefinition, SyncState } from '@leyyo/cli-sync';
import type { Shell } from '../shell.ts';
import { syncManifest, type ManifestSyncResult } from './sync-manifest.ts';
import { syncCatalogs } from './sync-catalogs.ts';
import { syncKinds, type SyncKind, type SyncKindLine, type SyncPackage } from './sync-kinds.ts';
import { SYNC_URL, SyncServer } from './sync-server.ts';

/** Options of `syncTask.run`. */
interface SyncOptions {
  /** `--url`; else `LEYYO_SYNC_URL`, else `leyyo.sync` of the root package.json. */
  readonly url?: string | undefined;
  /** The root of the project, whose package.json may name the address. */
  readonly root: string;
  /** Runs the entry of a package that makes definitions (`schema`). */
  readonly shell: Shell;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The options of the kinds that packages bring, by name. */
  readonly flags?: Readonly<Record<string, string | undefined>>;
  /** Registers; without it only the difference is told. */
  readonly isWrite: boolean;
  /** Every kind was asked for: one the server does not know is left out, not an error. */
  readonly isAll?: boolean;
  readonly timeoutMs?: number;
  /** Takes a line per difference: never a value, only names. */
  readonly out?: (line: string) => void;
  /** Takes the warnings. */
  readonly warn?: (line: string) => void;
}

/** What a sync found and did for a kind and a package. */
interface SyncResult {
  readonly kind: string;
  readonly package: string;
  /** The differences found, a line each. */
  readonly differences: readonly string[];
  /** The server has a higher version, so only what it lacks is added. */
  readonly isOlder: boolean;
}

/** Registers what built packages define with a server (`leyyo sync`, cli-1088). */
interface SyncTask {
  /**
   * The packages in `dirs` as they are built.
   * @throws {DeveloperError} `leyyo.cli.sync.not-built`, `leyyo.cli.sync.stale`,
   * `leyyo.cli.sync.no-version`.
   */
  packages(dirs: readonly string[]): SyncPackage[];
  /**
   * Compares the kinds of the packages with the server and registers them with `isWrite`.
   * @throws {DeveloperError} `leyyo.cli.sync.unknown-kind`, `leyyo.cli.sync.no-url`,
   * `leyyo.cli.sync.not-taken` for a kind the server does not know, and those of `SyncServer`.
   * @throws {CliCommandError} when the server answers with an error, or not in time.
   */
  run(
    kinds: readonly string[],
    packages: readonly SyncPackage[],
    options: SyncOptions,
  ): Promise<SyncResult[]>;
  /**
   * Publishes the manifests of the packages; without `isWrite` it answers what would be sent and
   * calls no server.
   * @throws {DeveloperError} those of `syncManifest` and of `SyncServer.publish`.
   */
  manifests(
    packages: readonly SyncPackage[],
    options: Pick<SyncOptions, 'root' | 'shell' | 'env' | 'url' | 'timeoutMs' | 'isWrite' | 'warn'>,
  ): Promise<(ManifestSyncResult | ManifestPublication)[]>;
  /**
   * The definitions of a kind in the packages by name, as `run` would register them; calls no server.
   * @throws {DeveloperError} `leyyo.cli.sync.unknown-kind`, and those of the kind.
   */
  definitions(
    kind: string,
    packages: readonly SyncPackage[],
    options: Pick<SyncOptions, 'root' | 'shell' | 'flags' | 'warn'>,
  ): Record<string, SyncDefinition['definition']>;
}

class SyncTaskImpl implements SyncTask {
  packages(dirs: readonly string[]): SyncPackage[] {
    return dirs.map((dir) => {
      const file = path.join(dir, MANIFEST_FILE);
      if (!fs.existsSync(file)) {
        throw new DeveloperError('leyyo.cli.sync.not-built', `${dir} has no ${MANIFEST_FILE}`, {
          dir,
          hint: 'leyyo sync registers what the published version holds, so it reads the build and never the sources.',
          fix: 'Run leyyo build, then leyyo sync again.',
        });
      }
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
      this._checkFresh(dir, manifest);
      const version = manifest.package.version;
      if (version === undefined) {
        throw new DeveloperError(
          'leyyo.cli.sync.no-version',
          `${manifest.package.name} has no version`,
          {
            dir,
            hint: 'The server tells the releases of a package apart by its version.',
            fix: 'Add "version" to its package.json and build it again.',
          },
        );
      }
      return { dir, name: manifest.package.name, version, manifest };
    });
  }

  async run(
    words: readonly string[],
    packages: readonly SyncPackage[],
    options: SyncOptions,
  ): Promise<SyncResult[]> {
    const all = this._linesOf(packages, options.root);
    const kinds = words.map((word) => ({ word, kind: this._kindOf(word, all) }));
    const server = this._serverOf(options);
    const results: SyncResult[] = [];
    const refused: string[] = [];
    for (const { word, kind } of kinds) {
      for (const pkg of packages) {
        const result = await this._one(word, kind, pkg, server, options);
        if (result === undefined) {
          // The kind is unknown to the server, so it is for the other packages too.
          refused.push(word);
          break;
        }
        if (result !== 'untold') {
          results.push(result);
        }
      }
    }
    if (refused.length > 0 && (options.isAll !== true || refused.length === kinds.length)) {
      throw new DeveloperError(
        'leyyo.cli.sync.not-taken',
        `The server does not know ${refused.join(', ')} (404)`,
        {
          kinds: refused,
          hint: 'A server answers 404 for a kind it does not take, and any address that is no sync server does so too.',
          fix: `Check the address (--url, ${SYNC_URL} or leyyo.sync of package.json), or sync the kinds the server takes.`,
        },
      );
    }
    for (const word of refused) {
      options.warn?.(`the server does not know ${word}; it is left out`);
    }
    return results;
  }

  async manifests(
    packages: readonly SyncPackage[],
    options: Pick<SyncOptions, 'root' | 'shell' | 'env' | 'url' | 'timeoutMs' | 'isWrite' | 'warn'>,
  ): Promise<(ManifestSyncResult | ManifestPublication)[]> {
    const publications = syncManifest.publications(packages, options.shell, options.warn);
    return options.isWrite
      ? syncManifest.send(publications, this._serverOf(options))
      : publications;
  }

  definitions(
    word: string,
    packages: readonly SyncPackage[],
    options: Pick<SyncOptions, 'root' | 'shell' | 'flags' | 'warn'>,
  ): Record<string, SyncDefinition['definition']> {
    const kind = this._kindOf(word, this._linesOf(packages, options.root));
    const found = packages.flatMap(
      (pkg) => this._definitionsOf(kind, pkg, { ...options, isAll: false }) ?? [],
    );
    return Object.fromEntries(
      found.sort((a, b) => (a.name < b.name ? -1 : 1)).map((d) => [d.name, d.definition]),
    );
  }

  private _linesOf(packages: readonly SyncPackage[], root: string): SyncKindLine[] {
    return syncKinds.of(
      packages.map((p) => p.dir),
      root,
    );
  }

  private _definitionsOf(
    kind: SyncKind,
    pkg: SyncPackage,
    options: Pick<SyncOptions, 'root' | 'shell' | 'flags' | 'warn' | 'isAll'>,
  ): SyncDefinition[] | undefined {
    return kind.definitions(pkg, (line) => options.warn?.(`${pkg.name}: ${line}`), {
      root: options.root,
      shell: options.shell,
      isAll: options.isAll === true,
      options: options.flags ?? {},
    });
  }

  /**
   * A kind of a package; `undefined` when the server takes nothing of the kind, `untold` when the
   * package cannot tell its definitions.
   */
  private async _one(
    word: string,
    kind: SyncKind,
    pkg: SyncPackage,
    server: SyncServer,
    options: SyncOptions,
  ): Promise<SyncResult | 'untold' | undefined> {
    const state = await server.read(word, pkg.name);
    if (state === undefined && kind.beside === undefined) {
      // Before the definitions: `schema` runs code of the project to make them.
      return undefined;
    }
    const definitions = this._definitionsOf(kind, pkg, options)?.sort((a, b) =>
      a.name < b.name ? -1 : 1,
    );
    if (definitions === undefined) {
      return 'untold';
    }
    const beside = (await kind.beside?.(server, pkg, options.isWrite)) ?? [];
    if (state === undefined) {
      if (beside.length === 0) {
        return undefined;
      }
      options.warn?.(`the server keeps no ${word} definitions, so it marks nothing unused`);
    }
    const isOlder =
      state !== undefined &&
      state.version !== null &&
      compareSemver(pkg.version, state.version) < 0;
    const differences = [
      ...beside,
      ...(state === undefined ? [] : this._differences(definitions, state, isOlder)),
    ];
    for (const line of differences) {
      options.out?.(`${word} ${pkg.name}: ${line}`);
    }
    // The same definitions under a higher version are registered too: the server orders by it.
    const isDue =
      state !== undefined &&
      // A package that never defined any is not registered with an empty list.
      (definitions.length > 0 || state.version !== null) &&
      (differences.length > beside.length || (!isOlder && state.version !== pkg.version));
    if (options.isWrite && isDue) {
      await server.register(word, pkg.name, pkg.version, definitions);
    }
    return { kind: word, package: pkg.name, differences, isOlder };
  }

  private _differences(
    definitions: readonly SyncDefinition[],
    state: SyncState,
    isOlder: boolean,
  ): string[] {
    const held = new Map(state.definitions.map((d) => [d.name, d]));
    const own = new Set(definitions.map((d) => d.name));
    const lines: string[] = [];
    for (const { name, definition } of definitions) {
      const known = held.get(name);
      if (known === undefined) {
        lines.push(`+ ${name}`);
      } else if (!isOlder) {
        const parts = [...new Set([...Object.keys(definition), ...Object.keys(known.definition)])]
          .filter((p) => this._textOf(definition[p]) !== this._textOf(known.definition[p]))
          .sort();
        if (parts.length > 0) {
          lines.push(`~ ${name} (${parts.join(', ')})`);
        } else if (known.isUnused) {
          lines.push(`~ ${name} (used again)`);
        }
      }
    }
    return isOlder
      ? lines
      : [
          ...lines,
          ...state.definitions
            .filter((d) => !d.isUnused && !own.has(d.name))
            .map((d) => `- ${d.name} (unused)`),
        ];
  }

  /** A value as text, whatever the order of its keys. */
  private _textOf(value: unknown): string {
    return JSON.stringify(value ?? null, (_key, v: unknown) =>
      typeof v === 'object' && v !== null && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
        : v,
    );
  }

  private _kindOf(word: string, all: readonly SyncKindLine[]): SyncKind {
    const kind = syncKinds.find(word, all);
    if (kind === undefined) {
      const known = all.map((l) => l.word).join(', ');
      throw new DeveloperError(
        'leyyo.cli.sync.unknown-kind',
        `leyyo sync takes no ${word}; one of: ${known}`,
        {
          kind: word,
          hint: 'The kinds of the CLI have the names of leyyo list; not each of them is registered with a server. Others come with packages of the project.',
          fix: `Name one of ${known}, or take them all: leyyo sync --all.`,
        },
      );
    }
    return kind;
  }

  private _serverOf(options: Pick<SyncOptions, 'root' | 'env' | 'url' | 'timeoutMs'>): SyncServer {
    return new SyncServer({
      url: this._urlOf(options),
      env: options.env,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
  }

  private _urlOf(options: Pick<SyncOptions, 'root' | 'env' | 'url'>): string {
    const json = packageJson.read(options.root) as { leyyo?: { sync?: unknown } } | undefined;
    const url = [options.url, options.env[SYNC_URL], json?.leyyo?.sync].find(
      (u): u is string => typeof u === 'string' && u !== '',
    );
    if (url === undefined) {
      throw new DeveloperError('leyyo.cli.sync.no-url', 'leyyo sync has no server to call', {
        hint: `The address comes from --url, from ${SYNC_URL}, or from "leyyo": { "sync": "https://..." } of the root package.json, in this order.`,
        fix: `Set one of them: leyyo sync --all --url https://registry.example.com.`,
      });
    }
    return url;
  }

  /** The build has to hold what the sources define now: compared by content, not by file time. */
  private _checkFresh(dir: string, manifest: Manifest): void {
    const now = readManifest(dir);
    const isFresh =
      now.package.name === manifest.package.name &&
      now.package.version === manifest.package.version &&
      this._textOf(now.entries) === this._textOf(manifest.entries) &&
      this._textsIn(path.join(dir, syncCatalogs.folder.source)) ===
        this._textsIn(path.join(dir, syncCatalogs.folder.built));
    if (!isFresh) {
      throw new DeveloperError(
        'leyyo.cli.sync.stale',
        `The build of ${manifest.package.name} is older than its sources`,
        {
          dir,
          hint: `${MANIFEST_FILE} or the texts beside it say something else than the sources, or carry another version.`,
          fix: 'Run leyyo build, then leyyo sync again.',
        },
      );
    }
  }

  private _textsIn(folder: string): string {
    return fs.existsSync(folder)
      ? fs
          .readdirSync(folder)
          .filter((f) => f.endsWith('.json'))
          .sort()
          .map((f) => `${f}\n${fs.readFileSync(path.join(folder, f), 'utf8')}`)
          .join('\n')
      : '';
  }
}

/** Registers what built packages define with a server. */
export const syncTask: SyncTask = new SyncTaskImpl();
