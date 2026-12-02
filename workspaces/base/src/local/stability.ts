import fs from 'node:fs';
import path from 'node:path';

/** The stability of a published leyyo package (leyyo rule `key.1.7`). */
export type Stability = 'stable' | 'experimental';

/** The two stability keywords. */
const KEYWORDS: readonly Stability[] = ['stable', 'experimental'];

/**
 * The drivers that are stable at 1.0 (`docs/release.md` of leyyo/common-mono, "Stable drivers,
 * 1.0"); the list grows only by the user's word.
 */
const STABLE_DRIVERS: readonly string[] = [
  '@leyyo/server-node',
  '@leyyo/server-express',
  '@leyyo/server-fastify',
  '@leyyo/sql-postgres',
  '@leyyo/broker-kafka',
  '@leyyo/cache-redis',
];

/** The keyword types of a published package (leyyo rule `key`). */
const COMPONENTS = ['x-be-component', 'x-nj-component', 'x-ng-component', 'x-js-component'];

/**
 * The README line of each stability: one line under the keyword lines. The experimental line
 * names no version (cli-547): most experimental packages are past 1.0, so the line of before
 * (`Stability: experimental — 0.x, no stability promise yet.`) is still read as experimental,
 * and only a README with a wrong stability is rewritten.
 */
const LINES: Readonly<Record<Stability, string>> = {
  stable: 'Stability: stable — follows semantic versioning from 1.0.',
  experimental: 'Stability: experimental, no stability promise yet.',
};

/** A README line that states a stability, whatever its value and its wording. */
const LINE = /^Stability: ([a-z]+)/;

/** A keyword line of a README (leyyo rule `rdm.2.2`). */
const KEYWORD_LINE = /^(🟩|🟦|🟥) /u;

/** What `packageStability` reads from a package.json. */
interface PackageJson {
  readonly name?: unknown;
  readonly private?: unknown;
  readonly keywords?: unknown;
}

/**
 * The stability of the published leyyo packages (leyyo rule `key.1.7`): one keyword, `stable` or
 * `experimental`, in package.json and one README line under the keyword lines. `leyyo doctor`
 * checks both and its `--fix` writes them when the value is known.
 */
export interface PackageStability {
  /**
   * Whether the package must carry a stability: a package of the leyyo org (`@leyyo/*`, or
   * `create-leyyo`) that is published (not `private`) and a library (a component type), never an
   * application, a monorepo root or a site.
   */
  isRequired(json: PackageJson): boolean;
  /** The stability keywords the package carries (none, one, or both by mistake). */
  keywordsOf(json: PackageJson): Stability[];
  /**
   * The stability the package should get, when it is known from its role: `experimental` for a
   * driver that is not one of the stable drivers of the release plan, `stable` for a stable driver
   * and for a package that is surely no driver (the base of a monorepo, a `-types` or `-testing` package, a
   * single package). `undefined` when the role cannot be told from the sources: the developer
   * decides. A driver is a package that declares the setup class of the data source rule
   * (`{ProviderName}{DriverName}Setup`, `dsr.2.2`) or a provider class (`<Tech>Provider extends
   * <Area>Provider`, `prv.2.2`) in its `src`.
   */
  expectedOf(dir: string, folder: string, json: PackageJson): Stability | undefined;
  /** The stabilities the README lines of the package state, in their order. */
  readmeOf(dir: string): string[];
  /** The README line of a stability. */
  lineOf(stability: Stability): string;
  /**
   * Writes the stability into the README of `dir`: the line of `stability` under the keyword
   * lines (after the banner without them), replacing every other stability line, and the keyword
   * line `🟩 <stability>` after the last green keyword line when the README has them. Answers
   * whether the file changed; a folder without README.md is left alone.
   */
  writeReadme(dir: string, stability: Stability): boolean;
}

class PackageStabilityImpl implements PackageStability {
  isRequired(json: PackageJson): boolean {
    const name = typeof json.name === 'string' ? json.name : '';
    const isLeyyo = name.startsWith('@leyyo/') || name === 'create-leyyo';
    return (
      isLeyyo && json.private !== true && this._keywords(json).some((k) => COMPONENTS.includes(k))
    );
  }

  keywordsOf(json: PackageJson): Stability[] {
    return KEYWORDS.filter((k) => this._keywords(json).includes(k));
  }

  expectedOf(dir: string, folder: string, json: PackageJson): Stability | undefined {
    const name = typeof json.name === 'string' ? json.name : '';
    if (STABLE_DRIVERS.includes(name)) {
      return 'stable';
    }
    if (this._isDriver(dir, name)) {
      return 'experimental';
    }
    const local = name.replace(/^@[^/]+\//, '');
    const isBase = folder === '' || path.basename(folder) === 'base' || !local.includes('-');
    return isBase || local.endsWith('-types') || local.endsWith('-testing') ? 'stable' : undefined;
  }

  readmeOf(dir: string): string[] {
    const file = path.join(dir, 'README.md');
    if (!fs.existsSync(file)) {
      return [];
    }
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line) => {
        const value = LINE.exec(line)?.[1];
        return value === undefined ? [] : [value];
      });
  }

  lineOf(stability: Stability): string {
    return LINES[stability];
  }

  writeReadme(dir: string, stability: Stability): boolean {
    const file = path.join(dir, 'README.md');
    if (!fs.existsSync(file)) {
      return false;
    }
    const current = fs.readFileSync(file, 'utf8');
    const lines = current.split('\n');
    // Every stability line goes, with the blank line after it, then the right one comes back.
    for (let index = lines.length - 1; index >= 0; index--) {
      if (LINE.test(lines[index] ?? '')) {
        lines.splice(index, lines[index + 1] === '' ? 2 : 1);
      }
    }
    const isKeyword = (line: string | undefined): boolean =>
      line !== undefined && KEYWORD_LINE.test(line);
    const green = lines.findLastIndex((line) => line.startsWith('🟩 '));
    if (green !== -1 && !lines.includes(`🟩 ${stability}`)) {
      for (const other of KEYWORDS) {
        const at = lines.indexOf(`🟩 ${other}`);
        if (at !== -1) {
          lines.splice(at, 1);
        }
      }
      lines.splice(lines.findLastIndex((line) => line.startsWith('🟩 ')) + 1, 0, `🟩 ${stability}`);
    }
    let at = lines.findLastIndex((line) => isKeyword(line));
    if (at === -1) {
      at = Math.max(
        lines.indexOf('<!-- prettier-ignore-end -->'),
        lines.indexOf('<!-- banner:end -->'),
      );
    }
    const before = at === -1 ? [] : [...lines.slice(0, at + 1), ''];
    const after = lines.slice(at + 1);
    while (after[0] === '') {
      after.shift();
    }
    const next = [...before, this.lineOf(stability), '', ...after].join('\n');
    if (next === current) {
      return false;
    }
    fs.writeFileSync(file, next);
    return true;
  }

  /** The keywords of a package.json, as strings. */
  private _keywords(json: PackageJson): string[] {
    return Array.isArray(json.keywords)
      ? json.keywords.filter((k): k is string => typeof k === 'string')
      : [];
  }

  /** Whether the sources of the package declare a driver (see `expectedOf`). */
  private _isDriver(dir: string, name: string): boolean {
    const local = name.replace(/^@[^/]+\//, '');
    if (!local.includes('-')) {
      // The base of a monorepo (`@leyyo/http`) declares its area, never a driver.
      return false;
    }
    const stem = local
      .split('-')
      .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
      .join('');
    const setup = new RegExp(`\\bclass ${stem}Setup\\b`);
    const provider = /(?<!abstract )\bclass \w+Provider\s+extends\s+\w+Provider\b/;
    return this._sources(path.join(dir, 'src')).some((file) => {
      const text = fs.readFileSync(file, 'utf8');
      return setup.test(text) || provider.test(text);
    });
  }

  /** The `.ts` files of a folder, deep, without tests and assets. */
  private _sources(dir: string): string[] {
    if (!fs.existsSync(dir)) {
      return [];
    }
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return entry.name === 'assets' || entry.name === 'testing' ? [] : this._sources(file);
      }
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [file] : [];
    });
  }
}

/** The stability of the published leyyo packages (leyyo rule `key.1.7`). */
export const packageStability: PackageStability = new PackageStabilityImpl();
