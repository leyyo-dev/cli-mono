import fs from 'node:fs';
import path from 'node:path';

/** Above this many files only the folder is watched: each file takes a file descriptor. */
const MAX_FILES = 4096;

/** What tells two states of a file apart; `gone` when it is not there. */
function stateOf(file: string): string {
  try {
    const stat = fs.statSync(file);
    return stat.isDirectory() ? 'folder' : [stat.ino, stat.mtimeMs, stat.size].join(':');
  } catch {
    return 'gone';
  }
}

/**
 * Watches the files below a folder and calls `onChange` with the path of each that changed,
 * relative to it, once per change.
 *
 * macOS reports a change in a watched folder late when nothing had changed for some seconds: 14 ms
 * after the save while saving often, 61 to 1000 ms after a rest of 15 to 25 seconds, which is how
 * a developer saves; a watched file is reported after 1 ms (measured on 2026-12-29). So there each
 * file is watched too, and the folder tells of the files that are new. Elsewhere Node.js watches
 * the folder without that delay, and it is enough.
 */
export class SourceWatch {
  private readonly _states = new Map<string, string>();
  private readonly _files = new Map<string, fs.FSWatcher>();
  private readonly _folder: fs.FSWatcher;
  private _isClosed = false;

  constructor(
    private readonly _root: string,
    private readonly _onChange: (file: string) => void,
    private readonly _isFileWatched: boolean = process.platform === 'darwin',
  ) {
    this._folder = fs.watch(_root, { recursive: true }, (_event, file) => {
      if (file !== null) {
        this._seen(file);
      }
    });
    if (this._isFileWatched) {
      const files = fs
        .readdirSync(_root, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.relative(_root, path.join(e.parentPath, e.name)));
      for (const file of files.length > MAX_FILES ? [] : files) {
        this._states.set(file, stateOf(path.join(_root, file)));
        this._watch(file);
      }
    }
  }

  /** The folder cannot be watched any more: removed, renamed or too many open files. */
  onError(callback: (e: unknown) => void): void {
    this._folder.on('error', callback);
  }

  /** Ends the watch: nothing is told after it. */
  close(): void {
    this._isClosed = true;
    this._folder.close();
    for (const watcher of this._files.values()) {
      watcher.close();
    }
    this._files.clear();
  }

  /** One change may be told by the file and, later, by its folder: the second is no change. */
  private _seen(file: string): void {
    if (this._isClosed) {
      return;
    }
    const state = stateOf(path.join(this._root, file));
    if (this._isFileWatched) {
      const before = this._states.get(file);
      if (before === state) {
        return;
      }
      this._states.set(file, state);
      // An editor that saves by renaming puts another file (inode) at the path.
      if (state === 'gone' || state === 'folder') {
        this._unwatch(file);
      } else if (before?.split(':')[0] !== state.split(':')[0]) {
        this._watch(file);
      }
    }
    this._onChange(file);
  }

  private _watch(file: string): void {
    this._unwatch(file);
    if (this._files.size >= MAX_FILES) {
      return;
    }
    try {
      const watcher = fs.watch(path.join(this._root, file), () => {
        this._seen(file);
      });
      // The folder still tells of it.
      watcher.on('error', () => {
        this._unwatch(file);
      });
      this._files.set(file, watcher);
    } catch {
      // Gone again or no descriptor left: the folder still tells of it.
    }
  }

  private _unwatch(file: string): void {
    this._files.get(file)?.close();
    this._files.delete(file);
  }
}
