import fs from 'node:fs';
import path from 'node:path';

/** A JSON file of an installed or linked package that cannot be read. */
export interface UnreadableFile {
  /** The package it belongs to, by its folder: `@acme/base`. */
  readonly package: string;
  /** The file, absolute. */
  readonly file: string;
  /** The line the text stops being JSON at, from 1; missing when the file itself cannot be read. */
  readonly line?: number;
  readonly column?: number;
  /** What is wrong: the error of the parser, of the file system, or what the content lacks. */
  readonly reason: string;
}

/** What an open `DependencyFile.collect()` has seen. */
export interface UnreadableFiles {
  /** The unreadable files met since it was opened, once each, by path; closes it. */
  close(): readonly UnreadableFile[];
}

/**
 * The JSON files of the packages a project depends on (`package.json`,
 * `dist/leyyo.manifest.json`, `types.json`), read so that one broken file never ends a command
 * (common-2069): it reads as missing, and whoever collects is told. The files of the project
 * itself are not read with it: a broken `package.json` of its own is an error.
 */
export interface DependencyFile {
  /** The JSON object in `file` of the package in `dir`; `undefined` when missing or unreadable. */
  read(dir: string, file: string): Readonly<Record<string, unknown>> | undefined;
  /** Notes a file whose JSON is not what it should hold (`reason`), as `read` notes a broken one. */
  report(dir: string, file: string, reason: string): void;
  /**
   * Collects the unreadable files from now on until `close()`. Of several open ones the last
   * opened gets them, so `doctor` reports its own as findings and the command does not repeat them.
   */
  collect(): UnreadableFiles;
  /** Where `text` stops being JSON, for the error `JSON.parse` threw on it. */
  positionOf(text: string, error: unknown): { readonly line: number; readonly column: number };
}

/** The characters `JSON.parse` quotes before the position of an unexpected token. */
const QUOTED_BEFORE = 10;

class DependencyFileImpl implements DependencyFile {
  /** The open collections, the last opened at the end. */
  private readonly _open: Map<string, UnreadableFile>[] = [];

  read(dir: string, file: string): Readonly<Record<string, unknown>> | undefined {
    const full = path.join(dir, file);
    let text: string;
    try {
      text = fs.readFileSync(full, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.report(dir, file, e instanceof Error ? e.message : String(e));
      }
      return undefined;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      // One line, also when the parser quotes several of the file; the position goes beside it.
      const what = reason.replace(/ in JSON at position \d+.*$/s, '').replaceAll(/\s+/g, ' ');
      this._note(dir, full, what, this.positionOf(text, e));
      return undefined;
    }
    if (typeof json !== 'object' || json === null || Array.isArray(json)) {
      this.report(dir, file, 'it holds no JSON object');
      return undefined;
    }
    return json as Readonly<Record<string, unknown>>;
  }

  report(dir: string, file: string, reason: string): void {
    this._note(dir, path.join(dir, file), reason);
  }

  collect(): UnreadableFiles {
    const found = new Map<string, UnreadableFile>();
    this._open.push(found);
    return {
      close: () => {
        const at = this._open.indexOf(found);
        if (at !== -1) {
          this._open.splice(at, 1);
        }
        return [...found.values()].sort((a, b) => a.file.localeCompare(b.file, 'en'));
      },
    };
  }

  positionOf(text: string, error: unknown): { readonly line: number; readonly column: number } {
    const before = text.slice(0, this._offsetOf(text, error)).split('\n');
    return { line: before.length, column: (before.at(-1) ?? '').length + 1 };
  }

  /**
   * The offset of a parse error. Node.js names it (`at position 12`) for most mistakes; for an
   * unexpected token it quotes the text around it instead, and for a cut file it says only that
   * the input ended.
   */
  private _offsetOf(text: string, error: unknown): number {
    const message = error instanceof Error ? error.message : '';
    const position = /at position (\d+)/.exec(message)?.[1];
    if (position !== undefined) {
      return Number(position);
    }
    const quoted =
      /^Unexpected token '(.+?)', (\.\.\.)?"(.*?)"(?:\.\.\.)? is not valid JSON$/su.exec(message);
    if (quoted === null) {
      return text.trimEnd().length;
    }
    const [, token = '', isCut, around = ''] = quoted;
    const at = Math.max(0, text.indexOf(around));
    return isCut === undefined ? Math.max(at, text.indexOf(token, at)) : at + QUOTED_BEFORE;
  }

  private _note(
    dir: string,
    file: string,
    reason: string,
    position?: { readonly line: number; readonly column: number },
  ): void {
    // Links resolved, so a package met through several paths is told once.
    const real = this._realOf(file);
    this._open.at(-1)?.set(real, { package: this._nameOf(dir), file: real, ...position, reason });
  }

  private _realOf(file: string): string {
    try {
      return fs.realpathSync(file);
    } catch {
      return file;
    }
  }

  /** The name of the package in `dir`: below `node_modules` its folder, else its package.json's. */
  private _nameOf(dir: string): string {
    const parts = dir.split(path.sep);
    const at = parts.lastIndexOf('node_modules');
    if (at !== -1) {
      const [first = '', second = ''] = parts.slice(at + 1);
      return first.startsWith('@') ? `${first}/${second}` : first;
    }
    try {
      const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
        name?: unknown;
      };
      return typeof json.name === 'string' ? json.name : path.basename(dir);
    } catch {
      return path.basename(dir);
    }
  }
}

/** Reads the JSON files of the packages a project depends on. */
export const dependencyFile: DependencyFile = new DependencyFileImpl();
