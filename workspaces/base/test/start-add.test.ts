import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { addPackage, cli, runTask, start } from '@leyyo/cli';
import { RegistryShell } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
});

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`);
};

const read = (file: string): Record<string, Record<string, string>> =>
  JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, string>>;

const keyOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return (e as DeveloperError).params['$code'];
  }
  return undefined;
};

/** A monorepo with a component `base` and the apps given by name. */
function makeRepo(apps: Readonly<Record<string, Record<string, string>>> = {}): string {
  const root = testKit.tempFolder({}).path;
  const folders = ['workspaces/base', ...Object.keys(apps).map((a) => `workspaces/${a}`)];
  write(path.join(root, 'package.json'), { name: 'acme-mono', private: true, workspaces: folders });
  write(path.join(root, 'workspaces/base/package.json'), {
    name: '@acme/base',
    keywords: ['x-be-component', 'x-mr-child'],
  });
  for (const [name, scripts] of Object.entries(apps)) {
    write(path.join(root, 'workspaces', name, 'package.json'), {
      name: `@acme/${name}`,
      keywords: ['x-bare-app', 'x-mr-child'],
      scripts,
    });
  }
  return root;
}

describe('[8.1] start', () => {
  it('[8.1.1] runs the dev script of the app, or build and start with --prod', async () => {
    const root = makeRepo({ api: { dev: 'tsx watch src/main.ts', build: 'tsc', start: 'node .' } });
    const shell = new RegistryShell();
    expect(start(shell, root)).toBe('@acme/api');
    start(shell, root, { isProd: true });
    await cli.one(['start', '-w', 'api'], root, shell);
    expect(shell.runs).toEqual([
      'api: npm run dev',
      'api: npm run build',
      'api: npm run start',
      'api: npm run dev',
    ]);
  });

  it('[8.1.2] no app, several apps or a missing script fail', () => {
    const shell = new RegistryShell();
    expect(keyOf(() => start(shell, makeRepo()))).toBe('leyyo.cli.start.no-app');
    const two = makeRepo({ api: { dev: 'x' }, worker: {} });
    expect(keyOf(() => start(shell, two))).toBe('leyyo.cli.start.which-app');
    expect(keyOf(() => start(shell, two, { workspace: '@acme/worker' }))).toBe(
      'leyyo.cli.start.no-script',
    );
    expect(keyOf(() => start(shell, two, { workspace: 'nope' }))).toBe('leyyo.cli.start.no-app');
  });
  it('[8.1.3] the app runs without a time limit; only its build has one', () => {
    const root = makeRepo({ api: { dev: 'tsx watch src/main.ts', build: 'tsc', start: 'node .' } });
    const shell = new RegistryShell();
    start(shell, root);
    start(shell, root, { isProd: true });
    expect(shell.timeouts).toEqual({
      'npm run dev': 0,
      'npm run build': undefined,
      'npm run start': 0,
    });
  });
});

describe('[8.2] add', () => {
  it('[8.2.1] a component gets the package and its @leyyo peers as peer and dev dependencies', () => {
    const root = makeRepo({ api: {} });
    const modules = path.join(root, 'node_modules');
    // npm install puts the package with its peer list and its provider types in node_modules.
    const shell = new RegistryShell(
      { '@leyyo/log-pino': '4.1.11', '@leyyo/core': '4.1.46' },
      () => {
        write(path.join(modules, '@leyyo/log-pino/package.json'), {
          name: '@leyyo/log-pino',
          peerDependencies: { '@leyyo/core': '^4.1.0', pino: '^9.0.0' },
        });
        write(
          path.join(modules, '@leyyo/log-pino/dist/pino.d.ts'),
          'export declare class PinoWriterProvider extends LogWriterProvider {\n  static create(): X;\n}\n',
        );
      },
    );
    const result = addPackage(shell, path.join(root, 'workspaces/base/src'), '@leyyo/log-pino');
    expect(result.added.map((a) => `${a.name} ${a.range}`)).toEqual([
      '@leyyo/log-pino ^4.1.11',
      '@leyyo/core ^4.1.46',
    ]);
    const json = read(path.join(root, 'workspaces/base/package.json'));
    expect(json['peerDependencies']).toEqual({
      '@leyyo/core': '^4.1.46',
      '@leyyo/log-pino': '^4.1.11',
    });
    expect(json['devDependencies']).toEqual(json['peerDependencies']);
    const install = `${path.basename(root)}: npm install`;
    expect(shell.runs).toEqual([install, install]);
    expect(result.notes).toEqual([
      "set up the provider at start: import { PinoWriterProvider } from '@leyyo/log-pino'; PinoWriterProvider.create(); (attached when the application starts)",
    ]);
  });

  it('[8.2.2] an app gets a dependency; a given range is kept; nothing twice', async () => {
    const root = makeRepo({ api: {} });
    const shell = new RegistryShell();
    const result = addPackage(shell, root, 'zod@^4.0.0', { workspace: 'api', isInstall: false });
    expect(result.added).toEqual([{ name: 'zod', range: '^4.0.0', kinds: ['dependencies'] }]);
    expect(read(path.join(root, 'workspaces/api/package.json'))['dependencies']).toEqual({
      zod: '^4.0.0',
    });
    expect(addPackage(shell, root, 'zod', { workspace: 'api' }).added).toEqual([]);
    expect(shell.runs).toEqual([]);
    await cli.one(['add', 'yaml@^2.0.0', '-w', 'api', '--no-install'], root, shell);
    expect(read(path.join(root, 'workspaces/api/package.json'))['dependencies']).toEqual({
      yaml: '^2.0.0',
      zod: '^4.0.0',
    });
  });

  it('[8.2.3] a wrong name or a package the registry lacks fails', () => {
    const root = makeRepo();
    const shell = new RegistryShell();
    expect(keyOf(() => addPackage(shell, root, 'Not A Name', { workspace: 'base' }))).toBe(
      'leyyo.cli.add.invalid-name',
    );
    expect(keyOf(() => addPackage(shell, root, '@leyyo/nothing', { workspace: 'base' }))).toBe(
      'leyyo.cli.add.not-found',
    );
  });
});

describe('[8.3] run', () => {
  it('[8.3.1] runs the start script with the task and its arguments; without one it lists', async () => {
    const root = makeRepo({ api: { build: 'tsc', start: 'node .' } });
    fs.mkdirSync(path.join(root, 'workspaces/api/dist'));
    const shell = new RegistryShell();
    expect(runTask(shell, root, 'entity.schema', ['--dry-run'])).toBe('@acme/api');
    await cli.one(
      ['run', 'entity.schema', 'orders', '--dry-run', '-w', 'api', '--build'],
      root,
      shell,
    );
    await cli.one(['run'], root, shell);
    expect(shell.runs).toEqual([
      'api: npm run start',
      'api: npm run build',
      'api: npm run start',
      'api: npm run start',
    ]);
    expect(shell.tasks).toEqual([
      'entity.schema ["--dry-run"]',
      'entity.schema ["orders","--dry-run"]',
      'list []',
    ]);
  });

  it('[8.3.2] an app without a build or a start script fails', () => {
    const shell = new RegistryShell();
    const root = makeRepo({ api: { build: 'tsc', start: 'node .' } });
    expect(keyOf(() => runTask(shell, root, 'entity.schema', []))).toBe('leyyo.cli.run.not-built');
    const bare = makeRepo({ api: { dev: 'x' } });
    expect(keyOf(() => runTask(shell, bare, 'entity.schema', []))).toBe('leyyo.cli.run.no-script');
  });

  it('[8.3.3] the arguments after the task go to it as given, the task without a time limit', async () => {
    const root = makeRepo({ api: { build: 'tsc', start: 'node .' } });
    fs.mkdirSync(path.join(root, 'workspaces/api/dist'));
    const shell = new RegistryShell();
    await cli.one(
      [
        'run',
        '-w',
        'api',
        'orders.import',
        '--count',
        '5',
        'all',
        '-m',
        'note',
        '--registry',
        'x',
        '--dry-run',
        '--build',
        '--',
        '--build',
        '-w',
      ],
      root,
      shell,
    );
    expect(shell.tasks).toEqual([
      'orders.import ["--count","5","all","-m","note","--registry","x","--dry-run","--build","-w"]',
    ]);
    expect(shell.timeouts).toEqual({ 'npm run build': undefined, 'npm run start': 0 });
    // --help after the task is the task's; before it, the CLI's.
    await cli.one(['run', 'orders.import', '--help'], root, shell);
    expect(shell.tasks.at(-1)).toBe('orders.import ["--help"]');
  });
});
