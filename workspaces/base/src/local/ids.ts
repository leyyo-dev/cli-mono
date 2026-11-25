import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';

/** A project name in an id: the folder of its repository without `-mono` (`server`, `iam`). */
const PROJECT = /^[a-z0-9]+$/;
/** The kinds of an id: `t` a test, `u` a use case, `e` an edge case, `d` a mistake; none a to-do. */
const KINDS = ['', 't', 'u', 'e', 'd'] as const;
/** Folders `check` never reads. */
const SKIPPED = new Set(['node_modules', 'dist', '_backup']);
/** How long `take` waits for the lock of another run. */
const LOCK_WAIT_MS = 10_000;

/** What `idCounter.check` found. */
export interface IdCheck {
  /** The ids counted: to-do items, use cases and tests. */
  readonly ids: number;
  readonly tests: number;
  /** One line per problem, `file:line: what`; empty when every id is fine. */
  readonly problems: readonly string[];
}

/**
 * The ids of an org's numbered things (`leyyo id`): `{project}-{kind}{n}` (`t` a test, `u` a use
 * case, `e` an edge case, `d` a mistake not to make) and `{project}-{n}` for to-do items, where `n`
 * comes from one counter per project in the org's `docs/ids.json`, shared by every kind and never
 * going back (the leyyo `tdo` and `tst` rules), so an org numbers with this tool instead of a copy
 * of `commands/next-id.cjs` (cli-467).
 */
export interface IdCounter {
  /**
   * The `docs/ids.json` of the org `pwd` is in: in `pwd` and each folder above it, its own
   * `docs/ids.json`, else the one of a folder inside it (leyyo keeps it in `common-mono/docs`).
   * @throws {DeveloperError} `leyyo.cli.id.no-file`, `leyyo.cli.id.ambiguous`.
   */
  find(pwd: string): string;
  /**
   * Takes the next `count` ids of a project, under a lock, so runs at the same time never give a
   * number twice.
   * @throws {DeveloperError} `leyyo.cli.id.invalid-project`, `leyyo.cli.id.invalid-kind`,
   * `leyyo.cli.id.invalid-count`, `leyyo.cli.id.locked`.
   */
  take(file: string, project: string, count: number, kind: string): string[];
  /**
   * Checks every id of the org: the to-do list next to the counters (`docs/todo.md`), the use
   * cases of every `docs/use-cases.md` and the test names of the tests and shared suites. A
   * problem is an id above its project's counter, a number used twice in a project, or a use case
   * naming a test that does not exist.
   */
  check(file: string): IdCheck;
}

class IdCounterImpl implements IdCounter {
  find(pwd: string): string {
    for (let dir = path.resolve(pwd); ; dir = path.dirname(dir)) {
      const own = path.join(dir, 'docs', 'ids.json');
      if (fs.existsSync(own)) {
        return own;
      }
      const inside = this._children(dir)
        .map((child) => path.join(dir, child, 'docs', 'ids.json'))
        .filter((file) => fs.existsSync(file));
      if (inside.length > 1) {
        throw new DeveloperError('leyyo.cli.id.ambiguous', 'More than one docs/ids.json here', {
          dir,
          files: inside,
          hint: 'An org keeps its counters in one docs/ids.json; two side by side would give the same number twice.',
          fix: 'Keep one docs/ids.json for the org, or name it: leyyo id <project> --root <folder of its docs>.',
        });
      }
      const [found] = inside;
      if (found !== undefined) {
        return found;
      }
      if (path.dirname(dir) === dir) {
        throw new DeveloperError('leyyo.cli.id.no-file', `No docs/ids.json at or above ${pwd}`, {
          pwd,
          hint: 'The counters of an org live in docs/ids.json at its root (or in one of its repositories), found from the current folder upwards.',
          fix: 'Create it with an empty object (echo {} > docs/ids.json at the root of the org), or name its folder: leyyo id <project> --root <folder>.',
        });
      }
    }
  }

  take(file: string, project: string, count: number, kind: string): string[] {
    this._checkTake(project, count, kind);
    return this._locked(file, () => {
      const ids = this._read(file);
      const from = (ids[project] ?? 0) + 1;
      ids[project] = from + count - 1;
      const sorted = Object.fromEntries(
        Object.keys(ids)
          .sort()
          .map((k) => [k, ids[k]]),
      );
      fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(sorted, null, 2)}\n`);
      fs.renameSync(`${file}.tmp`, file);
      return Array.from({ length: count }, (_, i) => `${project}-${kind}${String(from + i)}`);
    });
  }

  check(file: string): IdCheck {
    const ids = this._read(file);
    const docs = path.dirname(file);
    const root = this._rootOf(docs);
    const numbers = new Map<string, string>();
    const tests = new Set<string>();
    const named: (readonly [string, string])[] = [];
    const problems: string[] = [];
    const at = (where: string, text: string, index: number): string =>
      `${path.relative(root, where)}:${String(text.slice(0, index).split('\n').length)}`;
    const add = (project: string, kind: string, n: number, where: string): void => {
      const id = `${project}-${kind}${String(n)}`;
      const counter = ids[project] ?? 0;
      if (n > counter) {
        problems.push(`${where}: ${id} is above the counter of ${project} (${String(counter)})`);
      }
      const key = `${project}-${String(n)}`;
      const first = numbers.get(key);
      if (first === undefined) {
        numbers.set(key, `${id} at ${where}`);
      } else {
        problems.push(`${where}: number ${key} is used twice (${id}, also ${first})`);
      }
    };
    const todo = path.join(docs, 'todo.md');
    if (fs.existsSync(todo)) {
      const text = fs.readFileSync(todo, 'utf8');
      for (const m of text.matchAll(/^- \[([a-z0-9]+)-(\d+)\]/gm)) {
        add(m[1] ?? '', '', Number(m[2]), at(todo, text, m.index));
      }
    }
    for (const useCases of this._useCaseFiles(root)) {
      const text = fs.readFileSync(useCases, 'utf8');
      for (const m of text.matchAll(/^#+ \[([a-z0-9]+)-(\d+)\]/gm)) {
        add(m[1] ?? '', 'u', Number(m[2]), at(useCases, text, m.index));
      }
      for (const m of text.matchAll(/^\*\*([a-z0-9]+)-([ued])(\d+)\*\*(.*)$/gm)) {
        const where = at(useCases, text, m.index);
        add(m[1] ?? '', m[2] ?? '', Number(m[3]), where);
        for (const t of (m[4] ?? '').split(' — ')[0]?.matchAll(/\b([a-z0-9]+-t\d+)\b/g) ?? []) {
          named.push([t[1] ?? '', where]);
        }
      }
    }
    for (const source of this._testSources(root, [])) {
      const text = fs.readFileSync(source, 'utf8');
      for (const m of text.matchAll(/[(,]\s*['"`]\[([a-z0-9]+)-t(\d+)\] /g)) {
        add(m[1] ?? '', 't', Number(m[2]), at(source, text, m.index));
        tests.add(`${m[1] ?? ''}-t${m[2] ?? ''}`);
      }
    }
    for (const [id, where] of named) {
      if (!tests.has(id)) {
        problems.push(`${where}: ${id} names no test`);
      }
    }
    return { ids: numbers.size, tests: tests.size, problems };
  }

  /** The folder `check` reads: the org, above the repository that keeps the counters. */
  private _rootOf(docs: string): string {
    const owner = path.dirname(docs);
    // Counters kept in a repository (leyyo/common-mono) belong to the folder of the org above it.
    return fs.existsSync(path.join(owner, 'package.json')) ? path.dirname(owner) : owner;
  }

  /** The `docs/use-cases.md` of the org's root and of every folder in it. */
  private _useCaseFiles(root: string): string[] {
    return [root, ...this._children(root).map((c) => path.join(root, c))]
      .map((dir) => path.join(dir, 'docs', 'use-cases.md'))
      .filter((file) => fs.existsSync(file));
  }

  /** Test files, and the shared suites and helpers that define tests (`src/testing`, `src/vitest`, `test/`). */
  private _testSources(dir: string, out: string[]): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name) || entry.name.startsWith('.')) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        this._testSources(full, out);
      } else if (
        entry.name.endsWith('.test.ts') ||
        (entry.name.endsWith('.ts') &&
          !entry.name.endsWith('.d.ts') &&
          /[/\\](test|testing|vitest)[/\\]/.test(full))
      ) {
        out.push(full);
      }
    }
    return out;
  }

  private _children(dir: string): string[] {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !SKIPPED.has(e.name) && !e.name.startsWith('.'))
        .map((e) => e.name);
    } catch {
      return [];
    }
  }

  private _read(file: string): Record<string, number> {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, number>;
  }

  /**
   * Runs `work` holding `<file>.lock`, made exclusively, so two runs never read the same counter.
   * @throws {DeveloperError} `leyyo.cli.id.locked` when another run holds it for `LOCK_WAIT_MS`.
   */
  private _locked<R>(file: string, work: () => R): R {
    const lock = `${file}.lock`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        fs.closeSync(fs.openSync(lock, 'wx'));
        break;
      } catch (e) {
        if ((e as { code?: unknown }).code !== 'EEXIST') {
          throw e;
        }
        if (Date.now() > deadline) {
          throw new DeveloperError('leyyo.cli.id.locked', 'Another run holds the counters', {
            lock,
            hint: 'A run takes ids under a lock file; one that holds it this long was most likely cut short and left it.',
            fix: `Remove the lock when no other leyyo id runs: rm ${lock}`,
          });
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
    try {
      return work();
    } finally {
      fs.rmSync(lock, { force: true });
    }
  }

  private _checkTake(project: string, count: number, kind: string): void {
    if (!PROJECT.test(project)) {
      throw new DeveloperError('leyyo.cli.id.invalid-project', `Not a project name: ${project}`, {
        project,
        hint: 'A project is named by the folder of its repository without -mono, lowercase letters and digits.',
        fix: 'Give the short name: leyyo id server 3 --kind t (for leyyo/server-mono).',
      });
    }
    if (!(KINDS as readonly string[]).includes(kind)) {
      throw new DeveloperError('leyyo.cli.id.invalid-kind', `Not a kind of id: ${kind}`, {
        kind,
        hint: 't is a test, u a use case, e an edge case, d a mistake not to make; no kind is a to-do item.',
        fix: 'Use --kind t, u, e or d, or leave it out for a to-do item.',
      });
    }
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new DeveloperError(
        'leyyo.cli.id.invalid-count',
        `Not a count of ids: ${String(count)}`,
        {
          count,
          hint: 'The count is how many ids to take, a whole number of 1 or more.',
          fix: 'Give a whole number: leyyo id server 3 --kind t.',
        },
      );
    }
  }
}

/** The id counter of `leyyo id`. */
export const idCounter: IdCounter = new IdCounterImpl();
