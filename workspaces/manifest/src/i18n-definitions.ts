import type { Manifest } from './manifest.ts';

/** A catalog the definitions of a package ask texts for. */
export interface I18nDefinition {
  /** The name of the catalog: `acme.orders#errors`, `acme.orders.OrderStatus`. */
  readonly catalog: string;
  /** Its type, one of the catalog types of `@leyyo/i18n`. */
  readonly type: 'errors' | 'enum' | 'properties';
  /** Its keys, with the English text the code has: only an error has one, its default message. */
  readonly texts: Readonly<Record<string, string | undefined>>;
}

/** The texts the code of a package asks for: `leyyo list i18n`, `leyyo sync i18n`. */
export interface I18nDefinitions {
  /**
   * The catalogs of a manifest: the exported error classes of a namespace, each literal and enum,
   * the fields of each entity.
   */
  of(manifest: Manifest): I18nDefinition[];
}

class I18nDefinitionsImpl implements I18nDefinitions {
  of(manifest: Manifest): I18nDefinition[] {
    const found = new Map<
      string,
      { type: I18nDefinition['type']; texts: Map<string, string | undefined> }
    >();
    const put = (
      catalog: string,
      type: I18nDefinition['type'],
      key: string,
      text?: string,
    ): void => {
      const known = found.get(catalog) ?? { type, texts: new Map<string, string | undefined>() };
      found.set(catalog, known);
      known.texts.set(key, known.texts.get(key) ?? text);
    };
    for (const e of manifest.entries) {
      if (e.fqn === undefined || !e.isExported) {
        continue;
      }
      if (e.kind === 'error') {
        put(`${e.fqn.slice(0, e.fqn.lastIndexOf('.'))}#errors`, 'errors', e.name, e.message);
      } else if (e.kind === 'literal' || e.kind === 'enum') {
        for (const value of e.values ?? []) {
          put(e.fqn, 'enum', value);
        }
      } else if (e.kind === 'entity') {
        for (const field of e.fields ?? []) {
          put(`${e.fqn}#properties`, 'properties', field.name);
        }
      }
    }
    return [...found].map(([catalog, { type, texts }]) => ({
      catalog,
      type,
      texts: Object.fromEntries(texts),
    }));
  }
}

/** Reads the texts the code of a package asks for. */
export const i18nDefinitions: I18nDefinitions = new I18nDefinitionsImpl();
