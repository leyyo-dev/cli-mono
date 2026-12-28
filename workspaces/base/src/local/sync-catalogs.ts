import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { i18nDefinitions, type Manifest } from '@leyyo/cli-manifest';
import { i18nCatalogFiles, type I18nCatalog, type I18nCatalogType } from '@leyyo/i18n';

/** A language code: `en`, `tr`, `pt-BR`. */
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
/** The parts of an entity's root in the asset texts and the catalogs they become (`txt.1.8`). */
const ENTITY_PARTS: Readonly<
  Record<string, { readonly part: string; readonly type: I18nCatalogType }>
> = {
  meta: { part: 'meta', type: 'entity' },
  property: { part: 'properties', type: 'properties' },
  actions: { part: 'actions', type: 'actions' },
};
/** The suffix of the root of a package's error texts (`leyyo.entity.error`). */
const ERROR_ROOT = '.error';

/** A built package whose texts are read. */
interface CatalogSource {
  readonly dir: string;
  readonly manifest: Manifest;
}

/**
 * The text catalogs of built packages: the texts of `dist/assets/i18n/{language}.json` (the roots
 * of the leyyo `txt` rule turned into catalogs: `{fqn}.error` → `{fqn}#errors`, an entity's `meta` /
 * `property` / `actions` → `#meta` / `#properties` / `#actions`, a literal or an enum → its FQN),
 * and what the manifest defines beside them (`i18nDefinitions`).
 */
export interface SyncCatalogs {
  /** The folder of the texts below the root of a package, in its sources and in its build. */
  readonly folder: { readonly source: string; readonly built: string };
  /** The catalogs, sorted by name; a key without a text in any language has an empty value. */
  of(sources: readonly CatalogSource[]): I18nCatalog[];
  /**
   * Writes them as catalog files (`I18nCatalogFile` of `@leyyo/i18n`), one per catalog, with a text
   * per language, empty where none is known; without `languages` those of the texts, and `en`.
   * @returns The files written, relative to `out`.
   * @throws {DeveloperError} `leyyo.cli.sync.invalid-languages`.
   */
  write(sources: readonly CatalogSource[], out: string, languages?: readonly string[]): string[];
}

class SyncCatalogsImpl implements SyncCatalogs {
  readonly folder = {
    source: path.join('src', 'assets', 'i18n'),
    built: path.join('dist', 'assets', 'i18n'),
  };

  of(sources: readonly CatalogSource[]): I18nCatalog[] {
    const found = new Map<
      string,
      { type: I18nCatalogType; values: Map<string, Map<string, string>> }
    >();
    const put = (
      name: string,
      type: I18nCatalogType,
      key: string,
      language: string,
      text: string | undefined,
    ): void => {
      const catalog = found.get(name) ?? { type, values: new Map<string, Map<string, string>>() };
      found.set(name, catalog);
      const value = catalog.values.get(key) ?? new Map<string, string>();
      catalog.values.set(key, value);
      if (text !== undefined && text !== '' && !value.has(language)) {
        value.set(language, text);
      }
    };
    // The texts the packages ship come first: they win over the default message of the code.
    for (const { dir } of sources) {
      for (const language of this._languagesOf(dir)) {
        const file = path.join(dir, this.folder.built, `${language}.json`);
        this._readRoots(JSON.parse(fs.readFileSync(file, 'utf8')), (name, type, key, text) => {
          put(name, type, key, language, text);
        });
      }
    }
    for (const definition of sources.flatMap((s) => i18nDefinitions.of(s.manifest))) {
      for (const [key, text] of Object.entries(definition.texts)) {
        put(definition.catalog, definition.type, key, 'en', text);
      }
    }
    return [...found]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, { type, values }]) => ({
        name,
        type,
        values: Object.fromEntries([...values].map(([k, texts]) => [k, Object.fromEntries(texts)])),
      }));
  }

  write(sources: readonly CatalogSource[], out: string, languages?: readonly string[]): string[] {
    const asked = [
      ...new Set(languages ?? ['en', ...sources.flatMap((s) => this._languagesOf(s.dir))]),
    ];
    if (asked.length === 0 || !asked.every((l) => LANGUAGE.test(l))) {
      throw new DeveloperError(
        'leyyo.cli.sync.invalid-languages',
        `These are no language codes: ${asked.join(', ') || '(none)'}`,
        {
          languages: asked,
          hint: 'Every catalog file holds a text per language; the languages are codes such as en, tr or pt-BR.',
          fix: 'Name them with commas: leyyo sync i18n --out texts --languages en,tr.',
        },
      );
    }
    fs.mkdirSync(out, { recursive: true });
    return this.of(sources).map((catalog) => {
      const values = Object.fromEntries(
        Object.entries(catalog.values).map(([key, texts]) => [
          key,
          Object.fromEntries(asked.map((l) => [l, (texts as Record<string, string>)[l] ?? ''])),
        ]),
      );
      const file = `${catalog.name}.json`;
      const body = i18nCatalogFiles.of({ ...catalog, values });
      fs.writeFileSync(path.join(out, file), `${JSON.stringify(body, null, 2)}\n`);
      return file;
    });
  }

  private _languagesOf(dir: string): string[] {
    const folder = path.join(dir, this.folder.built);
    return fs.existsSync(folder)
      ? fs
          .readdirSync(folder)
          .filter((f) => f.endsWith('.json'))
          .map((f) => f.slice(0, -'.json'.length))
          .filter((l) => LANGUAGE.test(l))
          .sort()
      : [];
  }

  private _readRoots(
    roots: unknown,
    put: (name: string, type: I18nCatalogType, key: string, text: string) => void,
  ): void {
    for (const [root, body] of Object.entries(this._isObject(roots) ? roots : {})) {
      if (!this._isObject(body)) {
        continue;
      }
      const parts = Object.entries(body).filter(([p, v]) => p in ENTITY_PARTS && this._isObject(v));
      if (root.endsWith(ERROR_ROOT)) {
        for (const [key, text] of this._strings(body)) {
          put(`${root.slice(0, -ERROR_ROOT.length)}#errors`, 'errors', key, text);
        }
      } else if (parts.length > 0) {
        for (const [part, texts] of parts) {
          const target = ENTITY_PARTS[part];
          if (target !== undefined && this._isObject(texts)) {
            for (const [key, text] of this._strings(texts)) {
              put(`${root}#${target.part}`, target.type, key, text);
            }
          }
        }
      } else {
        for (const [key, text] of this._strings(body)) {
          put(root, 'enum', key, text);
        }
      }
    }
  }

  private _isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private _strings(body: Record<string, unknown>): [string, string][] {
    return Object.entries(body).flatMap(([k, v]) =>
      typeof v === 'string' ? [[k, v] as [string, string]] : [],
    );
  }
}

/** Reads the text catalogs of built packages. */
export const syncCatalogs: SyncCatalogs = new SyncCatalogsImpl();
