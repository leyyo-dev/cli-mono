import fs from 'node:fs';
import path from 'node:path';
import { dependencyManifests } from './deps.ts';
import { fieldSource } from './field-source.ts';
import { installedDir } from './installed.ts';
import type { Manifest, ManifestEntry, ManifestField } from './manifest.ts';
import { manifestRef, type ResolvedRef } from './manifest-ref.ts';
import { packageReading } from './package-reading.ts';

/** An environment key of a config section, as the config engine of `@leyyo/core` reads it. */
export interface ConfigSectionKey {
  /** `BUCKET_S3_ACCESS_KEY_ID`, `BROKER_KAFKA_INSECURE_REASON` of a nested class. */
  readonly key: string;
  /** The field it fills, dotted for one of a nested class: `insecure.reason`. */
  readonly field: string;
  /** The type of the field as it is written: `leyyo.core.PlainText | undefined`. */
  readonly type: string | undefined;
  /** The manifest the type is written in, for `manifestRef.resolve`, and those it depends on. */
  readonly home: Manifest;
  readonly others: readonly Manifest[];
  /**
   * The initializer as written, a constant of the package or of one it depends on by its value;
   * missing without one, and always for a secret.
   */
  readonly initial?: string;
  /** It has a default, which is never told: of a secret, or one that looks like a credential. */
  readonly isInitialHidden?: true;
  readonly isOptional: boolean;
  readonly isSecret: boolean;
  /** Its `@Alias` keys. */
  readonly aliases: readonly string[];
  /** The key read last, of the section it falls back to: `CACHE_REDIS_PREFIX`. */
  readonly fallback?: string;
}

/** A config section with every key it is read from. */
export interface ConfigSection {
  readonly entry: ManifestEntry;
  readonly keys: readonly ConfigSectionKey[];
  /** The base classes whose fields could not be read, as they are written: their keys are missing. */
  readonly unread: readonly string[];
}

/**
 * The environment keys of the config sections of a package with everything a section inherits:
 * the manifest holds the fields a class declares itself, this follows its `parent` through the
 * package and the packages it depends on, `forkConfig`, the classes a method makes
 * (`awsCredentials.fieldsOf(Object)`) and the nested classes (`insecure: TransportInsecureConfig`),
 * in the order and with the rules of the config engine. Nothing is run.
 */
export interface ConfigSections {
  /** The sections of the package in `dir`, whose manifest is `manifest`, in its order. */
  of(dir: string, manifest: Manifest): readonly ConfigSection[];
}

/** A package whose classes are read. */
interface Home {
  readonly dir: string;
  readonly manifest: Manifest;
  readonly others: readonly Manifest[];
}

/** A field with the package it is written in, where its type is resolved. */
interface OwnedField {
  readonly field: ManifestField;
  readonly home: Home;
}

/** How many classes up, and how many nested classes down, are followed. */
const MAX_DEPTH = 10;
/** The kinds of an entry whose class can be a part of a section. */
const FIELD_KINDS: readonly string[] = ['dto', 'config', 'settings'];

class ConfigSectionsImpl implements ConfigSections {
  of(dir: string, manifest: Manifest): readonly ConfigSection[] {
    return packageReading.share(() => {
      const entries = manifest.entries.filter((e) => e.kind === 'config');
      if (entries.length === 0) {
        return [];
      }
      const home = this._homeOf(fs.realpathSync(dir), manifest);
      return entries.map((entry) => {
        const unread = new Set<string>();
        const fields = this._fieldsOf(entry, home, unread, 0);
        const keys = this._keysOf(fields, entry.prefix ?? '', entry.fallback, [], unread);
        return { entry, keys, unread: [...unread] };
      });
    });
  }

  private _homeOf(dir: string, manifest: Manifest): Home {
    const others = packageReading.once(`dependencies:${dir}`, () => dependencyManifests(dir));
    return { dir, manifest, others };
  }

  /** The fields of a class: those of its bases that it does not declare again, then its own. */
  private _fieldsOf(
    entry: ManifestEntry,
    home: Home,
    unread: Set<string>,
    depth: number,
  ): OwnedField[] {
    const base = this._baseFields(entry.parent, home, unread, depth);
    if (entry.isFork === true && base.length > 0) {
      return base;
    }
    const known = this._isLinked(home.dir)
      ? new Map<string, readonly string[]>()
      : fieldSource.aliasesOf(home.dir, entry);
    const own = (entry.fields ?? []).map((field): OwnedField => {
      const above = base.find((b) => b.field.name === field.name)?.field;
      const aliases = field.aliases ?? known.get(field.name) ?? above?.aliases;
      return {
        // The marks of a field declared again stay: the core reads those of the base class too.
        field: {
          ...field,
          isSecret: field.isSecret || above?.isSecret === true,
          ...(aliases === undefined ? {} : { aliases }),
        },
        home,
      };
    });
    const names = new Set(own.map((o) => o.field.name));
    return [...base.filter((b) => !names.has(b.field.name)), ...own];
  }

  private _baseFields(
    parent: string | undefined,
    home: Home,
    unread: Set<string>,
    depth: number,
  ): OwnedField[] {
    if (parent === undefined || parent === 'Object') {
      return [];
    }
    if (depth > MAX_DEPTH) {
      unread.add(parent);
      return [];
    }
    const call = manifestRef.callOf(parent);
    if (call !== undefined) {
      const made = this._madeFields(call.callee, home);
      if (made === undefined) {
        unread.add(parent);
        return [];
      }
      const names = new Set(made.map((m) => m.field.name));
      const base = call.args.flatMap((a) => this._baseFields(a, home, unread, depth + 1));
      return [...base.filter((b) => !names.has(b.field.name)), ...made];
    }
    const found = this._found(parent, home);
    if (found === undefined) {
      unread.add(parent);
      return [];
    }
    return this._fieldsOf(found.entry, found.home, unread, depth + 1);
  }

  /** The fields of the class `awsCredentials.fieldsOf(...)` makes, in a dependency or the package. */
  private _madeFields(callee: string, home: Home): OwnedField[] | undefined {
    const parts = callee.split('.');
    const [owner, method] = parts;
    if (parts.length !== 2 || owner === undefined || method === undefined) {
      return undefined;
    }
    for (const manifest of [home.manifest, ...home.others]) {
      const dir = manifest === home.manifest ? home.dir : this._dirOf(home, manifest);
      const fields = dir === undefined ? undefined : this._madeIn(dir, owner, method);
      if (dir !== undefined && fields !== undefined) {
        const maker = manifest === home.manifest ? home : this._homeOf(dir, manifest);
        return fields.map((field) => ({ field, home: maker }));
      }
    }
    return undefined;
  }

  private _madeIn(
    dir: string,
    owner: string,
    method: string,
  ): readonly ManifestField[] | undefined {
    return packageReading.once(`made:${dir}:${owner}.${method}`, () =>
      fieldSource.madeBy(dir, owner, method),
    );
  }

  /** The class with fields a reference names, and the package it is in. */
  private _found(ref: string, home: Home): { entry: ManifestEntry; home: Home } | undefined {
    const resolved = this._resolved(ref, home);
    const { entry, manifest } = resolved ?? {};
    if (entry === undefined || manifest === undefined || !FIELD_KINDS.includes(entry.kind)) {
      return undefined;
    }
    if (manifest === home.manifest) {
      return { entry, home };
    }
    const dir = this._dirOf(home, manifest);
    return dir === undefined ? undefined : { entry, home: this._homeOf(dir, manifest) };
  }

  private _resolved(ref: string, home: Home): ResolvedRef | undefined {
    const resolved = manifestRef.resolve(ref, home.manifest, home.others);
    if (resolved?.entry !== undefined || manifestRef.parse(ref).kind !== 'local') {
      return resolved;
    }
    // Manifests before the references of 2026-12-23 name a class of another package by its name.
    const named = home.others
      .map((m) => manifestRef.resolve(ref, m))
      .filter((r) => r?.entry?.isExported === true);
    return named.length === 1 ? named[0] : resolved;
  }

  private _dirOf(home: Home, manifest: Manifest): string | undefined {
    const dir = installedDir(home.dir, manifest.package.name);
    return dir === undefined ? undefined : fs.realpathSync(dir);
  }

  private _isLinked(dir: string): boolean {
    return fs.existsSync(path.join(dir, 'src'));
  }

  private _keysOf(
    fields: readonly OwnedField[],
    prefix: string,
    fallback: string | undefined,
    above: readonly string[],
    unread: Set<string>,
  ): ConfigSectionKey[] {
    return fields.flatMap(({ field, home }) => {
      const name = this._upperSnake(field.name);
      const key = prefix === '' ? name : `${prefix}_${name}`;
      const last = fallback === undefined ? undefined : `${fallback}_${name}`;
      const at = [...above, field.name];
      const type = field.type?.replace(/\s*\|\s*undefined\b/, '').trim();
      const nested =
        type === undefined || at.length > MAX_DEPTH ? undefined : this._found(type, home);
      if (nested !== undefined) {
        const inner = this._fieldsOf(nested.entry, nested.home, unread, 0);
        if (inner.length > 0) {
          return this._keysOf(inner, key, last, at, unread);
        }
      }
      const aliases = field.aliases ?? [];
      return [
        {
          key,
          field: at.join('.'),
          type: field.type,
          home: home.manifest,
          others: home.others,
          ...(field.isInitialHidden === true
            ? { isInitialHidden: true as const }
            : field.initial === undefined || /^undefined\b/.test(field.initial)
              ? {}
              : field.isSecret
                ? { isInitialHidden: true as const }
                : { initial: this._constant(field.initial, home) ?? field.initial }),
          isOptional: field.isOptional,
          isSecret: field.isSecret,
          aliases,
          // A secret never comes from the section a config falls back to.
          ...(last === undefined || field.isSecret || aliases.includes(last)
            ? {}
            : { fallback: last }),
        },
      ];
    });
  }

  /** The value of `CACHE_DEFAULT_COMMAND_TIMEOUT_MS`, from the package or one it depends on. */
  private _constant(initial: string, home: Home): string | undefined {
    if (!/^[A-Z][A-Z0-9_]+$/.test(initial)) {
      return undefined;
    }
    const dirs = [home.dir, ...home.others.map((m) => this._dirOf(home, m))];
    for (const dir of dirs) {
      const value =
        dir === undefined
          ? undefined
          : packageReading.once(`constant:${dir}:${initial}`, () =>
              fieldSource.constantOf(dir, initial),
            );
      if (value !== undefined) {
        return value;
      }
    }
    return undefined;
  }

  /** `poolSize` → `POOL_SIZE`, as the config engine names keys. */
  private _upperSnake(name: string): string {
    return name
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
      .toUpperCase();
  }
}

/** Reads the environment keys of the config sections of a package. */
export const configSections: ConfigSections = new ConfigSectionsImpl();
