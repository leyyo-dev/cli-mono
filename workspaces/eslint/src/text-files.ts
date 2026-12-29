import path from 'node:path';
import { packageSources } from './package-sources.ts';

/** The English texts of a package, the file every other language falls back to (`txt.1.9`). */
export const TEXT_FILE = 'src/assets/i18n/en.json';

/** The keys of a text file by root: `velo.shop.StockNote` → `left#one`, `property.title`. */
type TextKeys = ReadonlyMap<string, ReadonlySet<string>>;

/** The parsed keys of a file, kept while its text stays. */
interface CachedKeys {
  readonly text: string;
  readonly keys: TextKeys | undefined;
}

/** The text files of the packages of the linted files. */
export interface TextFiles {
  /** The keys of `en.json` of the package in `dir`; `undefined` without a file that can be read. */
  keysOf(dir: string): TextKeys | undefined;
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

class TextFilesImpl implements TextFiles {
  private readonly _known = new Map<string, CachedKeys>();

  keysOf(dir: string): TextKeys | undefined {
    const file = path.join(dir, TEXT_FILE);
    const text = packageSources.textOf(file);
    if (text === undefined) {
      return undefined;
    }
    let cached = this._known.get(file);
    if (cached?.text !== text) {
      cached = { text, keys: this._parse(text) };
      this._known.set(file, cached);
    }
    return cached.keys;
  }

  private _parse(text: string): TextKeys | undefined {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (!isObject(json)) {
      return undefined;
    }
    const roots = new Map<string, Set<string>>();
    for (const [root, value] of Object.entries(json)) {
      const keys = new Set<string>();
      this._collect(value, '', keys);
      roots.set(root, keys);
    }
    return roots;
  }

  /** Nested objects give dotted keys, as `@leyyo/common-i18n` reads them. */
  private _collect(value: unknown, prefix: string, keys: Set<string>): void {
    if (!isObject(value)) {
      return;
    }
    for (const [name, item] of Object.entries(value)) {
      if (typeof item === 'string') {
        keys.add(`${prefix}${name}`);
      } else {
        this._collect(item, `${prefix}${name}.`, keys);
      }
    }
  }
}

/** The text files of the packages of the linted files. */
export const textFiles: TextFiles = new TextFilesImpl();
