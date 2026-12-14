import fs from 'node:fs';
import path from 'node:path';

/** The keyword of a package that runs on Node.js only (leyyo rule `key.1.8`). */
const KEYWORD = 'node-only';

/**
 * The libraries that tie a package to Node.js: TCP sockets of their own, native modules or Node's
 * own servers (`docs/edge.md` of leyyo/common-mono, "Node.js only by nature"). A package that
 * depends on one (a dependency or a required peer; an optional peer is the application's choice)
 * runs on Node.js only.
 */
const LIBRARIES: readonly string[] = [
  'express',
  'fastify',
  'axios',
  'got',
  'superagent',
  'undici',
  'ioredis',
  'redis',
  'memjs',
  'memcached',
  'mongodb',
  'mongoose',
  'couchbase',
  'mssql',
  'tedious',
  'oracledb',
  'duckdb',
  '@duckdb/node-api',
  'cassandra-driver',
  '@google-cloud/bigtable',
  '@google-cloud/spanner',
  '@grpc/grpc-js',
  '@connectrpc/connect-node',
  '@confluentinc/kafka-javascript',
  'node-rdkafka',
  'bullmq',
  'pg-boss',
  'nodemailer',
  'aedes',
  'ollama',
  'pino',
  'basic-ftp',
  'ssh2',
  'ssh2-sftp-client',
  'ldapts',
  'imapflow',
  'soap',
];

/** Packages that are Node.js only by their role, with the reason their README gives. */
const ROLES: readonly { readonly test: RegExp; readonly reason: string }[] = [
  { test: /-sqlite$/, reason: 'node:sqlite' },
  { test: /^server-node$/, reason: 'node:http' },
  { test: /^legacy(-|$)/, reason: 'legacy protocols over TCP' },
  { test: /^(cli(-|$)|create$|build$)|^create-leyyo$/, reason: 'a command-line tool' },
  { test: /-testing$/, reason: 'test tooling' },
];

/** A README line that states the runtime. */
const LINE = /^Runtime: (.*)$/;

/** The start of a stability line of a README (`key.1.7`); the runtime line comes under it. */
const STABILITY_LINE = 'Stability: ';

/** What `packageRuntime` reads from a package.json. */
interface PackageJson {
  readonly name?: unknown;
  readonly keywords?: unknown;
  readonly dependencies?: unknown;
  readonly peerDependencies?: unknown;
  readonly peerDependenciesMeta?: unknown;
}

/**
 * The runtime of the published leyyo packages (leyyo rule `key.1.8`): a package that runs on
 * Node.js only carries the keyword `node-only` and one README line under the stability line.
 * `leyyo doctor` checks both and its `--fix` writes them.
 */
export interface PackageRuntime {
  /** The keyword of a Node.js-only package: `node-only`. */
  readonly keyword: string;
  /** Whether the package carries the keyword. */
  isMarked(json: PackageJson): boolean;
  /**
   * Why the package runs on Node.js only, when its dependencies or its role tell it: the first
   * library of the list it depends on, else the first leyyo package it depends on that
   * `isNodeOnly` says runs on Node.js only (a driver built on another, `record-mssql` on
   * `sql-mssql`), else the reason of its role (a `-sqlite` driver, the Node.js server, legacy, a
   * command-line tool, test tooling); `undefined` when nothing ties it to Node.js.
   */
  reasonOf(json: PackageJson, isNodeOnly?: (name: string) => boolean): string | undefined;
  /** The runtime lines of the README of `dir`, without `Runtime: `. */
  readmeOf(dir: string): string[];
  /** The README line of a Node.js-only package with `reason`. */
  lineOf(reason: string): string;
  /**
   * Writes the runtime line into the README of `dir`, under the stability line (under the keyword
   * lines without one), replacing every other runtime line, and the keyword line `🟩 node-only`
   * after the last green keyword line when the README has them. Answers whether the file changed;
   * a folder without README.md is left alone.
   */
  writeReadme(dir: string, reason: string): boolean;
}

class PackageRuntimeImpl implements PackageRuntime {
  readonly keyword = KEYWORD;

  isMarked(json: PackageJson): boolean {
    return Array.isArray(json.keywords) && json.keywords.includes(KEYWORD);
  }

  reasonOf(json: PackageJson, isNodeOnly?: (name: string) => boolean): string | undefined {
    const keysOf = (deps: unknown): string[] =>
      deps !== null && typeof deps === 'object' ? Object.keys(deps) : [];
    // An optional peer is a choice of the application (a dialect, a tool), never a tie.
    const optional = new Set(
      Object.entries((json.peerDependenciesMeta ?? {}) as Record<string, { optional?: unknown }>)
        .filter(([, meta]) => meta.optional === true)
        .map(([name]) => name),
    );
    const names = [
      ...keysOf(json.dependencies),
      ...keysOf(json.peerDependencies).filter((n) => !optional.has(n)),
    ];
    const library = LIBRARIES.find((l) => names.includes(l));
    if (library !== undefined) {
      return library;
    }
    const own = names.find((n) => n.startsWith('@leyyo/') && isNodeOnly?.(n) === true);
    if (own !== undefined) {
      return own;
    }
    const name = typeof json.name === 'string' ? json.name : '';
    const local = name.replace(/^@leyyo\//, '');
    return ROLES.find((r) => r.test.test(local))?.reason;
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

  lineOf(reason: string): string {
    return `Runtime: Node.js only (${reason}).`;
  }

  writeReadme(dir: string, reason: string): boolean {
    const file = path.join(dir, 'README.md');
    if (!fs.existsSync(file)) {
      return false;
    }
    const current = fs.readFileSync(file, 'utf8');
    const lines = current.split('\n');
    // Every runtime line goes, with the blank line after it, then the right one comes back.
    for (let index = lines.length - 1; index >= 0; index--) {
      if (LINE.test(lines[index] ?? '')) {
        lines.splice(index, lines[index + 1] === '' ? 2 : 1);
      }
    }
    const green = lines.findLastIndex((line) => line.startsWith('🟩 '));
    if (green !== -1 && !lines.includes(`🟩 ${KEYWORD}`)) {
      lines.splice(green + 1, 0, `🟩 ${KEYWORD}`);
    }
    let at = lines.findIndex((line) => line.startsWith(STABILITY_LINE));
    if (at === -1) {
      at = lines.findLastIndex((line) => /^(🟩|🟦|🟥) /u.test(line));
    }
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
    const next = [...before, this.lineOf(reason), '', ...after].join('\n');
    if (next === current) {
      return false;
    }
    fs.writeFileSync(file, next);
    return true;
  }
}

/** The runtime of the published leyyo packages (leyyo rule `key.1.8`). */
export const packageRuntime: PackageRuntime = new PackageRuntimeImpl();
