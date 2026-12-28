import { configSections, type ConfigSectionKey, type Manifest } from '@leyyo/cli-manifest';
import { i18nCatalogFiles, i18nCheck } from '@leyyo/i18n';
import { syncCatalogs } from './sync-catalogs.ts';
import { syncDefaults } from './sync-default.ts';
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
  /** The definitions of a package; `warn` takes what the developer should know of them. */
  definitions(pkg: SyncPackage, warn: (line: string) => void): SyncDefinition[];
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
        const at = `/leyyo/i18n/catalogs/${encodeURIComponent(catalog.name)}`;
        const held = await server.get(at);
        const merged = i18nCatalogFiles.merge(
          held === undefined ? undefined : i18nCheck.catalog(held),
          catalog,
        );
        if (merged.added.length === 0) {
          continue;
        }
        lines.push(...merged.added.map((text) => `+ text ${catalog.name}/${text}`));
        if (isWrite) {
          const { type, values } = merged.catalog;
          await server.put(at, { type, values, by: 'leyyo sync' });
        }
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
