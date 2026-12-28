import fs from 'node:fs';
import path from 'node:path';
import type { ManifestTable } from './manifest.ts';

/** The tables of a package, read from its migrations. */
export interface MigrationTables {
  /**
   * The tables the migrations in `dir` create and no later one drops, in the order the migrations
   * run. Read from the text of the statements: a table a step in code makes, or a name put together
   * at run time, is not among them.
   */
  of(dir: string): ManifestTable[];
}

/** Where the file steps of `@leyyo/migrate` are: `migrations/<tech>/<connection>/V001__name.sql`. */
const FOLDER = 'src/assets/migrations';
/** A part of a table name, quoted as the databases do. */
const PART = '(?:"[^"\\n]+"|`[^`\\n]+`|\\[[^\\]\\n]+\\]|[\\w$]+)';
const STATEMENT = new RegExp(
  `\\b(create|drop)\\s+(?:(?:global|local|temporary|temp|unlogged|external|foreign|row|column)\\s+)*table\\s+(?:if\\s+(?:not\\s+)?exists\\s+)?(${PART}(?:\\s*\\.\\s*${PART})*)`,
  'gi',
);
/** Comments and texts, where the words of a statement are none. */
const NOT_CODE = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g;

class MigrationTablesImpl implements MigrationTables {
  of(dir: string): ManifestTable[] {
    const tables = new Map<string, ManifestTable>();
    for (const [tech, connection, file] of this._files(path.join(dir, FOLDER))) {
      const relative = [FOLDER, tech, connection, file].join('/');
      // Blanked, never cut, so the lines stay.
      const text = fs
        .readFileSync(path.join(dir, relative), 'utf8')
        .replace(NOT_CODE, (part) => part.replace(/[^\n]/g, ' '));
      for (const match of text.matchAll(STATEMENT)) {
        const name = (match[2] ?? '').replace(/["`[\]\s]/g, '');
        const key = [tech, connection, name.toLowerCase()].join('/');
        if (match[1]?.toLowerCase() === 'drop') {
          tables.delete(key);
        } else if (!tables.has(key)) {
          const line = text.slice(0, match.index).split('\n').length;
          tables.set(key, { name, tech, connection, file: relative, line });
        }
      }
    }
    return [...tables.values()];
  }

  /** `[tech, connection, file]` of every migration, in the order of the versions. */
  private _files(folder: string): [string, string, string][] {
    const foldersOf = (at: string): string[] =>
      fs.existsSync(at)
        ? fs
            .readdirSync(at, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => e.name)
            .sort()
        : [];
    return foldersOf(folder).flatMap((tech) =>
      foldersOf(path.join(folder, tech)).flatMap((connection) =>
        fs
          .readdirSync(path.join(folder, tech, connection))
          .filter((f) => /^V\d+__.+\.\w+$/.test(f))
          .sort((a, b) => this._versionOf(a) - this._versionOf(b))
          .map((f): [string, string, string] => [tech, connection, f]),
      ),
    );
  }

  private _versionOf(file: string): number {
    return Number(/^V(\d+)/.exec(file)?.[1] ?? 0);
  }
}

/** The tables the migrations of a package create. */
export const migrationTables: MigrationTables = new MigrationTablesImpl();
