import fs from 'node:fs';

/** Reading and writing the JSON files of a project (tsconfig.json, .vscode/settings.json, ...). */
export interface JsonFile {
  /**
   * The JSON object in `file`; `undefined` when it is missing or holds none. A package.json is
   * read with `packageJson`, which never takes a broken one for a missing one.
   */
  read(file: string): Record<string, unknown> | undefined;
  /**
   * Writes `json` with a final line break and the indentation `file` has now (two spaces in a new
   * one, as npm writes package.json), so a file indented otherwise is never reformatted.
   */
  write(file: string, json: unknown): void;
}

class JsonFileImpl implements JsonFile {
  read(file: string): Record<string, unknown> | undefined {
    try {
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return typeof json === 'object' && json !== null && !Array.isArray(json)
        ? (json as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }

  write(file: string, json: unknown): void {
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const indent = /^[ \t]+(?=\S)/m.exec(old)?.[0] ?? '  ';
    fs.writeFileSync(file, `${JSON.stringify(json, null, indent)}\n`);
  }
}

/** The JSON files of a project. */
export const jsonFile: JsonFile = new JsonFileImpl();
