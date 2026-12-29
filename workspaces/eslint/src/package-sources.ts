import fs from 'node:fs';
import path from 'node:path';

/** The text of a file, read once per change of the file. */
interface CachedText {
  readonly mtimeMs: number;
  readonly text: string;
}

/** The sources of the package of a linted file, for the rules that ask what the package defines. */
export interface PackageSources {
  /** The text of a file; `undefined` when it cannot be read. */
  textOf(file: string): string | undefined;
  /**
   * Whether the sources below `src` of the package in `dir` may give something the name `name`
   * (the last part of an FQN): a declaration of that name (`class Extra`, `interface Extra`,
   * `ExtraItems`), or a string that is the name or ends with it (`FQN.of('Extra')`,
   * `@Fqn('velo.shop.Extra')`). The strings of `@Field`, `@Input` and `@Output` only use a name.
   * Read from the text alone: a doubt (a comment that says `class Extra`) is a yes.
   */
  mayDefine(dir: string, name: string): boolean;
  /** Whether a source below `src` of the package in `dir` matches `pattern`. */
  has(dir: string, pattern: RegExp): boolean;
}

/** The folders of `src` that hold no code a person writes. */
const SKIPPED = /^(?:assets|gen|leyyo\/gen)(?:\/|$)/;

class PackageSourcesImpl implements PackageSources {
  private readonly _texts = new Map<string, CachedText>();

  textOf(file: string): string | undefined {
    try {
      const { mtimeMs } = fs.statSync(file);
      let cached = this._texts.get(file);
      if (cached?.mtimeMs !== mtimeMs) {
        cached = { mtimeMs, text: fs.readFileSync(file, 'utf8') };
        this._texts.set(file, cached);
      }
      return cached.text;
    } catch {
      return undefined;
    }
  }

  mayDefine(dir: string, name: string): boolean {
    const escaped = name.replaceAll('$', '\\$');
    return this.has(
      dir,
      new RegExp(
        `\\b(?:class|interface|type|enum|const|function)\\s+${escaped}(?:Items)?(?![\\w$])` +
          `|(?<!@(?:Field|Input|Output)\\(\\s*)(['"\`])(?:[\\w$-]+\\.)*${escaped}\\1`,
      ),
    );
  }

  has(dir: string, pattern: RegExp): boolean {
    const src = path.join(dir, 'src');
    let names: string[];
    try {
      names = fs.readdirSync(src, { recursive: true, encoding: 'utf8' });
    } catch {
      return false;
    }
    return names.some((name) => {
      const relative = name.split(path.sep).join('/');
      if (!/\.[cm]?tsx?$/.test(relative) || SKIPPED.test(relative)) {
        return false;
      }
      const text = this.textOf(path.join(src, name));
      return text !== undefined && pattern.test(text);
    });
  }
}

/** The sources of the package of a linted file. */
export const packageSources: PackageSources = new PackageSourcesImpl();
