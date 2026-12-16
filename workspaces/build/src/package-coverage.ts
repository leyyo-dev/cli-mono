import fs from 'node:fs';
import path from 'node:path';

/**
 * The file a package keeps its coverage in, below its folder: in its own `coverage/` folder, which
 * git ignores, so neither `clean` nor a build removes it and it never ships in the package.
 */
export const COVERAGE_FILE = 'coverage/leyyo.coverage.json';

/** The summary Vitest writes with the `json-summary` reporter, below the folder it ran in. */
const SUMMARY_FILE = path.join('coverage', 'coverage-summary.json');

/** The kinds of a coverage summary, in the order of Vitest's. */
const KINDS = ['lines', 'statements', 'functions', 'branches'] as const;

/** One kind of coverage, as Vitest's `coverage-summary.json` writes it. */
export interface CoverageCount {
  readonly total: number;
  readonly covered: number;
  readonly skipped: number;
  /** The covered percent, floored to two decimals; `100` when there is nothing to cover. */
  readonly pct: number;
}

/** The content of `coverage/leyyo.coverage.json`: no date in it, so the file stays stable. */
export interface PackageCoverageFile {
  /** The `version` of the package's package.json. */
  readonly version: string;
  /** The coverage of the package's files. */
  readonly total: Readonly<Record<(typeof KINDS)[number], CoverageCount>>;
}

/** What `packageCoverage.write` did. */
export type PackageCoverageResult =
  | { readonly isWritten: true; readonly file: string; readonly summary: string }
  | { readonly isWritten: false; readonly reason: string };

/**
 * The coverage of a package's last test run on this machine (`coverage/leyyo.coverage.json`,
 * site-32), which the site reads for its package status: the `total` block of Vitest's `coverage-summary.json`, counted over the files
 * of the package only, so a monorepo whose coverage runs at its root gives each workspace its
 * own numbers.
 */
export interface PackageCoverage {
  /**
   * Writes `coverage/leyyo.coverage.json` of the package in `dir` from `summary` (a
   * `coverage-summary.json`), else from `coverage/coverage-summary.json` of `dir` or of the
   * nearest folder above it that has one. Not written when there is no summary, when it is not
   * one, or when it has no file of the package.
   */
  write(dir: string, summary?: string): PackageCoverageResult;
}

class PackageCoverageImpl implements PackageCoverage {
  write(dir: string, summary?: string): PackageCoverageResult {
    const root = path.resolve(dir);
    const version = this._versionOf(root);
    if (version === undefined) {
      return { isWritten: false, reason: `no package.json with a version in ${root}` };
    }
    const from = summary === undefined ? this._findSummary(root) : path.resolve(summary);
    if (from === undefined || !fs.existsSync(from)) {
      return {
        isWritten: false,
        reason: `no ${SUMMARY_FILE} (run vitest run --coverage with the json-summary reporter)`,
      };
    }
    let content: unknown;
    try {
      content = JSON.parse(fs.readFileSync(from, 'utf8'));
    } catch {
      return { isWritten: false, reason: `${from} is not JSON` };
    }
    if (typeof content !== 'object' || content === null || Array.isArray(content)) {
      return { isWritten: false, reason: `${from} is not a coverage summary` };
    }
    const total = this._totalOf(fs.realpathSync(root), content as Record<string, unknown>);
    if (total === undefined) {
      return { isWritten: false, reason: `${from} has no file of ${root}` };
    }
    const file = path.join(root, COVERAGE_FILE);
    const out: PackageCoverageFile = { version, total };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
    return { isWritten: true, file, summary: from };
  }

  /** The `version` of the package.json in `dir`. */
  private _versionOf(dir: string): string | undefined {
    const file = path.join(dir, 'package.json');
    if (!fs.existsSync(file)) {
      return undefined;
    }
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown };
    return typeof json.version === 'string' ? json.version : undefined;
  }

  /** `coverage/coverage-summary.json` of `dir` or of the nearest folder above it. */
  private _findSummary(dir: string): string | undefined {
    for (let current = dir; ; current = path.dirname(current)) {
      const file = path.join(current, SUMMARY_FILE);
      if (fs.existsSync(file)) {
        return file;
      }
      if (path.dirname(current) === current) {
        return undefined;
      }
    }
  }

  /**
   * The sums of the summary's files below `dir` (its keys other than `total` are absolute file
   * paths); `undefined` when it has none.
   */
  private _totalOf(
    dir: string,
    content: Readonly<Record<string, unknown>>,
  ): PackageCoverageFile['total'] | undefined {
    const sums = new Map<string, { total: number; covered: number; skipped: number }>(
      KINDS.map((kind) => [kind, { total: 0, covered: 0, skipped: 0 }]),
    );
    let files = 0;
    for (const [key, entry] of Object.entries(content)) {
      if (key === 'total' || !key.startsWith(`${dir}${path.sep}`)) {
        continue;
      }
      if (typeof entry !== 'object' || entry === null) {
        continue;
      }
      files++;
      for (const kind of KINDS) {
        const count = (entry as Record<string, Partial<CoverageCount> | undefined>)[kind];
        const sum = sums.get(kind);
        if (sum !== undefined && count !== undefined) {
          sum.total += count.total ?? 0;
          sum.covered += count.covered ?? 0;
          sum.skipped += count.skipped ?? 0;
        }
      }
    }
    if (files === 0) {
      return undefined;
    }
    const count = (kind: (typeof KINDS)[number]): CoverageCount => {
      const sum = sums.get(kind) ?? { total: 0, covered: 0, skipped: 0 };
      return { ...sum, pct: this._percent(sum.covered, sum.total) };
    };
    return {
      lines: count('lines'),
      statements: count('statements'),
      functions: count('functions'),
      branches: count('branches'),
    };
  }

  /** Istanbul's percent: floored to two decimals, `100` when there is nothing to cover. */
  private _percent(covered: number, total: number): number {
    return total > 0 ? Math.floor((1000 * 100 * covered) / total / 10) / 100 : 100;
  }
}

/** Writes the coverage of a package. */
export const packageCoverage: PackageCoverage = new PackageCoverageImpl();
