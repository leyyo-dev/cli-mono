import fs from 'node:fs';

/** Reading and writing the JSON files of a project (package.json, tsconfig.json, ...). */
export interface JsonFile {
  /** The content of `file`; `undefined` when it is missing or not JSON. */
  read(file: string): Record<string, unknown> | undefined;
  /** Writes `json` with two spaces and a final line break, as npm writes package.json. */
  write(file: string, json: unknown): void;
}

class JsonFileImpl implements JsonFile {
  read(file: string): Record<string, unknown> | undefined {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }

  write(file: string, json: unknown): void {
    fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  }
}

/** The JSON files of a project. */
export const jsonFile: JsonFile = new JsonFileImpl();
