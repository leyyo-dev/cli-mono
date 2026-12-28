import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { packageJson } from '@leyyo/cli-manifest';
import { idCounter } from '../local/ids.ts';

/** A test file a run drafts but has not written yet. */
interface DraftedTest {
  /** The absolute path. */
  readonly file: string;
  readonly content: string;
}

/** How `testIds.take` takes ids. */
interface TestIdOptions {
  /** Files of the same run, not on disk yet; their titles count too. */
  readonly drafted?: readonly DraftedTest[];
  /** A dry run never moves the counter of the org; it numbers from the tests alone. */
  readonly isDryRun?: boolean;
}

/** The id of a test title, `[velo-t12] ` (the leyyo `tst` rule, the title rule of `leyyo new`). */
const TITLE = /[(,]\s*['"`]\[([a-z0-9]+)-t(\d+)\] /g;
/** Folders never read for tests. */
const SKIPPED = new Set(['node_modules', 'dist', 'coverage', '_backup']);

/**
 * The ids of the tests `leyyo generate` and `leyyo convert` write: `[<project>-t<n>] <name>`, the
 * form the ESLint config of a leyyo project asks for (`vitest/valid-title`); a describe carries
 * none, and so does a test of a project outside leyyo (cli-1087).
 */
export interface TestIds {
  /**
   * The project of the ids of the repository `dir` is in: the one its test titles use most, else
   * the name of the repository's root package (or folder) without its scope, `-mono` and dashes,
   * as `leyyo new` writes it (`@acme/bike-rental-mono` -> `bikerental`).
   */
  projectOf(dir: string, drafted?: readonly DraftedTest[]): string;
  /**
   * The next `count` ids of the repository `dir` is in (`velo-t2`, `velo-t3`): from the counter of
   * the org's `docs/ids.json` when there is one (`leyyo id`), moved first above the highest id its
   * tests use; else one above the highest `[<project>-tN]` of every `*.test.ts` of the repository
   * (all workspaces) and of the drafted files, so an id never repeats.
   */
  take(dir: string, count: number, options?: TestIdOptions): string[];
  /**
   * The titles of new tests: with the next ids in front (`[velo-t2] adds one`) in a repository that
   * numbers its tests (a `@leyyo` package, or a test title that has a number already), else the
   * names as they are.
   */
  titles(dir: string, names: readonly string[], options?: TestIdOptions): string[];
}

class TestIdsImpl implements TestIds {
  titles(dir: string, names: readonly string[], options: TestIdOptions = {}): string[] {
    const root = this._rootOf(dir);
    const isNumbered =
      this._readName(root)?.startsWith('@leyyo/') === true ||
      this._titles(root, options.drafted ?? []).length > 0;
    if (!isNumbered) {
      return [...names];
    }
    const ids = this.take(dir, names.length, options);
    return names.map((name, i) => `[${ids[i] ?? ''}] ${name}`);
  }

  projectOf(dir: string, drafted: readonly DraftedTest[] = []): string {
    const root = this._rootOf(dir);
    const counts = new Map<string, number>();
    for (const [project] of this._titles(root, drafted)) {
      counts.set(project, (counts.get(project) ?? 0) + 1);
    }
    const [used] = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'en'));
    if (used !== undefined) {
      return used[0];
    }
    const name = this._readName(root) ?? path.basename(root);
    const project = name
      .replace(/^@[^/]+\//, '')
      .replace(/-mono$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    return project === '' ? 'app' : project;
  }

  take(dir: string, count: number, options: TestIdOptions = {}): string[] {
    if (count < 1) {
      return [];
    }
    const drafted = options.drafted ?? [];
    const root = this._rootOf(dir);
    const project = this.projectOf(dir, drafted);
    let highest = 0;
    for (const [p, n] of this._titles(root, drafted)) {
      if (p === project) {
        highest = Math.max(highest, n);
      }
    }
    const counter = options.isDryRun === true ? undefined : this._counterOf(root);
    if (counter !== undefined) {
      const ids = JSON.parse(fs.readFileSync(counter, 'utf8')) as Record<string, number>;
      // A repository may hold ids the counter never gave (`[velo-t1]` of `leyyo new`): skip them.
      const skip = Math.max(0, highest - (ids[project] ?? 0));
      return idCounter.take(counter, project, skip + count, 't').slice(skip);
    }
    return Array.from({ length: count }, (_, i) => `${project}-t${String(highest + 1 + i)}`);
  }

  /** The org's `docs/ids.json`, `undefined` without one (or with two to choose from). */
  private _counterOf(root: string): string | undefined {
    try {
      return idCounter.find(root);
    } catch (e) {
      if (e instanceof DeveloperError) {
        return undefined;
      }
      throw e;
    }
  }

  /** The root of the repository: the nearest folder above with workspaces, else the package. */
  private _rootOf(dir: string): string {
    for (let at = path.resolve(dir); ; at = path.dirname(at)) {
      const json = packageJson.read(at);
      if (json?.workspaces !== undefined) {
        return at;
      }
      // A git repository ends the search: a folder above it is another project.
      if (fs.existsSync(path.join(at, '.git')) || path.dirname(at) === at) {
        return path.resolve(dir);
      }
    }
  }

  /** `[project, n]` of every test title of the repository, drafted files over the disk. */
  private _titles(root: string, drafted: readonly DraftedTest[]): [string, number][] {
    const texts = new Map<string, string>();
    for (const file of this._testFiles(root, [])) {
      texts.set(file, fs.readFileSync(file, 'utf8'));
    }
    for (const { file, content } of drafted) {
      if (file.endsWith('.test.ts')) {
        texts.set(file, content);
      }
    }
    const out: [string, number][] = [];
    for (const text of texts.values()) {
      for (const m of text.matchAll(TITLE)) {
        out.push([m[1] ?? '', Number(m[2])]);
      }
    }
    return out;
  }

  private _testFiles(dir: string, out: string[]): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name) || entry.name.startsWith('.')) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        this._testFiles(full, out);
      } else if (entry.name.endsWith('.test.ts')) {
        out.push(full);
      }
    }
    return out;
  }

  private _readName(root: string): string | undefined {
    const name = packageJson.read(root)?.name;
    return typeof name === 'string' ? name : undefined;
  }
}

/** The ids of generated tests. */
export const testIds: TestIds = new TestIdsImpl();
