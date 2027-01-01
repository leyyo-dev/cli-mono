import {
  configSections,
  dependencyManifests,
  errorStatus,
  fieldDefaults,
  manifestRef,
  type ConfigSectionKey,
  type Manifest,
} from '@leyyo/cli-manifest';
import type { SyncDefinition } from '@leyyo/cli-sync';
import { DeveloperError } from '@leyyo/core';
import { type I18nCatalog, i18nCatalogFiles, i18nCheck } from '@leyyo/i18n';
import { syncBoundKinds, type SyncBoundKind, type SyncBoundRun } from './sync-bound-kinds.ts';
import { MANIFEST_WORD } from './sync-manifest.ts';
import { syncCatalogs } from './sync-catalogs.ts';
import type { SyncServer } from './sync-server.ts';

/**
 * The language of the texts in the code, which the others are translated from: a server that sees
 * another source text knows that they are outdated.
 */
const SOURCE_LANGUAGE = 'en';

/** A built package whose definitions are registered. */
export interface SyncPackage {
  readonly dir: string;
  readonly name: string;
  readonly version: string;
  /** The manifest of its build. */
  readonly manifest: Manifest;
}

/**
 * A kind of definition `leyyo sync` registers. A new kind of the CLI is one entry of `KINDS`;
 * one that loads the code of the project comes with a package (`syncBoundKinds`).
 */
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
    run: SyncBoundRun,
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

/**
 * The exported literals and enums; both are lists of values a field may have. One whose values
 * cannot be read (a list made at run time) goes without `values`, as an error without its status:
 * an empty list would say that it has none, and leaving it out that it is gone.
 */
function enumsOf({ manifest }: SyncPackage, warn: (line: string) => void): SyncDefinition[] {
  return manifest.entries.flatMap(({ fqn, name, kind, values, isExported, file, line }) => {
    if ((kind !== 'literal' && kind !== 'enum') || !isExported || fqn === undefined) {
      return [];
    }
    if (values === undefined) {
      warn(
        `${name}: its values are not known, as its list cannot be read from the sources (${file}:${String(line)})`,
      );
    }
    return [{ name: fqn, definition: { kind, ...(values === undefined ? {} : { values }) } }];
  });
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
    summary:
      'the catalogs of texts: their keys with the source text, and the texts the server lacks',
    definitions: (pkg) =>
      syncCatalogs.of([pkg]).flatMap((c) =>
        Object.entries(c.values).map(([key, value]) => {
          const text = value[SOURCE_LANGUAGE];
          return {
            name: `${c.name}/${key}`,
            definition: {
              catalog: c.name,
              type: c.type,
              key,
              ...(text === undefined ? {} : { source: { language: SOURCE_LANGUAGE, text } }),
            },
          };
        }),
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
            key.isInitialHidden === true
              ? ({ kind: 'hidden' } as const)
              : key.initial === undefined
                ? undefined
                : fieldDefaults.of(key.field, key.key, key.initial);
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
  enum: {
    summary: 'the literals and enums with their values',
    definitions: enumsOf,
  },
  error: {
    summary: 'the error classes with their status, default message and params',
    definitions: errorsOf,
  },
};

/** A kind as the listing of `leyyo sync` shows it. */
export interface SyncKindLine extends Pick<SyncBoundKind, 'word' | 'summary'> {
  /** The package that brings it; missing for a kind of the CLI. */
  readonly pkg?: string;
  readonly isMissing: boolean;
}

/** The kinds of `leyyo sync`. */
export interface SyncKinds {
  /** The words of the CLI's own kinds, which are words of `leyyo list` too. */
  readonly words: readonly string[];
  /**
   * Its own kinds and those of the packages, in the order of `--all`.
   * @throws {DeveloperError} `leyyo.cli.contribution-clash` when a word has two owners.
   */
  of(dirs: readonly string[], root: string): SyncKindLine[];
  /** A kind of the CLI, or one of `all`. */
  find(word: string, all: readonly SyncKindLine[]): SyncKind | undefined;
}

class SyncKindsImpl implements SyncKinds {
  readonly words = Object.keys(KINDS);

  of(dirs: readonly string[], root: string): SyncKindLine[] {
    const bound = syncBoundKinds.of(dirs, root);
    const taken = bound.find((b) => b.word === MANIFEST_WORD || this.words.includes(b.word));
    if (taken !== undefined) {
      throw new DeveloperError(
        'leyyo.cli.contribution-clash',
        `${taken.pkg} brings the kind ${taken.word}, which is one of the CLI`,
        {
          word: taken.word,
          packages: [taken.pkg, '@leyyo/cli'],
          hint: 'A word has one owner, under every command; a package never replaces a kind of the CLI.',
          fix: `Remove ${taken.pkg}, or give the kind another word in its package.json (leyyo.cli.kinds).`,
        },
      );
    }
    return [
      ...Object.entries(KINDS).map(([word, { summary }]) => ({ word, summary, isMissing: false })),
      ...bound,
    ];
  }

  find(word: string, all: readonly SyncKindLine[]): SyncKind | undefined {
    if (Object.hasOwn(KINDS, word)) {
      return KINDS[word];
    }
    const line = all.find((l) => l.word === word);
    return line === undefined
      ? undefined
      : {
          summary: line.summary,
          definitions: (pkg, warn, run) => syncBoundKinds.definitions(word, pkg, warn, run),
        };
  }
}

/** The kinds of `leyyo sync`. */
export const syncKinds: SyncKinds = new SyncKindsImpl();
