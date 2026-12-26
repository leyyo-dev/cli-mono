import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';

/** A file a generator writes: a new one, or one it adds lines to. */
export interface GeneratedFile {
  /** The absolute path. */
  readonly file: string;
  readonly content: string;
  /** Whether the file is new; `false` for a file it adds to (`index.ts`, `en.json`). */
  readonly isNew: boolean;
}

/**
 * The files of one `leyyo generate` run before they are written: generators read through it, so
 * they see what an earlier step of the same run made. Nothing on disk is overwritten: a new file
 * that exists already fails the run before anything is written.
 */
export class Draft {
  private readonly _files = new Map<string, GeneratedFile>();

  /** The current content of a file: the drafted one, or the one on disk; `undefined` without. */
  read(file: string): string | undefined {
    const drafted = this._files.get(file);
    if (drafted !== undefined) {
      return drafted.content;
    }
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  }

  /** Whether a file exists, drafted or on disk. */
  exists(file: string): boolean {
    return this._files.has(file) || fs.existsSync(file);
  }

  /**
   * Adds a new file. `whenExists` gives the hint and the fix of a kind whose file has one place
   * only (`src/leyyo/namespace.ts`), where another name is no way out.
   * @throws {DeveloperError} `leyyo.cli.generate.exists` when it exists already.
   */
  create(
    file: string,
    content: string,
    whenExists?: () => { readonly hint: string; readonly fix: string },
  ): void {
    if (this.exists(file)) {
      throw new DeveloperError('leyyo.cli.generate.exists', `${file} exists already`, {
        file,
        ...(whenExists?.() ?? {
          hint: 'leyyo generate only creates new files; it never overwrites one that exists.',
          fix: 'Pick another name, or delete or rename the existing file first.',
        }),
      });
    }
    this._files.set(file, { file, content, isNew: true });
  }

  /** Changes a file, existing or new; `change` gets its content (`undefined` when there is none). */
  edit(file: string, change: (current: string | undefined) => string): void {
    const drafted = this._files.get(file);
    const content = change(this.read(file));
    this._files.set(file, { file, content, isNew: drafted?.isNew ?? !fs.existsSync(file) });
  }

  /** The drafted files, in the order they were first added. */
  get files(): readonly GeneratedFile[] {
    return [...this._files.values()];
  }

  /** Writes the drafted files, creating their folders. */
  write(): void {
    for (const { file, content } of this._files.values()) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
  }
}
