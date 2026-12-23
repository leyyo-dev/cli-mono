import fs from 'node:fs';
import path from 'node:path';
import { builtManifest } from './built-manifest.ts';
import { dependencyFile } from './dependency-file.ts';
import { installedDir } from './installed.ts';
import type { ManifestEntry } from './manifest.ts';
import { manifestRef } from './manifest-ref.ts';

/** Reads the entries of a linked package from its sources, without resolving its references. */
type SourceEntries = (dir: string) => readonly ManifestEntry[];

/**
 * The FQNs of the objects the dependencies of a package export, for the references of its
 * manifest: a class of another package is named by its FQN when it has one, else by
 * `@package/Name`.
 */
export interface DependencyFqns {
  /**
   * A reader for one reading of the package in `dir`. A linked dependency (a package of the same
   * monorepo) is read from its sources with `read`, an installed one from its
   * `dist/leyyo.manifest.json`; each at most once per reader.
   */
  reader(dir: string, read: SourceEntries): DependencyFqnReader;
}

/** Finds the FQN of an imported name (`DependencyFqns.reader`). */
export interface DependencyFqnReader {
  /**
   * The FQN of `name` as `module` exports it (`@leyyo/core`, `@leyyo/core/testing`); `undefined`
   * when the package is not installed, has no manifest, or gives the name no FQN (or several).
   */
  of(module: string, name: string): string | undefined;
}

/** The names of a package with an FQN, each with the FQNs it has. */
type Names = ReadonlyMap<string, ReadonlySet<string>>;

/** The sources of a linked package read before, with what told that they did not change. */
interface Cached {
  readonly signature: string;
  readonly names: Names;
}

class DependencyFqnsImpl implements DependencyFqns {
  /**
   * The linked packages read from their sources, by their folder: a package of a monorepo is a
   * dependency of many of its siblings, and a reading of all of them reads it once while its
   * sources stay as they are (`_signatureOf`).
   */
  private readonly _linked = new Map<string, Cached>();

  reader(dir: string, read: SourceEntries): DependencyFqnReader {
    const packages = new Map<string, Names | undefined>();
    return {
      of: (module, name) => {
        const pkg = manifestRef.packageOf(module);
        if (!packages.has(pkg)) {
          packages.set(pkg, this._namesOf(dir, pkg, read));
        }
        const fqns = packages.get(pkg)?.get(name);
        const [fqn] = fqns ?? [];
        return fqns?.size === 1 ? fqn : undefined;
      },
    };
  }

  /** The names with an FQN of the package `pkg` as the package in `dir` finds it. */
  private _namesOf(dir: string, pkg: string, read: SourceEntries): Names | undefined {
    const installed = installedDir(dir, pkg);
    if (installed === undefined) {
      return undefined;
    }
    const real = fs.realpathSync(installed);
    const src = path.join(real, 'src');
    const isLinked = !real.split(path.sep).includes('node_modules');
    if (isLinked && fs.existsSync(src)) {
      if (dependencyFile.read(real, 'package.json') === undefined) {
        return undefined;
      }
      const signature = this._signatureOf(src);
      const cached = this._linked.get(real);
      if (cached?.signature === signature) {
        return cached.names;
      }
      const names = this._index(read(real));
      this._linked.set(real, { signature, names });
      return names;
    }
    const manifest = builtManifest.read(real);
    return manifest === undefined ? undefined : this._index(manifest.entries);
  }

  private _index(entries: readonly ManifestEntry[]): Names {
    const names = new Map<string, Set<string>>();
    for (const e of entries) {
      if (e.fqn !== undefined) {
        names.set(e.name, (names.get(e.name) ?? new Set<string>()).add(e.fqn));
      }
    }
    return names;
  }

  /** The count, the newest change and the size of the `.ts` files below `src`. */
  private _signatureOf(src: string): string {
    let count = 0;
    let newestMs = 0;
    let sizeBytes = 0;
    const walk = (folder: string): void => {
      for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
        const at = path.join(folder, item.name);
        if (item.isDirectory()) {
          walk(at);
        } else if (item.name.endsWith('.ts')) {
          const stat = fs.statSync(at);
          count++;
          newestMs = Math.max(newestMs, stat.mtimeMs);
          sizeBytes += stat.size;
        }
      }
    };
    walk(src);
    return `${String(count)}:${String(newestMs)}:${String(sizeBytes)}`;
  }
}

/** The FQNs of what the dependencies of a package export. */
export const dependencyFqns: DependencyFqns = new DependencyFqnsImpl();
