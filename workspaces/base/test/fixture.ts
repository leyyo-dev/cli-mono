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
          peerDependencies: pkg.peers ?? {},
          devDependencies: pkg.peers ?? {},
        }),
      );
    }
  }
  return { dir, pwd: (name) => path.join(dir, 'repos', name) };
}

/** A shell that records the commands and answers git questions from a table. */
export class FakeShell implements Shell {
  readonly calls: string[] = [];
  /** Changed files by project folder name. */
  dirty: Record<string, number> = {};
  /** Projects whose `npm run check` fails, by folder name. */
  failing = new Set<string>();
  /** Answers of `npm view`, by package name. */
  published: Record<string, string> = {};
  /** Runs `npm run version:bump` for real: raises the last number in every workspace. */
  bump = true;

  capture(command: string, args: readonly string[], cwd: string): string {
    const name = path.basename(cwd);
    this.calls.push(`${name}: ${[command, ...args].join(' ')}`);
    if (command === 'git' && args[0] === 'status') {
      return Array.from({ length: this.dirty[name] ?? 0 }, (_, i) => ` M f${String(i)}`).join('\n');
    }
    if (command === 'git' && args[0] === 'rev-list') {
      return '0\t2';
    }
    if (command === 'npm' && args[0] === 'view') {
      const value = this.published[args[1] ?? ''];
      if (value === undefined) {
        throw new RangeError('not published');
      }
      return value;
    }
    return '';
  }

  run(command: string, args: readonly string[], cwd: string): void {
    const name = path.basename(cwd);
    this.calls.push(`${name}: ${[command, ...args].join(' ')}`);
    if (command === 'npm' && args[1] === 'check' && this.failing.has(name)) {
      throw new RangeError('check failed');
    }
    if (command === 'npm' && args[1] === 'version:bump' && this.bump) {
      const workspaces = path.join(cwd, 'workspaces');
      for (const w of fs.readdirSync(workspaces)) {
        const file = path.join(workspaces, w, 'package.json');
        const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string };
        const parts = json.version.split('.').map(Number);
        parts[2] = (parts[2] ?? 0) + 1;
        json.version = parts.join('.');
        fs.writeFileSync(file, JSON.stringify(json));
      }
    }
    if (command === 'git' && args[0] === 'commit') {
      this.dirty[name] = 0;
    }
  }
}
