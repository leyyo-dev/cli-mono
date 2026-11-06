import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { logger } from '@leyyo/core';
import { cli, dependencyInfo, updateDependencies, type Shell } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

/** Answers `npm view <name> version` from a table and records `npm install`. */
class RegistryShell implements Shell {
  readonly runs: string[] = [];
  readonly asked: string[][] = [];

  constructor(private readonly _latest: Readonly<Record<string, string>>) {}

  capture(_command: string, args: readonly string[]): string {
    this.asked.push([...args]);
    const version = this._latest[args[1] ?? ''];
    if (version === undefined) {
      throw new RangeError('E404');
    }
    return version;
  }

  run(command: string, args: readonly string[]): void {
    this.runs.push([command, ...args].join(' '));
  }
}

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};

/**
 * A monorepo with a workspace `base` (`@acme/base`, linked in node_modules) that names
 * `@leyyo/core` and `@leyyo/server`; `@leyyo/core` is installed twice (hoisted and nested).
 */
function makeRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-deps-'));
  write(path.join(root, 'package.json'), {
    name: 'acme-mono',
    private: true,
    workspaces: ['workspaces/base'],
    devDependencies: { prettier: '^3.0.0' },
  });
  write(path.join(root, 'workspaces/base/package.json'), {
    name: '@acme/base',
    version: '1.0.0',
    peerDependencies: { '@leyyo/core': '^4.1.33', '@leyyo/server': '^4.1.21' },
    devDependencies: { '@leyyo/core': '^4.1.33', '@leyyo/types': '*' },
  });
  const modules = path.join(root, 'node_modules');
  write(path.join(modules, '@leyyo/core/package.json'), { name: '@leyyo/core', version: '4.1.33' });
  write(path.join(modules, '@leyyo/server/package.json'), {
    name: '@leyyo/server',
    version: '4.1.21',
  });
  write(path.join(modules, '@leyyo/server/node_modules/@leyyo/core/package.json'), {
    name: '@leyyo/core',
    version: '4.1.20',
  });
  write(path.join(modules, 'prettier/package.json'), { name: 'prettier', version: '3.0.0' });
  fs.mkdirSync(path.join(modules, '@acme'), { recursive: true });
  fs.symlinkSync(path.join(root, 'workspaces/base'), path.join(modules, '@acme/base'));
  return root;
}

const LATEST = { '@leyyo/core': '4.1.44', '@leyyo/server': '4.1.21' };

describe('[6.1] dependencies', () => {
  it('[6.1.1] info: ranges, copies, the registry version, old ranges and second copies', () => {
    const root = makeRepo();
    const infos = dependencyInfo(new RegistryShell(LATEST), root);
    expect(infos.map((i) => i.name)).toEqual(['@leyyo/core', '@leyyo/server', '@leyyo/types']);
    const [core, server, types] = infos;
    expect(core?.uses).toEqual([
      { file: 'workspaces/base/package.json', kind: 'peerDependencies', range: '^4.1.33' },
      { file: 'workspaces/base/package.json', kind: 'devDependencies', range: '^4.1.33' },
    ]);
    expect(core?.copies.map((c) => c.version).sort()).toEqual(['4.1.20', '4.1.33']);
    expect(core?.latest).toBe('4.1.44');
    expect(core?.isOutdated).toBe(true);
    expect(core?.isDuplicate).toBe(true);
    expect(server?.isOutdated).toBe(false);
    expect(server?.isDuplicate).toBe(false);
    // Not in the registry and named only as a link: nothing to raise.
    expect(types?.latest).toBeUndefined();
    expect(types?.isOutdated).toBe(false);
  });

  it('[6.1.2] info: the scope and the registry are passed on; own packages are not asked', () => {
    const root = makeRepo();
    const shell = new RegistryShell({ '@acme/base': '9.9.9' });
    const infos = dependencyInfo(shell, root, { scope: '@acme', registry: 'http://r' });
    expect(infos.map((i) => [i.name, i.isOwn])).toEqual([['@acme/base', true]]);
    expect(shell.asked).toEqual([]);
    dependencyInfo(shell, root, { registry: 'http://r' });
    expect(shell.asked[0]).toEqual([
      'view',
      '@leyyo/core',
      'version',
      '--loglevel',
      'error',
      '--registry',
      'http://r',
    ]);
  });

  it('[6.1.3] update raises old ranges, keeps links, writes and installs', () => {
    const root = makeRepo();
    const shell = new RegistryShell(LATEST);
    const file = path.join(root, 'workspaces/base/package.json');
    const before = fs.readFileSync(file, 'utf8');
    const planned = updateDependencies(shell, root, { isDryRun: true });
    expect(planned.map((c) => `${c.kind} ${c.name} ${c.range} → ${c.next}`)).toEqual([
      'peerDependencies @leyyo/core ^4.1.33 → ^4.1.44',
      'devDependencies @leyyo/core ^4.1.33 → ^4.1.44',
    ]);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(shell.runs).toEqual([]);
    updateDependencies(shell, root);
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      Record<string, string>
    >;
    expect(json['peerDependencies']).toEqual({
      '@leyyo/core': '^4.1.44',
      '@leyyo/server': '^4.1.21',
    });
    expect(json['devDependencies']).toEqual({ '@leyyo/core': '^4.1.44', '@leyyo/types': '*' });
    expect(shell.runs).toEqual(['npm install']);
    expect(updateDependencies(shell, root)).toEqual([]);
    expect(shell.runs).toEqual(['npm install']);
  });

  it('[6.1.4] leyyo info and leyyo update run as commands', async () => {
    const root = makeRepo();
    const shell = new RegistryShell(LATEST);
    await cli.one(['info'], root, shell);
    await cli.one(['update', '--no-install'], root, shell);
    expect(shell.runs).toEqual([]);
    expect(fs.readFileSync(path.join(root, 'workspaces/base/package.json'), 'utf8')).toContain(
      '"@leyyo/core": "^4.1.44"',
    );
    await expect(cli.one(['info', '--registry', 'nope'], root, shell)).rejects.toThrow('nope');
  });
});
