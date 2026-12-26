import fs from 'node:fs';
import path from 'node:path';
import type { NamespaceLock } from '@leyyo/core';
import { sourceNames } from './names.ts';
import { projectLayout } from './project-layout.ts';

/**
 * The namespace of a package as the CLI sees it (common-220): what its `src/leyyo/namespace.ts`
 * says (`src/namespace.ts` in a package that has not moved, `projectLayout`), and the lock its
 * package.json keeps (`"leyyo": { "namespace": { prefix, derivedFrom } }`), so a derived namespace
 * never changes silently when the package is renamed. The lock lives in package.json, which is
 * committed, not in `dist/` alone, which every build removes first; the build copies it into
 * `dist/leyyo.manifest.json` and its summary, which a service reads at the start.
 */
export interface PackageNamespace {
  /**
   * The namespace of the package in `dir`: the prefix written in its namespace file, the one
   * derived from the package name for `defineNamespace()` (with `derivedFrom`), or the
   * `leyyo.fqn` of package.json of a types-only package; `undefined` without one.
   */
  of(dir: string): NamespaceLock | undefined;
  /**
   * The file that defines the namespace of the package in `dir`, relative to it:
   * `src/leyyo/namespace.ts`, else `src/namespace.ts`, else the one `namespace.ts` below `src` that
   * calls `defineNamespace` (`src/shop/namespace.ts`, common-1778); `undefined` when there is none,
   * or several and none at those places (`filesOf` names them).
   */
  fileOf(dir: string): string | undefined;
  /**
   * Every `namespace.ts` below `src` of the package in `dir` that calls `defineNamespace`,
   * relative to it and sorted; `src/assets` is skipped.
   */
  filesOf(dir: string): readonly string[];
  /** The lock kept in the package.json of `dir`, or `undefined` without one. */
  lockOf(dir: string): NamespaceLock | undefined;
  /** Writes the lock into the package.json of `dir`, keeping its other fields. */
  writeLock(dir: string, lock: NamespaceLock): void;
  /**
   * Removes the lock from the package.json of `dir`, keeping its other fields; answers whether
   * there was one.
   */
  dropLock(dir: string): boolean;
}

interface PackageJson {
  name?: unknown;
  leyyo?: { fqn?: unknown; namespace?: { prefix?: unknown; derivedFrom?: unknown } };
}

class PackageNamespaceImpl implements PackageNamespace {
  of(dir: string): NamespaceLock | undefined {
    const json = this._json(dir);
    const relative = this.fileOf(dir);
    if (relative !== undefined) {
      const text = fs.readFileSync(path.join(dir, relative), 'utf8');
      const name = typeof json.name === 'string' ? json.name : path.basename(dir);
      const prefix = sourceNames.fqnPrefixOf(text, name);
      if (prefix === undefined) {
        return undefined;
      }
      return sourceNames.isNamespaceDerived(text) ? { prefix, derivedFrom: name } : { prefix };
    }
    // A types-only package has no core and no namespace file; its package.json names the prefix.
    return typeof json.leyyo?.fqn === 'string' ? { prefix: json.leyyo.fqn } : undefined;
  }

  fileOf(dir: string): string | undefined {
    const own = projectLayout.namespaceIn(dir);
    if (fs.existsSync(path.join(dir, own))) {
      return own;
    }
    const files = this.filesOf(dir);
    return files.length === 1 ? files[0] : undefined;
  }

  filesOf(dir: string): readonly string[] {
    const src = path.join(dir, 'src');
    if (!fs.existsSync(src)) {
      return [];
    }
    return fs
      .readdirSync(src, { recursive: true, encoding: 'utf8' })
      .map((p) => p.split(path.sep).join('/'))
      .filter(
        (p) =>
          path.posix.basename(p) === 'namespace.ts' &&
          !p.startsWith('assets/') &&
          !p.split('/').includes('node_modules'),
      )
      .map((p) => `src/${p}`)
      .filter((p) => fs.readFileSync(path.join(dir, p), 'utf8').includes('defineNamespace('))
      .sort((a, b) => a.localeCompare(b, 'en'));
  }

  lockOf(dir: string): NamespaceLock | undefined {
    const lock = this._json(dir).leyyo?.namespace;
    if (typeof lock?.prefix !== 'string') {
      return undefined;
    }
    return typeof lock.derivedFrom === 'string'
      ? { prefix: lock.prefix, derivedFrom: lock.derivedFrom }
      : { prefix: lock.prefix };
  }

  writeLock(dir: string, lock: NamespaceLock): void {
    const file = path.join(dir, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const leyyo = (json['leyyo'] ?? {}) as Record<string, unknown>;
    json['leyyo'] = { ...leyyo, namespace: lock };
    fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  }

  dropLock(dir: string): boolean {
    const file = path.join(dir, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const leyyo = json['leyyo'] as Record<string, unknown> | undefined;
    if (leyyo?.['namespace'] === undefined) {
      return false;
    }
    Reflect.deleteProperty(leyyo, 'namespace');
    if (Object.keys(leyyo).length === 0) {
      Reflect.deleteProperty(json, 'leyyo');
    }
    fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
    return true;
  }

  private _json(dir: string): PackageJson {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as PackageJson;
  }
}

/** The namespace of a package and its lock in package.json. */
export const packageNamespace: PackageNamespace = new PackageNamespaceImpl();
