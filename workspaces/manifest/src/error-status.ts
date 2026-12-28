import { manifestRef } from './manifest-ref.ts';
import type { Manifest, ManifestEntry } from './manifest.ts';

/** The status of an error without one of its own or of a base: `BaseError` answers it. */
const DEFAULT_STATUS = 500;
/** The base of the errors that hold others, whose status is theirs. */
const MULTIPLE_ERROR = 'MultipleError';
/** How many bases are followed at most, against a cycle of a broken manifest. */
const MAX_PARENTS = 10;

/** Finds the HTTP status of the error classes of a manifest. */
export interface ErrorStatus {
  /**
   * The status of an error: its own, or the nearest of its bases (in `home` and in the manifests
   * of its dependencies, `others`); `of-its-errors` for one that holds others (`MultipleError`),
   * `undefined` when a base is not in reach.
   */
  of(
    entry: ManifestEntry,
    home: Manifest,
    others: readonly Manifest[],
  ): number | 'of-its-errors' | undefined;
}

class ErrorStatusImpl implements ErrorStatus {
  of(
    entry: ManifestEntry,
    home: Manifest,
    others: readonly Manifest[],
  ): number | 'of-its-errors' | undefined {
    return this._of(entry, home, others, 0);
  }

  private _of(
    e: ManifestEntry,
    home: Manifest,
    others: readonly Manifest[],
    depth: number,
  ): number | 'of-its-errors' | undefined {
    if (e.status !== undefined) {
      return e.status;
    }
    const parent = manifestRef.resolve(e.parent, home, others);
    if (parent?.name === 'BaseError') {
      return DEFAULT_STATUS;
    }
    if (parent?.name === MULTIPLE_ERROR) {
      return 'of-its-errors';
    }
    if (parent?.entry !== undefined && parent.manifest !== undefined) {
      return depth > MAX_PARENTS
        ? undefined
        : this._of(parent.entry, parent.manifest, others, depth + 1);
    }
    // Manifests before the references of 2026-12-23 name a class of another package by its name.
    const named = others.flatMap((m) =>
      m.entries.filter((o) => o.kind === 'error' && o.isExported && o.name === e.parent),
    );
    return named.length === 1 ? named[0]?.status : undefined;
  }
}

/** The status of the error classes of a manifest. */
export const errorStatus: ErrorStatus = new ErrorStatusImpl();
