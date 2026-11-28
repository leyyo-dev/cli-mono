import fs from 'node:fs';
import path from 'node:path';
import type { Manifest, PackageObjects } from '@leyyo/cli-manifest';

/** The ledger of a package, at its root next to its package.json; committed. */
export const REMOVED_FILE = 'leyyo.removed.json';

/** The copy of the ledger that the package ships, next to its manifest. */
export const REMOVED_DIST_FILE = path.join('dist', REMOVED_FILE);

/** A deprecated object of the ledger, as the manifest's `deprecations` names it. */
export interface RemovedLedgerDeprecated {
  readonly fqn: string;
  readonly kind: string;
  readonly since?: string;
  readonly removeIn?: string;
  readonly use?: string;
}

/** A removed object of the ledger: a deprecated one that the package no longer defines. */
export interface RemovedLedgerRemoved extends RemovedLedgerDeprecated {
  /** The version of the package at the build that no longer found it. */
  readonly removedIn?: string;
}

/** The content of `leyyo.removed.json`. */
export interface RemovedLedgerFile {
  /** The deprecated objects of the last build, sorted by FQN and kind. */
  readonly deprecated: readonly RemovedLedgerDeprecated[];
  /** The removed objects, sorted by FQN, kind and `removedIn`; never dropped by the tools. */
  readonly removed: readonly RemovedLedgerRemoved[];
}

/** What `removedLedger.update` did. */
export interface RemovedLedgerResult {
  /** The ledger, when the package has one (written now or before). */
  readonly file?: string;
  /** The objects this build moved to `removed`. */
  readonly removed: readonly RemovedLedgerRemoved[];
  /** One line per object removed before its `removeIn`: `leyyo.removed.json warning: ...`. */
  readonly warnings: readonly string[];
}

/**
 * The ledger of removed objects of a package (common-230, decided by the user 2026-11-28):
 * `leyyo.removed.json` at the root of the package, committed, since `dist/` is cleaned on every
 * build. `leyyo-build manifest` fills it from what it saw at the build before: the deprecations of
 * this build replace `deprecated`; a deprecated object of the last build that the package no
 * longer defines at all (`PackageObjects`) moves to `removed` with the current version as
 * `removedIn`; one still defined but no longer deprecated just drops out. The file has no
 * timestamps and is sorted, so a build without a change writes the same bytes. A package with no
 * deprecation and no ledger gets none. The ledger is copied to `dist/leyyo.removed.json`, so it
 * ships next to the manifest.
 */
export interface RemovedLedger {
  /** The next ledger from the last one (`undefined` when there is none) and this build. */
  next(
    previous: RemovedLedgerFile | undefined,
    manifest: Manifest,
    objects: PackageObjects,
  ): { ledger: RemovedLedgerFile; removed: readonly RemovedLedgerRemoved[] };
  /** One warning per object of `removed` that went before its `removeIn`. */
  warningsOf(removed: readonly RemovedLedgerRemoved[]): readonly string[];
  /** The text of a ledger: sorted JSON, two spaces, a newline at the end. */
  render(ledger: RemovedLedgerFile): string;
  /**
   * Updates `leyyo.removed.json` of the package in `dir` (`next`), copies it to `dist/`, and adds
   * `dist/leyyo.removed.json` to the `files` of its package.json when they list files and none
   * of them ships `dist/`. A file is written only when its text changes.
   */
  update(dir: string, manifest: Manifest, objects: PackageObjects): RemovedLedgerResult;
}

class RemovedLedgerImpl implements RemovedLedger {
  next(
    previous: RemovedLedgerFile | undefined,
    manifest: Manifest,
    objects: PackageObjects,
  ): { ledger: RemovedLedgerFile; removed: readonly RemovedLedgerRemoved[] } {
    const deprecated = (manifest.deprecations ?? [])
      .filter((d) => d.isDecorated)
      .map((d) => this._deprecated(d));
    const version = manifest.package.version;
    const removed = (previous?.deprecated ?? [])
      .filter((d) => !objects.has(d.fqn))
      .map((d): RemovedLedgerRemoved => ({
        ...this._deprecated(d),
        ...(version === undefined ? {} : { removedIn: version }),
      }));
    const kept = previous?.removed ?? [];
    const added = removed.filter(
      (r) => !kept.some((k) => k.fqn === r.fqn && k.kind === r.kind && k.removedIn === r.removedIn),
    );
    return {
      ledger: {
        deprecated: this._unique(deprecated).sort((a, b) => this._compare(a, b)),
        removed: [...kept, ...added].sort(
          (a, b) =>
            this._compare(a, b) || this._compareVersions(a.removedIn ?? '', b.removedIn ?? ''),
        ),
      },
      removed: added,
    };
  }

  warningsOf(removed: readonly RemovedLedgerRemoved[]): readonly string[] {
    return removed.flatMap((r) =>
      r.removeIn === undefined ||
      r.removedIn === undefined ||
      this._compareVersions(r.removedIn, r.removeIn) >= 0
        ? []
        : [
            `${REMOVED_FILE} warning: ${r.fqn} is removed in ${r.removedIn}, before ${r.removeIn} that its @Deprecated promised; its users get no warning period. Keep it until ${r.removeIn}, or move removeIn if the earlier removal is meant.`,
          ],
    );
  }

  render(ledger: RemovedLedgerFile): string {
    return `${JSON.stringify(ledger, null, 2)}\n`;
  }

  update(dir: string, manifest: Manifest, objects: PackageObjects): RemovedLedgerResult {
    const file = path.join(dir, REMOVED_FILE);
    const previous = this._read(file);
    const { ledger, removed } = this.next(previous, manifest, objects);
    if (previous === undefined && ledger.deprecated.length === 0 && ledger.removed.length === 0) {
      return { removed, warnings: [] };
    }
    const text = this.render(ledger);
    this._write(file, text);
    this._write(path.join(dir, REMOVED_DIST_FILE), text);
    this._addToFiles(dir);
    return { file, removed, warnings: this.warningsOf(removed) };
  }

  /** The ledger's fields of a deprecation, in a fixed order. */
  private _deprecated(d: RemovedLedgerDeprecated): RemovedLedgerDeprecated {
    return {
      fqn: d.fqn,
      kind: d.kind,
      ...(d.since === undefined ? {} : { since: d.since }),
      ...(d.removeIn === undefined ? {} : { removeIn: d.removeIn }),
      ...(d.use === undefined ? {} : { use: d.use }),
    };
  }

  /** The deprecations without a second one of the same FQN and kind. */
  private _unique(list: readonly RemovedLedgerDeprecated[]): RemovedLedgerDeprecated[] {
    const seen = new Set<string>();
    return list.filter((d) => {
      const key = `${d.fqn}\n${d.kind}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  /** By FQN, then kind; independent of the locale of the machine. */
  private _compare(a: RemovedLedgerDeprecated, b: RemovedLedgerDeprecated): number {
    return a.fqn.localeCompare(b.fqn, 'en') || a.kind.localeCompare(b.kind, 'en');
  }

  /**
   * Semver precedence of two versions, a missing part as `0` (`3.0` is `3.0.0`), a pre-release
   * before its version; versions that are not numbers compare as text.
   */
  private _compareVersions(a: string, b: string): number {
    const parse = (v: string): { numbers: number[]; pre: string } | undefined => {
      const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v);
      return match === null
        ? undefined
        : {
            numbers: [match[1], match[2], match[3]].map((n) => Number(n ?? '0')),
            pre: match[4] ?? '',
          };
    };
    const [x, y] = [parse(a), parse(b)];
    if (x === undefined || y === undefined) {
      return a.localeCompare(b, 'en');
    }
    for (let index = 0; index < 3; index++) {
      const d = (x.numbers[index] ?? 0) - (y.numbers[index] ?? 0);
      if (d !== 0) {
        return d;
      }
    }
    if (x.pre === '' || y.pre === '') {
      return (y.pre === '' ? 0 : 1) - (x.pre === '' ? 0 : 1);
    }
    return x.pre.localeCompare(y.pre, 'en', { numeric: true });
  }

  /** The ledger in `file`; `undefined` when there is none. */
  private _read(file: string): RemovedLedgerFile | undefined {
    if (!fs.existsSync(file)) {
      return undefined;
    }
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<RemovedLedgerFile>;
    return {
      deprecated: Array.isArray(json.deprecated) ? json.deprecated : [],
      removed: Array.isArray(json.removed) ? json.removed : [],
    };
  }

  /** Writes `text` to `file` when it differs, so an unchanged ledger keeps its file. */
  private _write(file: string, text: string): void {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) {
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  /**
   * Adds `dist/leyyo.removed.json` to the `files` of the package.json in `dir` when the package
   * lists its files and none of them ships `dist/` (`dist`, `dist/`, `dist/**`, ...), so npm packs
   * the copy; with `dist` listed it is packed already, and the root file is never packed twice.
   */
  private _addToFiles(dir: string): void {
    const file = path.join(dir, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const files = json['files'];
    if (!Array.isArray(files)) {
      return;
    }
    const entry = REMOVED_DIST_FILE.split(path.sep).join('/');
    const isShipped = files.some(
      (f) => typeof f === 'string' && (f === entry || /^(\.\/)?dist(\/(\*\*?)?)?$/.test(f)),
    );
    if (isShipped) {
      return;
    }
    json['files'] = [...(files as unknown[]), entry];
    fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  }
}

/** The ledger of removed objects: `removedLedger.update(dir, manifest, objects)`. */
export const removedLedger: RemovedLedger = new RemovedLedgerImpl();
