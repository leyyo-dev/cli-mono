import fs from 'node:fs';
import path from 'node:path';

/** The entry point of an application, relative to its folder (the `main.ts` of `leyyo new`). */
export const ENTRY_FILE = 'src/main.ts';

/**
 * The host packages that only an import loads (graphql-235): no setup class imports their host
 * (graphql-228), so an application writes `import '<name>';` into its entry.
 */
export const HOST_PACKAGES: readonly string[] = ['@leyyo/graphql-http', '@leyyo/graphql-ws'];

/** The imports of the entry point of an application: read and written as text. */
export interface EntryImports {
  /**
   * Whether `text` loads `name`: an import of it that is not `import type` (`import '<name>';`,
   * `import { X } from '<name>';`, `export ... from '<name>';`).
   */
  loads(text: string, name: string): boolean;
  /**
   * Writes `import '<name>';` into the entry of the application in `dir`, after its last import;
   * only answers with `isDryRun`.
   * @returns Whether it wrote it, or would: `false` when the entry is missing or loads `name` already.
   */
  add(dir: string, name: string, options?: { readonly isDryRun?: boolean }): boolean;
  /**
   * `text` with `import '<name>';` after its last import; `undefined` when it loads `name` already.
   */
  withImport(text: string, name: string): string | undefined;
}

class EntryImportsImpl implements EntryImports {
  loads(text: string, name: string): boolean {
    const quoted = `['"]${name.replace(/[/.@-]/g, '\\$&')}['"]`;
    return (
      new RegExp(`^\\s*import\\s+${quoted}`, 'm').test(text) ||
      new RegExp(`^\\s*(import|export)\\s+(?!type\\b)[^;]*?\\bfrom\\s+${quoted}`, 'm').test(text)
    );
  }

  add(dir: string, name: string, options: { readonly isDryRun?: boolean } = {}): boolean {
    const file = path.join(dir, ENTRY_FILE);
    if (!fs.existsSync(file)) {
      return false;
    }
    const changed = this.withImport(fs.readFileSync(file, 'utf8'), name);
    if (changed === undefined) {
      return false;
    }
    if (options.isDryRun !== true) {
      fs.writeFileSync(file, changed);
    }
    return true;
  }

  withImport(text: string, name: string): string | undefined {
    if (this.loads(text, name)) {
      return undefined;
    }
    const line = `import '${name}';\n`;
    const imports = [...text.matchAll(/^import\b[^;]*;[^\n]*\n?/gm)];
    const last = imports.at(-1);
    const at = last === undefined ? this._afterComments(text) : last.index + last[0].length;
    const before = text.slice(0, at);
    const glue = before === '' || before.endsWith('\n') ? '' : '\n';
    return `${before}${glue}${line}${text.slice(at)}`;
  }

  /** The offset after the leading comment lines of a file without imports. */
  private _afterComments(text: string): number {
    const match = /^(?:\/\/[^\n]*\n)*/.exec(text);
    return match?.[0].length ?? 0;
  }
}

/** The imports of an application's entry point. */
export const entryImports: EntryImports = new EntryImportsImpl();
