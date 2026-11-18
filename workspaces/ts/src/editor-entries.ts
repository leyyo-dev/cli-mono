import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { EditorEntry } from './types.ts';

/** The package.json fields the loader reads. */
interface PackageJson {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly workspaces?: unknown;
  readonly leyyo?: { readonly editor?: { readonly entry?: unknown } };
}

/** An editor entry a package declares in its package.json. */
export interface DeclaredEntry {
  /** The package that brings it. */
  readonly pkg: string;
  /** The absolute path of its module. */
  readonly file: string;
}

/**
 * The editor entries the packages of a project bring (`"leyyo": { "editor": { "entry": … } }` in
 * their package.json, next to `"leyyo": { "cli" }`, the leyyo rule `prd.4.2`), found in the
 * project's own `node_modules` and loaded with `require`, so each runs on the project's versions.
 * `@leyyo/cli-ts` never depends on an area.
 */
export interface EditorEntries {
  /**
   * The entries the dependencies of the package at `dir` declare, with those of the root of its
   * monorepo above it, read without loading any code.
   */
  declared(dir: string): DeclaredEntry[];
  /**
   * Loads the entries of `declared(dir)`: the module's `editor` export, else its default export.
   * One that fails to load or is no entry is logged with `log` and left out.
   */
  load(dir: string, log: (message: string) => void): EditorEntry[];
}

class EditorEntriesImpl implements EditorEntries {
  declared(dir: string): DeclaredEntry[] {
    const names = new Set<string>();
    for (const json of this._packagesOf(dir)) {
      for (const deps of [json.dependencies, json.devDependencies, json.peerDependencies]) {
        Object.keys(deps ?? {}).forEach((n) => names.add(n));
      }
    }
    const found: DeclaredEntry[] = [];
    for (const pkg of [...names].sort()) {
      const pkgDir = this._installed(dir, pkg);
      const entry = pkgDir === undefined ? undefined : this._json(pkgDir)?.leyyo?.editor?.entry;
      if (pkgDir !== undefined && typeof entry === 'string') {
        found.push({ pkg, file: path.resolve(pkgDir, entry) });
      }
    }
    return found;
  }

  load(dir: string, log: (message: string) => void): EditorEntry[] {
    const load = createRequire(import.meta.url);
    const entries: EditorEntry[] = [];
    for (const declared of this.declared(dir)) {
      try {
        const loaded = load(declared.file) as { editor?: unknown; default?: unknown } | undefined;
        const entry = loaded?.editor ?? loaded?.default;
        if (this._isEntry(entry)) {
          entries.push(entry);
          log(`loaded the editor entry of ${declared.pkg} (${declared.file})`);
        } else {
          log(`${declared.pkg}: ${declared.file} exports no editor entry (editor or default)`);
        }
      } catch (e) {
        log(`${declared.pkg}: the editor entry ${declared.file} failed to load: ${String(e)}`);
      }
    }
    return entries;
  }

  /** The package.json of `dir` and of the monorepo root above it, when there is one. */
  private _packagesOf(dir: string): PackageJson[] {
    const jsons: PackageJson[] = [];
    for (let at = path.resolve(dir); ; at = path.dirname(at)) {
      const json = this._json(at);
      if (json !== undefined && (jsons.length === 0 || json.workspaces !== undefined)) {
        jsons.push(json);
        if (json.workspaces !== undefined) {
          return jsons;
        }
      }
      if (path.dirname(at) === at) {
        return jsons;
      }
    }
  }

  /** The folder of package `name` as Node finds it from `dir`: `node_modules` there or above. */
  private _installed(dir: string, name: string): string | undefined {
    for (let at = path.resolve(dir); ; at = path.dirname(at)) {
      const candidate = path.join(at, 'node_modules', name);
      if (fs.existsSync(path.join(candidate, 'package.json'))) {
        return candidate;
      }
      if (path.dirname(at) === at) {
        return undefined;
      }
    }
  }

  private _json(dir: string): PackageJson | undefined {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as PackageJson;
    } catch {
      return undefined;
    }
  }

  private _isEntry(value: unknown): value is EditorEntry {
    return (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as { name?: unknown }).name === 'string'
    );
  }
}

/** The editor entries of the packages of a project. */
export const editorEntries: EditorEntries = new EditorEntriesImpl();
