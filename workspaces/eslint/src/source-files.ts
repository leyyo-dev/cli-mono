import fs from 'node:fs';
import path from 'node:path';
import { sourceNames } from '@leyyo/cli-manifest/names';

/** The FQN prefix of a `src/namespace.ts`, read once per change of the file. */
interface CachedPrefix {
  readonly mtimeMs: number;
  readonly prefix: string | undefined;
}

/**
 * Where a linted file stands in its package: its path below the package (`src/orders/order.ts`)
 * and the FQN prefix of the package's `src/namespace.ts`. A package is the folder above the last `src/`
 * of the path, as the manifest reader reads `src` of a package.
 */
export interface SourceFiles {
  /** The path relative to the package, starting with `src/`; `undefined` outside a `src` folder. */
  relativeOf(filename: string): string | undefined;
  /** The `src/namespace.ts` of the package of a file; `undefined` outside a `src` folder. */
  fqnFileOf(filename: string): string | undefined;
  /**
   * The prefix of `defineNamespace('<prefix>')` in the package's `src/namespace.ts`, or the one
   * derived from the package name for `defineNamespace()`; `undefined` without one.
   */
  fqnPrefixOf(filename: string): string | undefined;
  /** Whether the file is a test (`*.test.ts`, `*.spec.ts`). */
  isTest(filename: string): boolean;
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

  fqnFileOf(filename: string): string | undefined {
    const relative = this.relativeOf(filename);
    if (relative === undefined) {
      return undefined;
    }
    const file = filename.split(path.sep).join('/');
    return `${file.slice(0, file.length - relative.length)}src/namespace.ts`;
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
      sourceNames.isNamespaceDerived(text) ? this._packageNameOf(file) : undefined,
    );
    this._prefixes.set(file, { mtimeMs, prefix });
    return prefix;
  }

  isTest(filename: string): boolean {
    return /\.(test|spec)\.[cm]?[jt]sx?$/.test(filename);
  }

  /** The name in the package.json next to the `src` folder of `namespaceFile`. */
  private _packageNameOf(namespaceFile: string): string | undefined {
    try {
      const json = JSON.parse(
        fs.readFileSync(
          path.join(path.dirname(path.dirname(namespaceFile)), 'package.json'),
          'utf8',
        ),
      ) as { name?: unknown };
      return typeof json.name === 'string' ? json.name : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Where a linted file stands in its package. */
export const sourceFiles: SourceFiles = new SourceFilesImpl();
