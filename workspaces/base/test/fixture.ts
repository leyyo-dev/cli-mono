import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Shell } from '@leyyo/cli';

/** A package of a fixture project. */
export interface FixturePackage {
  readonly name: string;
  readonly version: string;
  readonly peers?: Record<string, string>;
}

const HEAD = 'head';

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

/** Writes a cluster of monorepos under a temp folder and answers its paths. */
export function makeCluster(
  projects: Record<string, readonly FixturePackage[]>,
  clusterYaml = 'name: test\nroot: .\nfolders: [repos]\nprefixes: [zz-]\n',
): { readonly dir: string; readonly pwd: (name: string) => string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-cli-'));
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
  /** Answers of `npm view <name>` and `npm view <name>@<version>`. */
  published: Record<string, string> = {};

  capture(command: string, args: readonly string[], cwd: string): string {
    const name = path.basename(cwd);
    const [first, ...rest] = args;
    if (command === 'git') {
      switch (first ?? '') {
        case 'status': {
          const lines = Array.from({ length: this.dirty[name] ?? 0 }, (_, i) => ` M f${String(i)}`);
          return [...lines, ...changedFiles(cwd).map((f) => ` M ${f}`)].join('\n');
        }
        case 'rev-list':
          return rest.includes('--left-right') ? '0\t2' : '0';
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
    if (command === 'npm' && first === 'view') {
      const value = this.published[rest[0] ?? ''];
      if (value === undefined) {
        throw new RangeError('not published');
      }
      return value;
    }
    return '';
  }

  run(command: string, args: readonly string[], cwd: string): void {
    const name = path.basename(cwd);
    this.runs.push(`${name}: ${[command, ...args].join(' ')}`);
    if (command === 'npm' && args[1] === 'check' && this.failing.has(name)) {
      throw new RangeError('check failed');
    }
    if (command === 'git' && args[0] === 'commit') {
      this.dirty[name] = 0;
      snapshot(cwd);
    }
  }
}
