import fs from 'node:fs';
import path from 'node:path';
import type { Manifest, PackageObjects } from './manifest.ts';

/** The ledger of a package, at its root next to its package.json; committed. */
export const SINCE_FILE = 'leyyo.since.json';

/**
 * The `since` of every object a package defined before the ledger existed, in every package, also
 * one below 2.x (the user, 2026-11-24): the history before the move into the monorepos has no tags.
 */
export const BASELINE_SINCE = '2.0.0';

/** The content of `leyyo.since.json`: the `since` of each object, by FQN, sorted by FQN. */
export type SinceLedgerFile = Readonly<Record<string, string>>;

/**
 * The ledger of the versions that first defined the objects of a package (common-1296, decided by
 * the user 2026-11-24 and 2026-12-04): `leyyo.since.json` at the root of the package, committed,
 * since `dist/` is cleaned on every build. `leyyo commit` fills it for every package it raises and
 * stages it (the user, 2026-12-04), and `leyyo-build manifest` at every build, which then finds it
 * up to date; instead of a hand-written `@since` that can be forgotten or mistyped:
 * - an object of `PackageObjects.fqns` already in the ledger keeps its `since`;
 * - a new one takes the `major.minor.0` of the version being built (`2.1.7` gives `2.1.0`), never
 *   below `BASELINE_SINCE`; the minor is raised when the work of a minor starts (`leyyo commit` at
 *   the `minor` level), so what it adds is marked with the version that brings it to npm;
 * - without a ledger every object is new, and takes `BASELINE_SINCE` while the version is below
 *   2.1.0 (the objects of today);
 * - an object the package no longer defines drops out (`leyyo.removed.json` keeps a removed
 *   deprecation), and takes a new `since` when it comes back.
 * The manifest carries the result as `since`. The file has no timestamps and is sorted, so a
 * build without a change writes the same bytes; a package without such objects gets none.
 */
export interface SinceLedger {
  /** The `major.minor.0` a new object of a package at `version` takes, at least `BASELINE_SINCE`. */
  versionOf(version: string | undefined): string;
  /** The next ledger from the last one (`undefined` when there is none) and this build. */
  next(
    previous: SinceLedgerFile | undefined,
    version: string | undefined,
    objects: PackageObjects,
  ): SinceLedgerFile;
  /** The text of a ledger: sorted JSON, two spaces, a newline at the end. */
  render(ledger: SinceLedgerFile): string;
  /**
   * Updates `leyyo.since.json` of the package in `dir` (`next`) and answers the ledger, for the
   * manifest's `since`. The file is written only when its text changes.
   */
  update(dir: string, manifest: Manifest, objects: PackageObjects): SinceLedgerFile;
}

class SinceLedgerImpl implements SinceLedger {
  versionOf(version: string | undefined): string {
    const match = /^(\d+)\.(\d+)\./.exec(version ?? '');
    if (match === null) {
      return BASELINE_SINCE;
    }
    const since = `${match[1] ?? '0'}.${match[2] ?? '0'}.0`;
    return this._compare(since, BASELINE_SINCE) < 0 ? BASELINE_SINCE : since;
  }

  next(
    previous: SinceLedgerFile | undefined,
    version: string | undefined,
    objects: PackageObjects,
  ): SinceLedgerFile {
    const added = this.versionOf(version);
    const fresh =
      previous === undefined && this._compare(added, '2.1.0') < 0 ? BASELINE_SINCE : added;
    const ledger: Record<string, string> = {};
    for (const fqn of objects.fqns) {
      ledger[fqn] = previous?.[fqn] ?? fresh;
    }
    return ledger;
  }

  render(ledger: SinceLedgerFile): string {
    const sorted = Object.fromEntries(
      Object.entries(ledger).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    return `${JSON.stringify(sorted, null, 2)}\n`;
  }

  update(dir: string, manifest: Manifest, objects: PackageObjects): SinceLedgerFile {
    const file = path.join(dir, SINCE_FILE);
    const previous = this._read(file);
    const ledger = this.next(previous, manifest.package.version, objects);
    if (previous === undefined && Object.keys(ledger).length === 0) {
      return ledger;
    }
    const text = this.render(ledger);
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) {
      fs.writeFileSync(file, text);
    }
    return ledger;
  }

  /** The ledger in `file`, or `undefined` when there is none or it is not an object of strings. */
  private _read(file: string): SinceLedgerFile | undefined {
    if (!fs.existsSync(file)) {
      return undefined;
    }
    let value: unknown;
    try {
      value = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    } catch {
      return undefined;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return undefined;
    }
    return Object.fromEntries(
      Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  }

  /** Compares two `major.minor.patch` versions by their numbers. */
  private _compare(a: string, b: string): number {
    const left = a.split('.').map(Number);
    const right = b.split('.').map(Number);
    for (let index = 0; index < 3; index++) {
      const diff = (left[index] ?? 0) - (right[index] ?? 0);
      if (diff !== 0) {
        return diff;
      }
    }
    return 0;
  }
}

/** The ledger of the versions that first defined the objects of a package. */
export const sinceLedger: SinceLedger = new SinceLedgerImpl();
