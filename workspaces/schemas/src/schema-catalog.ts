import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A schema of the package and the files it describes. */
export interface SchemaEntry {
  /** Its name in the editor's mappings: `leyyo texts`. */
  readonly name: string;
  /** The file name in the folder of the schemas: `texts.schema.json`. */
  readonly file: string;
  /** The format of the files it describes. */
  readonly format: 'json' | 'yaml';
  /** Globs of the files it describes, relative to the root of a project. */
  readonly fileMatch: readonly string[];
}

/**
 * The JSON schemas (draft 2020-12) of the leyyo files: the texts (`src/assets/i18n/*.json`), the
 * settings (`src/assets/settings/*.json`) and `cluster.yaml`. They ship as files in
 * `dist/assets/schemas/`, listed in `catalog.json` there, so a tool that maps them for an editor
 * (`leyyo editor`) reads the catalog of the installed package without loading its code.
 * @see JSON Schema 2020-12
 */
export interface SchemaCatalog {
  /** The folder of the schema files. */
  readonly dir: string;
  /** The schemas, as `catalog.json` lists them. */
  entries(): SchemaEntry[];
  /** The schema of an entry, parsed. */
  read(entry: SchemaEntry): Record<string, unknown>;
}

class SchemaCatalogImpl implements SchemaCatalog {
  readonly dir = fileURLToPath(new URL('./assets/schemas/', import.meta.url));

  entries(): SchemaEntry[] {
    const catalog = JSON.parse(fs.readFileSync(`${this.dir}catalog.json`, 'utf8')) as {
      readonly schemas: readonly SchemaEntry[];
    };
    return [...catalog.schemas];
  }

  read(entry: SchemaEntry): Record<string, unknown> {
    return JSON.parse(fs.readFileSync(`${this.dir}${entry.file}`, 'utf8')) as Record<
      string,
      unknown
    >;
  }
}

/** The JSON schemas of the leyyo files. */
export const schemaCatalog: SchemaCatalog = new SchemaCatalogImpl();
