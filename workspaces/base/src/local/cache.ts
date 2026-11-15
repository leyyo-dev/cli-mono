import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** How long a folder stays untouched before `leyyo caches --apply` counts it as stale: a day. */
const STALE_MS = 24 * 60 * 60 * 1000;
/** The folder of Node's compile cache in the temp folder of the machine, its default place. */
const TEMP_COMPILE_CACHE = 'node-compile-cache';
/** The start of the name of the temp folders the leyyo tools and their tests make. */
const TEMP_PREFIX = 'leyyo-';
/**
 * The name Node.js gives a folder of its compile cache, `<version>-<arch>-<hash>-<uid>`
 * (`v26.12.1-arm64-310b2ce3-501`). Only such folders are counted, so a `NODE_COMPILE_CACHE` that
 * names a folder other tools share (`~/.cache`) never loses their folders.
 */
const COMPILE_CACHE_NAME = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?-[a-z0-9_]+-[0-9a-f]+-\d+$/;

/** A folder `leyyo caches` found. */
export interface CacheEntry {
  /** `compile-cache`: a folder of Node's compile cache (one per Node.js version); `temp`: a `leyyo-*` temp folder. */
  readonly kind: 'compile-cache' | 'temp';
  readonly path: string;
  readonly bytes: number;
  /**
   * Whether `--apply` removes it: nothing in it changed for a day, and, for the compile cache, it
   * belongs to another Node.js version than the one running.
   */
  readonly isStale: boolean;
}

/** Where `leyyo caches` looks; the machine's by default. */
export interface CacheScanOptions {
  /** The temp folder of the machine: `os.tmpdir()`. */
  readonly tmp?: string;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly now?: number;
  /** The running Node.js version: `process.version`. */
  readonly nodeVersion?: string;
}

/**
 * The caches the leyyo tools grow on a developer machine: Node's compile cache (tsc, ESLint and
 * Prettier turn it on; `NODE_COMPILE_CACHE` names its folder) and the `leyyo-*` temp folders.
 * npm's own cache (`~/.npm/_cacache`) is npm's business: `npm cache verify` trims it.
 */
export interface CacheTool {
  /**
   * The folder of Node's compile cache the CLI gives the processes it starts:
   * `$XDG_CACHE_HOME/leyyo/node-compile-cache`, `~/.cache/leyyo/node-compile-cache` without it.
   */
  compileCacheDir(env?: Readonly<NodeJS.ProcessEnv>): string;
  /**
   * `env` with `NODE_COMPILE_CACHE` set to `compileCacheDir`, so the compile cache of every
   * project grows in one place instead of the temp folder; a value the developer set stays.
   */
  envOf(env: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv;
  /**
   * The folders of the compile cache (the CLI's, `NODE_COMPILE_CACHE`'s and the temp folder's),
   * only those named as Node.js names them, and the `leyyo-*` temp folders, with their sizes.
   */
  scan(options?: CacheScanOptions): CacheEntry[];
  /** Removes the stale entries, only them; answers what it removed. */
  clear(entries: readonly CacheEntry[]): CacheEntry[];
  /** A size for people: `512 B`, `3.4 MB`, `1.6 GB`. */
  formatSize(bytes: number): string;
}

class CacheToolImpl implements CacheTool {
  compileCacheDir(env: Readonly<NodeJS.ProcessEnv> = process.env): string {
    const base = env['XDG_CACHE_HOME'] ?? '';
    return path.join(
      base === '' ? path.join(os.homedir(), '.cache') : base,
      'leyyo',
      TEMP_COMPILE_CACHE,
    );
  }

  envOf(env: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
    if ((env['NODE_COMPILE_CACHE'] ?? '') !== '') {
      return { ...env };
    }
    return { ...env, NODE_COMPILE_CACHE: this.compileCacheDir(env) };
  }

  scan(options: CacheScanOptions = {}): CacheEntry[] {
    const tmp = options.tmp ?? os.tmpdir();
    const env = options.env ?? process.env;
    const now = options.now ?? Date.now();
    const version = options.nodeVersion ?? process.version;
    const own = env['NODE_COMPILE_CACHE'] ?? '';
    const roots = new Set([
      path.resolve(own === '' ? this.compileCacheDir(env) : own),
      path.resolve(tmp, TEMP_COMPILE_CACHE),
    ]);
    const entries: CacheEntry[] = [];
    for (const root of roots) {
      // Node names a folder of its compile cache `<version>-<arch>-<hash>-<uid>`; anything else
      // in the folder belongs to someone else.
      for (const folder of this._folders(root, (name) => COMPILE_CACHE_NAME.test(name))) {
        const isOld = !path.basename(folder).startsWith(`${version}-`);
        entries.push(this._entry('compile-cache', folder, isOld, now));
      }
    }
    for (const folder of this._folders(tmp, (name) => name.startsWith(TEMP_PREFIX))) {
      entries.push(this._entry('temp', folder, true, now));
    }
    return entries;
  }

  clear(entries: readonly CacheEntry[]): CacheEntry[] {
    const stale = entries.filter((e) => e.isStale);
    for (const entry of stale) {
      fs.rmSync(entry.path, { recursive: true, force: true });
    }
    return stale;
  }

  formatSize(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = bytes;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024;
      unit++;
    }
    return `${unit === 0 ? String(size) : size.toFixed(1)} ${units[unit] ?? 'B'}`;
  }

  /** The folders (never links) in `dir` whose names `accept`; none when it is missing. */
  private _folders(dir: string, accept: (name: string) => boolean): string[] {
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return items
      .filter((i) => i.isDirectory() && accept(i.name))
      .map((i) => path.join(dir, i.name));
  }

  /**
   * The entry of `folder`; stale when `canGo` and nothing in it changed for a day: the newest time
   * of the folder and of everything below it, so a temp folder a running process still writes
   * into is never removed under it.
   */
  private _entry(
    kind: CacheEntry['kind'],
    folder: string,
    canGo: boolean,
    now: number,
  ): CacheEntry {
    const { bytes, newestMs } = this._walk(folder, now);
    return {
      kind,
      path: folder,
      bytes,
      isStale: canGo && now - newestMs >= STALE_MS,
    };
  }

  /**
   * The bytes of the files in `folder` and below, and the newest change time of the folder and
   * of everything below it; links are not followed. What cannot be read counts as changed now,
   * so nothing removes it.
   */
  private _walk(folder: string, now: number): { bytes: number; newestMs: number } {
    let bytes = 0;
    let newestMs = this._mtimeOf(folder, now);
    const stack = [folder];
    for (let dir = stack.pop(); dir !== undefined; dir = stack.pop()) {
      let items: fs.Dirent[];
      try {
        items = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        newestMs = now;
        continue;
      }
      for (const item of items) {
        const file = path.join(dir, item.name);
        try {
          const stat = fs.lstatSync(file);
          newestMs = Math.max(newestMs, stat.mtimeMs);
          if (item.isDirectory()) {
            stack.push(file);
          } else {
            bytes += stat.size;
          }
        } catch {
          // Gone while scanning.
        }
      }
    }
    return { bytes, newestMs };
  }

  /** The change time of a path; `now` when it is gone. */
  private _mtimeOf(file: string, now: number): number {
    try {
      return fs.lstatSync(file).mtimeMs;
    } catch {
      return now;
    }
  }
}

/** The caches of the machine. */
export const cacheTool: CacheTool = new CacheToolImpl();
