import {
  configSections,
  dependencyManifests,
  errorStatus,
  manifestRef,
  type ConfigSectionKey,
  type Manifest,
} from '@leyyo/cli-manifest';
import { DeveloperError } from '@leyyo/core';
import { type I18nCatalog, i18nCatalogFiles, i18nCheck } from '@leyyo/i18n';
import { syncCatalogs } from './sync-catalogs.ts';
import { syncDefaults } from './sync-default.ts';
import { syncSchemas, type SyncSchemaRun } from './sync-schemas.ts';
import type { SyncDefinition, SyncServer } from './sync-server.ts';

/** A built package whose definitions are registered. */
export interface SyncPackage {
  readonly dir: string;
  readonly name: string;
  readonly version: string;
  /** The manifest of its build. */
  readonly manifest: Manifest;
}

/** A kind of definition `leyyo sync` registers. A new kind is one entry of `KINDS`. */
export interface SyncKind {
  /** What it registers, in one line. */
  readonly summary: string;
  /**
   * The definitions of a package; `warn` takes what the developer should know of them.
   * `undefined` when they cannot be told, which is not the same as none: nothing is registered.
   */
  definitions(
    pkg: SyncPackage,
    warn: (line: string) => void,
    run: SyncSchemaRun,
  ): SyncDefinition[] | undefined;
  /**
   * What goes to a contract of its own before the definitions; answers a line per difference and
   * writes only with `isWrite`.
   */
  beside?(server: SyncServer, pkg: SyncPackage, isWrite: boolean): Promise<string[]>;
}

/** The keys of the config sections of a package, with the name of their section. */
function configKeysOf(
  pkg: SyncPackage,
  warn: (line: string) => void,
): { readonly section: string; readonly key: ConfigSectionKey; readonly name: string }[] {
  return configSections.of(pkg.dir, pkg.manifest).flatMap(({ entry, keys, unread }) => {
    // The name the config area of the hub declares the section with.
    const section = entry.configPath ?? entry.fqn ?? entry.name;
    if (unread.length > 0) {
      warn(`${entry.name}: the fields of ${unread.join(', ')} could not be read and are left out`);
    }
    return keys.map((key) => ({
      section,
      key,
      name: `${entry.fqn ?? entry.name}#${key.field}`,
    }));
  });
}

/** What a config field and a secret have in common. */
function fieldOf(section: string, key: ConfigSectionKey): Record<string, unknown> {
  return {
    section,
    field: key.field,
    env: key.key,
    aliases: key.aliases,
    type: key.type ?? 'unknown',
    isRequired: !key.isOptional && key.initial === undefined && key.isInitialHidden !== true,
  };
}

/** The exported literals and enums; both are lists of values a field may have. */
function enumsOf({ manifest }: SyncPackage): SyncDefinition[] {
  return manifest.entries.flatMap((e) =>
    (e.kind === 'literal' || e.kind === 'enum') && e.isExported && e.fqn !== undefined
      ? [{ name: e.fqn, definition: { kind: e.kind, values: e.values ?? [] } }]
      : [],
  );
}

/** The exported error classes: what a caller tells them apart by and gets with them. */
function errorsOf({ dir, manifest }: SyncPackage, warn: (line: string) => void): SyncDefinition[] {
  const entries = manifest.entries.filter((e) => e.kind === 'error' && e.isExported);
  const others = entries.length === 0 ? [] : dependencyManifests(dir);
  return entries.flatMap((e) => {
    if (e.fqn === undefined) {
      return [];
    }
    const status = errorStatus.of(e, manifest, others);
    if (status === undefined) {
      warn(
        `${e.name}: its status is not known, as ${e.parent ?? 'its base class'} is not in reach`,
      );
    }
    const parent = manifestRef.resolve(e.parent, manifest, others)?.fqn;
    return [
      {
        name: e.fqn,
        definition: {
          // An error that holds others has the status of those.
          ...(typeof status === 'number' ? { status } : {}),
          ...(e.message === undefined ? {} : { message: e.message }),
          params: e.params ?? [],
          ...(parent === undefined ? {} : { extends: parent }),
        },
      },
    ];
  });
}

/** How often a catalog is read and written again when another writer is first. */
const MAX_WRITES = 5;

/**
 * Adds the texts a catalog of the server lacks; answers a line per text. The write names the
 * version it was read at: when a translator saved in between, the catalog is read and merged again,
 * so no text is lost.
 */
async function addTexts(
  server: SyncServer,
  catalog: I18nCatalog,
  isWrite: boolean,
): Promise<string[]> {
  const at = `/leyyo/i18n/catalogs/${encodeURIComponent(catalog.name)}`;
  for (let count = 0; count < MAX_WRITES; count += 1) {
    const held = await server.getVersioned(at);
    const { added, catalog: merged } = i18nCatalogFiles.merge(
      held === undefined ? undefined : i18nCheck.catalog(held.body),
      catalog,
    );
    const { type, values } = merged;
    const isDone =
      added.length === 0 ||
      !isWrite ||
      (await server.putVersioned(at, { type, values, by: 'leyyo sync' }, held?.version));
    if (isDone) {
      return added.map((text) => `+ text ${catalog.name}/${text}`);
    }
  }
  throw new DeveloperError(
    'leyyo.cli.sync.busy',
    `The catalog ${catalog.name} changed on the server each of the ${String(MAX_WRITES)} times it was written`,
    {
      catalog: catalog.name,
      hint: 'Another writer saves it all the time (an import, a second pipeline), or the server answers 412 to every write. What was sent before this catalog is kept.',
      fix: 'Run leyyo sync i18n again once the other writer is done; it adds only what is still missing.',
    },
  );
}

/** The kinds by their word of `leyyo list`, in the order of `--all`. */
const KINDS: Readonly<Record<string, SyncKind>> = {
  i18n: {
    summary: 'the catalogs of texts: their keys, and the texts the server lacks',
    definitions: (pkg) =>
      syncCatalogs.of([pkg]).flatMap((c) =>
        Object.keys(c.values).map((key) => ({
          name: `${c.name}/${key}`,
          definition: { catalog: c.name, type: c.type, key },
        })),
      ),
    beside: async (server, pkg, isWrite) => {
      const lines: string[] = [];
      for (const catalog of syncCatalogs.of([pkg])) {
        lines.push(...(await addTexts(server, catalog, isWrite)));
      }
      return lines;
    },
  },
  config: {
    summary: 'the config fields with their type and default',
    definitions: (pkg, warn) =>
      configKeysOf(pkg, warn)
        .filter(({ key }) => !key.isSecret)
        .map(({ section, key, name }) => {
          const initial =
            key.initial === undefined
              ? undefined
              : syncDefaults.of(key.field, key.key, key.initial);
          if (initial?.kind === 'hidden') {
            warn(
              `${key.key} looks like a credential: its default is not sent; mark the field @Secret()`,
            );
          }
          return {
            name,
            definition: {
              ...fieldOf(section, key),
              hasDefault: initial !== undefined,
              ...(initial?.kind === 'value' ? { default: initial.value } : {}),
              ...(initial?.kind === 'hidden' ? { isDefaultHidden: true } : {}),
            },
          };
        }),
  },
  secret: {
    summary: 'the secrets by name and type, never a value',
    definitions: (pkg, warn) =>
      configKeysOf(pkg, warn)
        .filter(({ key }) => key.isSecret)
        .map(({ section, key, name }) => ({ name, definition: fieldOf(section, key) })),
  },
  enums: {
    summary: 'the literals and enums with their values',
    definitions: enumsOf,
  },
  errors: {
    summary: 'the error classes with their status, default message and params',
    definitions: errorsOf,
  },
  schemas: {
    summary: 'the DTOs and entities as JSON Schema, made by @leyyo/doc of the project',
    definitions: (pkg, warn, run) => syncSchemas.of(pkg, warn, run),
  },
};

/** The kinds of `leyyo sync`. */
export interface SyncKinds {
  /** Their words, which are words of `leyyo list` too. */
  readonly words: readonly string[];
  find(word: string): SyncKind | undefined;
}

class SyncKindsImpl implements SyncKinds {
  readonly words = Object.keys(KINDS);

  find(word: string): SyncKind | undefined {
    return Object.hasOwn(KINDS, word) ? KINDS[word] : undefined;
  }
}

/** The kinds of `leyyo sync`. */
export const syncKinds: SyncKinds = new SyncKindsImpl();
