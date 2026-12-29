import fs from 'node:fs';
import path from 'node:path';
import { projectLayout, sourceNames } from '@leyyo/cli-manifest/names';

/** The FQN prefix of a namespace file, read once per change of the file. */
interface CachedPrefix {
  readonly mtimeMs: number;
  readonly prefix: string | undefined;
}

/**
 * Where a linted file stands in its package: its path below the package (`src/orders/order.ts`)
 * and the FQN prefix of the package's namespace file (`src/leyyo/namespace.ts`, `projectLayout`). A package is the folder
 * above the last `src/` of the path, as the manifest reader reads `src` of a package.
 */
export interface SourceFiles {
  /** The path relative to the package, starting with `src/`; `undefined` outside a `src` folder. */
  relativeOf(filename: string): string | undefined;
  /**
   * The folder of the package of a file, absolute; `undefined` outside a `src` folder.
   */
  packageOf(filename: string): string | undefined;
  /** The namespace file of the package of a file; `undefined` outside a `src` folder. */
  fqnFileOf(filename: string): string | undefined;
  /** Whether a file is the place of the namespace of its package: `src/leyyo/namespace.ts`. */
  isNamespaceFile(filename: string): boolean;
  /**
   * The prefix of `defineNamespace('<prefix>')` in the package's namespace file, or the one
   * derived from the package name for `defineNamespace()`; `undefined` without one.
   */
  fqnPrefixOf(filename: string): string | undefined;
  /** Whether the file is a test (`*.test.ts`, `*.spec.ts`). */
  isTest(filename: string): boolean;
  /** Whether the file is code the package ships: below `src`, no test and no `src/testing/`. */
  isShipped(filename: string): boolean;
}

class SourceFilesImpl implements SourceFiles {
  private readonly _prefixes = new Map<string, CachedPrefix>();

  relativeOf(filename: string): string | undefined {
    const file = filename.split(path.sep).join('/');
    if (file.startsWith('src/')) {
      return file;
    }
    const at = file.lastIndexOf('/src/');
    return at === -1 ? undefined : file.slice(at + 1);
  }

  packageOf(filename: string): string | undefined {
    const dir = this._dirOf(filename);
    return dir === undefined ? undefined : path.resolve(dir);
  }

  fqnFileOf(filename: string): string | undefined {
    const dir = this._dirOf(filename);
    return dir === undefined ? undefined : `${dir}${projectLayout.paths.namespace}`;
  }

  isNamespaceFile(filename: string): boolean {
    return this.relativeOf(filename) === projectLayout.paths.namespace;
  }

  fqnPrefixOf(filename: string): string | undefined {
    const file = this.fqnFileOf(filename);
    if (file === undefined) {
      return undefined;
    }
    let mtimeMs: number;
    try {
      mtimeMs = fs.statSync(file).mtimeMs;
    } catch {
      return undefined;
    }
    const cached = this._prefixes.get(file);
    if (cached?.mtimeMs === mtimeMs) {
      return cached.prefix;
    }
    const text = fs.readFileSync(file, 'utf8');
    // `defineNamespace()` derives the prefix from the package name (common-220).
    const prefix = sourceNames.fqnPrefixOf(
      text,
      sourceNames.isNamespaceDerived(text)
        ? this._packageNameOf(this._dirOf(filename) ?? '')
        : undefined,
    );
    this._prefixes.set(file, { mtimeMs, prefix });
    return prefix;
  }

  isTest(filename: string): boolean {
    return /\.(test|spec)\.[cm]?[jt]sx?$/.test(filename);
  }

  isShipped(filename: string): boolean {
    const relative = this.relativeOf(filename);
    return relative !== undefined && !relative.startsWith('src/testing/') && !this.isTest(filename);
  }

  /** The package of a file, with a `/` at its end (`''`: the folder ESLint runs in). */
  private _dirOf(filename: string): string | undefined {
    const relative = this.relativeOf(filename);
    if (relative === undefined) {
      return undefined;
    }
    const file = filename.split(path.sep).join('/');
    return file.slice(0, file.length - relative.length);
  }

  /** The name in the package.json of the package in `dir`. */
  private _packageNameOf(dir: string): string | undefined {
    try {
      const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
        name?: unknown;
      };
      return typeof json.name === 'string' ? json.name : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Where a linted file stands in its package. */
export const sourceFiles: SourceFiles = new SourceFilesImpl();
