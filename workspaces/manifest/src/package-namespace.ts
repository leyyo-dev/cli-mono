import fs from 'node:fs';
import path from 'node:path';
import type { NamespaceLock } from '@leyyo/core';
import { sourceNames } from './names.ts';

/**
 * The namespace of a package as the CLI sees it (common-220): what its `src/namespace.ts` says,
 * and the lock its package.json keeps (`"leyyo": { "namespace": { prefix, derivedFrom } }`), so
 * a derived namespace never changes silently when the package is renamed. The lock lives in
 * package.json, which is committed, not in `dist/` alone, which every build removes first; the
 * build copies it into `dist/leyyo.manifest.json`, where `@leyyo/core` reads it at the start.
 */
export interface PackageNamespace {
  /**
   * The namespace of the package in `dir`: the prefix written in `src/namespace.ts`, the one
   * derived from the package name for `defineNamespace()` (with `derivedFrom`), or the
   * `leyyo.fqn` of package.json of a types-only package; `undefined` without one.
   */
  of(dir: string): NamespaceLock | undefined;
  /** The lock kept in the package.json of `dir`, or `undefined` without one. */
  lockOf(dir: string): NamespaceLock | undefined;
  /** Writes the lock into the package.json of `dir`, keeping its other fields. */
  writeLock(dir: string, lock: NamespaceLock): void;
}

interface PackageJson {
  name?: unknown;
  leyyo?: { fqn?: unknown; namespace?: { prefix?: unknown; derivedFrom?: unknown } };
}

class PackageNamespaceImpl implements PackageNamespace {
  of(dir: string): NamespaceLock | undefined {
    const json = this._json(dir);
    const file = path.join(dir, 'src', 'namespace.ts');
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8');
      const name = typeof json.name === 'string' ? json.name : path.basename(dir);
      const prefix = sourceNames.fqnPrefixOf(text, name);
      if (prefix === undefined) {
        return undefined;
      }
      return sourceNames.isNamespaceDerived(text) ? { prefix, derivedFrom: name } : { prefix };
    }
    // A types-only package has no core and no src/namespace.ts; its package.json names the prefix.
    return typeof json.leyyo?.fqn === 'string' ? { prefix: json.leyyo.fqn } : undefined;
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

  private _json(dir: string): PackageJson {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as PackageJson;
  }
}

/** The namespace of a package and its lock in package.json. */
export const packageNamespace: PackageNamespace = new PackageNamespaceImpl();
