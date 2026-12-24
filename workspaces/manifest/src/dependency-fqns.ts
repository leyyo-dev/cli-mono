import fs from 'node:fs';
import path from 'node:path';
import { builtManifest } from './built-manifest.ts';
import { dependencyFile } from './dependency-file.ts';
import { installedDir } from './installed.ts';
import type { Manifest } from './manifest.ts';
import { manifestRef } from './manifest-ref.ts';

/** What tells the FQNs of a package: its entries, and the classes that share a name. */
export type FqnSource = Pick<Manifest, 'entries' | 'sameNames'>;

/** Reads a linked package from its sources, without resolving its references. */
type SourceEntries = (dir: string) => FqnSource;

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
   * when the package is not installed, has no manifest, or gives the name no FQN (or several). Of
   * two classes with the name it is the one `module` exports, also under another name.
   */
  of(module: string, name: string): string | undefined;
}

/** The FQNs of a package. */
interface Names {
  /** The names with an FQN that one class has, each with the FQNs it has. */
  readonly byName: ReadonlyMap<string, ReadonlySet<string>>;
  /** What the entry points export for the others (`sameNames`), with its FQN when it has one. */
  readonly byExport: ReadonlyMap<string, string | undefined>;
}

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
        const names = packages.get(pkg);
        const spec = manifestRef.ofPackage(module, name);
        if (names?.byExport.has(spec) === true) {
          return names.byExport.get(spec);
        }
        const fqns = names?.byName.get(name);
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
    return manifest === undefined ? undefined : this._index(manifest);
  }

  private _index({ entries, sameNames = [] }: FqnSource): Names {
    const shared = new Set(sameNames.filter((s) => s.ref !== s.name).map((s) => s.name));
    const byName = new Map<string, Set<string>>();
    for (const e of entries) {
      if (e.fqn !== undefined && !shared.has(e.name)) {
        byName.set(e.name, (byName.get(e.name) ?? new Set<string>()).add(e.fqn));
      }
    }
    const byExport = new Map(
      sameNames.flatMap((s) => {
        const fqn = entries.find(
          (e) => e.name === s.name && e.file === s.file && e.fqn !== undefined,
        )?.fqn;
        return (s.exports ?? []).map((spec) => [spec, fqn] as const);
      }),
    );
    return { byName, byExport };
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
