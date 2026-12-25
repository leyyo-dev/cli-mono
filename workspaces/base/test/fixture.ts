import { testKit } from '@leyyo/test';
import fs from 'node:fs';
import path from 'node:path';
import type { Shell } from '@leyyo/cli';

/** A package of a fixture project. */
export interface FixturePackage {
  readonly name: string;
  readonly version: string;
  readonly peers?: Record<string, string>;
}

const HEAD = 'head';
/** The fake registry of a fixture project: the `name@version` labels it has, one per line. */
const REGISTRY = 'fake-registry';

/** The labels the fake registry of a project has. */
function registryOf(pwd: string): string[] {
  const file = path.join(pwd, '.git', REGISTRY);
  return fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l !== '')
    : [];
}

/** Adds a label to the fake registry of a project. */
function release(pwd: string, label: string): void {
  fs.mkdirSync(path.join(pwd, '.git'), { recursive: true });
  fs.appendFileSync(path.join(pwd, '.git', REGISTRY), `${label}\n`);
}

/** Copies the package.json files of a project to its fake HEAD. */
function snapshot(pwd: string): void {
  const root = path.join(pwd, '.git', HEAD);
  const files = [
    'package.json',
    ...fs.readdirSync(path.join(pwd, 'workspaces')).map((w) => `workspaces/${w}/package.json`),
  ];
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(pwd, file), path.join(root, file));
  }
}

/** The package.json files that differ from the fake HEAD. */
function changedFiles(pwd: string): string[] {
  const root = path.join(pwd, '.git', HEAD);
  const out: string[] = [];
  const walk = (rel: string): void => {
    const full = path.join(root, rel);
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      const next = path.posix.join(rel, entry.name);
      if (entry.isDirectory()) {
        walk(next);
      } else if (
        fs.readFileSync(path.join(root, next), 'utf8') !==
        fs.readFileSync(path.join(pwd, next), 'utf8')
      ) {
        out.push(next);
      }
    }
  };
  if (fs.existsSync(root)) {
    walk('');
  }
  return out;
}

/** The names of `count` changed files, in the first workspace of a project (so it changes). */
function dirtyFiles(pwd: string, count: number): string[] {
  const root = JSON.parse(fs.readFileSync(path.join(pwd, 'package.json'), 'utf8')) as {
    workspaces?: string[];
  };
  const dir = root.workspaces?.[0] ?? '.';
  return Array.from({ length: count }, (_, i) => path.posix.join(dir, `f${String(i)}`));
}

/**
 * Writes a cluster of monorepos under a temp folder and answers its paths. With `isReleased`
 * the fake registry of `FakeShell` has the versions written (`npm view <name>@<version>`
 * answers them), as for projects published before.
 */
export function makeCluster(
  projects: Record<string, readonly FixturePackage[]>,
  clusterYaml = 'name: test\nroot: .\nfolders: [repos]\nprefixes: [zz-]\n',
  options: { readonly isReleased?: boolean } = {},
): { readonly dir: string; readonly pwd: (name: string) => string } {
  const dir = testKit.tempFolder({}).path;
  fs.writeFileSync(path.join(dir, 'cluster.yaml'), clusterYaml);
  for (const [folder, packages] of Object.entries(projects)) {
    const pwd = path.join(dir, 'repos', folder);
    fs.mkdirSync(path.join(pwd, '.git'), { recursive: true });
    fs.writeFileSync(
      path.join(pwd, 'package.json'),
      JSON.stringify({
        name: `@leyyo/${folder}`,
        private: true,
        keywords: ['x-monorepo'],
        workspaces: packages.map((p) => `workspaces/${p.name}`),
      }),
    );
    for (const pkg of packages) {
      const wdir = path.join(pwd, 'workspaces', pkg.name);
      fs.mkdirSync(wdir, { recursive: true });
      fs.writeFileSync(
        path.join(wdir, 'package.json'),
        JSON.stringify({
          name: `@leyyo/${pkg.name}`,
          version: pkg.version,
          keywords: ['x-be-component', 'x-mr-child'],
          peerDependencies: pkg.peers ?? {},
          devDependencies: pkg.peers ?? {},
        }),
      );
    }
    snapshot(pwd);
    if (options.isReleased === true) {
      packages.forEach((p) => {
        release(pwd, `@leyyo/${p.name}@${p.version}`);
      });
    }
  }
  return { dir, pwd: (name) => path.join(dir, 'repos', name) };
}

/** A shell that answers git and npm from tables; `runs` records what it ran. */
export class FakeShell implements Shell {
  readonly runs: string[] = [];
  /** Changed files by project folder name. */
  dirty: Record<string, number> = {};
  /** Projects whose `npm run check` fails, by folder name. */
  failing = new Set<string>();
  /** Projects where every command it runs fails, by folder name. */
  failingEvery = new Set<string>();
  /** Answers of `npm view <name>` and `npm view <name>@<version>`. */
  published: Record<string, string> = {};
  /** Commits not pushed, by project folder name (none by default). */
  ahead: Record<string, number> = {};
  /** Commits of the upstream not pulled, by project folder name (none by default). */
  behind: Record<string, number> = {};
  /** Projects whose `git commit` fails (a hook that refuses), by folder name. */
  refusing = new Set<string>();
  /** Whether `npm ping` fails. */
  isRegistryDown = false;

  capture(command: string, args: readonly string[], cwd: string): string {
    const name = path.basename(cwd);
    const [first, ...rest] = args;
    if (command === 'git') {
      switch (first ?? '') {
        case 'status': {
          const lines = dirtyFiles(cwd, this.dirty[name] ?? 0).map((f) => ` M ${f}`);
          return [...lines, ...changedFiles(cwd).map((f) => ` M ${f}`)].join('\n');
        }
        case 'diff': {
          // Everything changed counts as staged; nothing is left unstaged.
          if (!rest.includes('--cached')) {
            return '';
          }
          return [...dirtyFiles(cwd, this.dirty[name] ?? 0), ...changedFiles(cwd)].join(
            rest.includes('-z') ? '\0' : '\n',
          );
        }
        case 'rev-list':
          return rest.includes('--left-right')
            ? `${String(this.behind[name] ?? 0)}\t${String(this.ahead[name] ?? 0)}`
            : '0';
        case 'show': {
          const spec = rest[0] ?? '';
          const [rev, file] = spec.split(':') as [string, string];
          const at = rev === 'HEAD' ? path.join(cwd, '.git', HEAD, file) : path.join(cwd, file);
          if (!fs.existsSync(at)) {
            throw new RangeError('no such file');
          }
          return fs.readFileSync(at, 'utf8');
        }
        case 'rev-parse':
          if (rest.includes('MERGE_HEAD')) {
            throw new RangeError('no merge');
          }
          if (rest.includes('--show-toplevel')) {
            return cwd;
          }
          if (rest.includes('--is-inside-work-tree')) {
            return 'true';
          }
          return rest.includes('@{upstream}') ? 'origin/main' : 'abc123';
        default:
          return '';
      }
    }
    if (command === 'npm' && first === 'ping' && this.isRegistryDown) {
      throw new RangeError('ECONNREFUSED');
    }
    if (command === 'npm' && first === 'view') {
      const label = rest[0] ?? '';
      const value =
        this.published[label] ??
        (registryOf(cwd).includes(label) ? label.slice(label.lastIndexOf('@') + 1) : undefined);
      if (value === undefined) {
        throw new RangeError('E404 Not Found: not published');
      }
      return value;
    }
    return '';
  }

  run(command: string, args: readonly string[], cwd: string): void {
    const name = path.basename(cwd);
    this.runs.push(`${name}: ${[command, ...args].join(' ')}`);
    if (
      this.failingEvery.has(name) ||
      (command === 'npm' && args[1] === 'check' && this.failing.has(name))
    ) {
      throw new RangeError('check failed');
    }
    if (command === 'git' && args[0] === 'commit' && this.refusing.has(name)) {
      throw new RangeError('hook refused');
    }
    if (command === 'git' && args[0] === 'commit') {
      this.dirty[name] = 0;
      snapshot(cwd);
    }
    if (command === 'npm' && args[0] === 'publish') {
      const json = JSON.parse(
        fs.readFileSync(path.join(cwd, args[1] ?? '.', 'package.json'), 'utf8'),
      ) as { name: string; version: string };
      release(cwd, `${json.name}@${json.version}`);
    }
  }
}

/**
 * A shell that answers `npm view <name> ...` from a table of latest versions (`E404` for the
 * others) and records what it runs: `runs` with the folder (`base: npm install`), `commands`
 * without it, `asked` the arguments of every `npm view`, `tasks` the task of each run that had
 * one. `onInstall` runs on every `npm install`.
 */
export class RegistryShell implements Shell {
  readonly runs: string[] = [];
  readonly commands: string[] = [];
  readonly asked: string[][] = [];
  readonly tasks: string[] = [];
  /** The timeout each run was given, by command line (`undefined`: the default). */
  readonly timeouts: Record<string, number | undefined> = {};
  /** The `SQL_*_ON_START` variables of each run that set one (`api: npm run dev SQL_SEED_ON_START`). */
  readonly sqlOnStart: string[] = [];

  constructor(
    private readonly _latest: Readonly<Record<string, string>> = {},
    private readonly _onInstall: () => void = () => undefined,
  ) {}

  capture(_command: string, args: readonly string[]): string {
    this.asked.push([...args]);
    const version = this._latest[args[1] ?? ''];
    if (version === undefined) {
      throw new RangeError('E404');
    }
    return version;
  }

  run(
    command: string,
    args: readonly string[],
    cwd: string,
    env?: NodeJS.ProcessEnv,
    timeoutMs?: number,
  ): void {
    const line = [command, ...args].join(' ');
    this.timeouts[line] = timeoutMs;
    this.runs.push(`${path.basename(cwd)}: ${line}`);
    this.commands.push(line);
    if (env?.['LEYYO_TASK'] !== undefined) {
      this.tasks.push(`${env['LEYYO_TASK']} ${env['LEYYO_TASK_ARGS'] ?? ''}`);
    }
    const sql = [
      'SQL_MIGRATE_ON_START',
      'DOCUMENT_MIGRATE_ON_START',
      'WIDECOLUMN_MIGRATE_ON_START',
      'GRAPHDB_MIGRATE_ON_START',
      'COLUMNAR_MIGRATE_ON_START',
      'SEARCH_MIGRATE_ON_START',
      'VECTOR_MIGRATE_ON_START',
      'TIMESERIES_MIGRATE_ON_START',
      'SQL_SEED_ON_START',
      'DOCUMENT_SEED_ON_START',
      'WIDECOLUMN_SEED_ON_START',
      'GRAPHDB_SEED_ON_START',
      'COLUMNAR_SEED_ON_START',
      'SEARCH_SEED_ON_START',
      'VECTOR_SEED_ON_START',
      'TIMESERIES_SEED_ON_START',
    ].filter((k) => env?.[k] === 'true');
    if (sql.length > 0) {
      this.sqlOnStart.push(`${path.basename(cwd)}: ${line} ${sql.join(' ')}`);
    }
    if (args[0] === 'install') {
      this._onInstall();
    }
  }
}

/**
 * The lines of `text` where a decorator shares its line with another decorator or with what it
 * decorates (cli-672): a line that starts with `@` and has white space outside the brackets of its
 * decorator. A decorator over several lines (`@Field({`) is left alone.
 */
export function inlineDecorators(text: string): string[] {
  return text.split('\n').filter((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('@')) {
      return false;
    }
    let depth = 0;
    for (const c of trimmed) {
      if ('({['.includes(c)) {
        depth++;
      } else if (')}]'.includes(c)) {
        depth--;
      } else if (depth === 0 && /\s/.test(c)) {
        return true;
      }
    }
    return false;
  });
}
