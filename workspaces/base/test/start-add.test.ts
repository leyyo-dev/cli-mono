import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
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

describe('start', () => {
  test('[cli-t237] runs the dev script of the app, or build and start with --prod', async () => {
    const root = makeRepo({ api: { dev: 'tsx watch src/main.ts', build: 'tsc', start: 'node .' } });
    const shell = new RegistryShell();
    assert.equal(start(shell, root), '@acme/api');
    start(shell, root, { isProd: true });
    await cli.one(['start', '-w', 'api'], root, shell);
    testMatch.same(shell.runs, [
      'api: npm run dev',
      'api: npm run build',
      'api: npm run start',
      'api: npm run dev',
    ]);
  });

  test('[cli-t238] no app, several apps or a missing script fail', () => {
    const shell = new RegistryShell();
    assert.equal(
      keyOf(() => start(shell, makeRepo())),
      'leyyo.cli.start.no-app',
    );
    const two = makeRepo({ api: { dev: 'x' }, worker: {} });
    assert.equal(
      keyOf(() => start(shell, two)),
      'leyyo.cli.start.which-app',
    );
    assert.equal(
      keyOf(() => start(shell, two, { workspace: '@acme/worker' })),
      'leyyo.cli.start.no-script',
    );
    assert.equal(
      keyOf(() => start(shell, two, { workspace: 'nope' })),
      'leyyo.cli.start.no-app',
    );
  });
  test('[cli-t759] applications whose folders share a name are named by their packages in which-app (cli-712)', () => {
    const root = testKit.tempFolder({}).path;
    const folders = ['workspaces/migration/leyyo', 'workspaces/runtime/leyyo', 'workspaces/api'];
    write(path.join(root, 'package.json'), {
      name: 'acme-mono',
      private: true,
      workspaces: folders,
    });
    for (const folder of folders) {
      write(path.join(root, folder, 'package.json'), {
        name: `@acme/${folder.split('/').slice(1).join('-')}`,
        keywords: ['x-bare-app', 'x-mr-child'],
        scripts: { dev: 'x' },
      });
    }
    const shell = new RegistryShell();
    let caught: DeveloperError | undefined;
    try {
      start(shell, root);
    } catch (e) {
      caught = e as DeveloperError;
    }
    assert.equal(caught?.code, 'leyyo.cli.start.which-app');
    assert.equal(
      caught.message,
      'Several applications; pick one with -w: @acme/migration-leyyo, @acme/runtime-leyyo, api',
    );
    assert.match(String(caught.params['fix']), /-w @acme\/migration-leyyo\./);
    // The shared folder name picks none of them; the package name picks one.
    assert.equal(
      keyOf(() => start(shell, root, { workspace: 'leyyo' })),
      'leyyo.cli.start.which-app',
    );
    assert.equal(start(shell, root, { workspace: '@acme/runtime-leyyo' }), '@acme/runtime-leyyo');
  });

  test('[cli-t239] the app runs without a time limit; only its build has one', () => {
    const root = makeRepo({ api: { dev: 'tsx watch src/main.ts', build: 'tsc', start: 'node .' } });
    const shell = new RegistryShell();
    start(shell, root);
    start(shell, root, { isProd: true });
    testMatch.same(shell.timeouts, {
      'npm run dev': 0,
      'npm run build': undefined,
      'npm run start': 0,
    });
  });

  test('[cli-t240] --migrate and --seed start the app with SQL_MIGRATE_ON_START / SQL_SEED_ON_START, also with --prod', async () => {
    const root = makeRepo({ api: { dev: 'tsx watch src/main.ts', build: 'tsc', start: 'node .' } });
    const shell = new RegistryShell();
    await cli.one(['start'], root, shell);
    await cli.one(['start', '--migrate'], root, shell);
    await cli.one(['start', '--seed', '-w', 'api'], root, shell);
    await cli.one(['start', '--prod', '--migrate', '--seed'], root, shell);
    start(shell, root, { isSeed: true });
    testMatch.same(shell.runs, [
      'api: npm run dev',
      'api: npm run dev',
      'api: npm run dev',
      'api: npm run build',
      'api: npm run start',
      'api: npm run dev',
    ]);
    // The build never gets them; only the application that starts does.
    // Every area of @leyyo/migrate reads its own: SQL, document, wide column and graph.
    testMatch.same(shell.sqlOnStart, [
      'api: npm run dev SQL_MIGRATE_ON_START DOCUMENT_MIGRATE_ON_START WIDECOLUMN_MIGRATE_ON_START GRAPHDB_MIGRATE_ON_START COLUMNAR_MIGRATE_ON_START SEARCH_MIGRATE_ON_START VECTOR_MIGRATE_ON_START TIMESERIES_MIGRATE_ON_START',
      'api: npm run dev SQL_SEED_ON_START DOCUMENT_SEED_ON_START WIDECOLUMN_SEED_ON_START GRAPHDB_SEED_ON_START COLUMNAR_SEED_ON_START SEARCH_SEED_ON_START VECTOR_SEED_ON_START TIMESERIES_SEED_ON_START',
      'api: npm run start SQL_MIGRATE_ON_START DOCUMENT_MIGRATE_ON_START WIDECOLUMN_MIGRATE_ON_START GRAPHDB_MIGRATE_ON_START COLUMNAR_MIGRATE_ON_START SEARCH_MIGRATE_ON_START VECTOR_MIGRATE_ON_START TIMESERIES_MIGRATE_ON_START SQL_SEED_ON_START DOCUMENT_SEED_ON_START WIDECOLUMN_SEED_ON_START GRAPHDB_SEED_ON_START COLUMNAR_SEED_ON_START SEARCH_SEED_ON_START VECTOR_SEED_ON_START TIMESERIES_SEED_ON_START',
      'api: npm run dev SQL_SEED_ON_START DOCUMENT_SEED_ON_START WIDECOLUMN_SEED_ON_START GRAPHDB_SEED_ON_START COLUMNAR_SEED_ON_START SEARCH_SEED_ON_START VECTOR_SEED_ON_START TIMESERIES_SEED_ON_START',
    ]);
  });
});

describe('add', () => {
  test('[cli-t241] a component gets the package and its @leyyo peers as peer and dev dependencies', () => {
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
    testMatch.same(
      result.added.map((a) => `${a.name} ${a.range}`),
      ['@leyyo/log-pino ^4.1.11', '@leyyo/core ^4.1.46'],
    );
    const json = read(path.join(root, 'workspaces/base/package.json'));
    testMatch.same(json['peerDependencies'], {
      '@leyyo/core': '^4.1.46',
      '@leyyo/log-pino': '^4.1.11',
    });
    testMatch.same(json['devDependencies'], json['peerDependencies']);
    const install = `${path.basename(root)}: npm install`;
    testMatch.same(shell.runs, [install, install]);
    testMatch.same(result.notes, [
      "set up the provider at start: import { PinoWriterProvider } from '@leyyo/log-pino'; PinoWriterProvider.create(); (attached when the application starts)",
    ]);
  });

  test('[cli-t242] an app gets a dependency; a given range is kept; nothing twice', async () => {
    const root = makeRepo({ api: {} });
    const shell = new RegistryShell();
    const result = addPackage(shell, root, 'zod@^4.0.0', { workspace: 'api', isInstall: false });
    testMatch.same(result.added, [{ name: 'zod', range: '^4.0.0', kinds: ['dependencies'] }]);
    testMatch.same(read(path.join(root, 'workspaces/api/package.json'))['dependencies'], {
      zod: '^4.0.0',
    });
    testMatch.same(addPackage(shell, root, 'zod', { workspace: 'api' }).added, []);
    testMatch.same(shell.runs, []);
    await cli.one(['add', 'yaml@^2.0.0', '-w', 'api', '--no-install'], root, shell);
    testMatch.same(read(path.join(root, 'workspaces/api/package.json'))['dependencies'], {
      yaml: '^2.0.0',
      zod: '^4.0.0',
    });
  });

  test('[cli-t1038] --dev adds a dev dependency only, to an application and to a component', async () => {
    const root = makeRepo({ api: {} });
    const shell = new RegistryShell({ '@leyyo/doc-openapi': '2.0.1' });
    for (const workspace of ['api', 'base']) {
      await cli.one(
        ['add', '@leyyo/doc-openapi', '--dev', '-w', workspace, '--no-install'],
        root,
        shell,
      );
      const json = read(path.join(root, 'workspaces', workspace, 'package.json'));
      testMatch.same(json['devDependencies'], { '@leyyo/doc-openapi': '^2.0.1' });
      assert.equal(json['dependencies'], undefined);
      assert.equal(json['peerDependencies'], undefined);
    }
  });

  test('[cli-t930] @leyyo/platform added to an application is noted with what makes a preset work: its import, @leyyo/caller-ip and CALLER_IP_TRUSTED_PROXIES; a component gets no note', () => {
    const root = makeRepo({ api: {} });
    const shell = new RegistryShell({ '@leyyo/platform': '0.1.1', '@leyyo/caller-ip': '2.0.18' });
    const [note, ...rest] = addPackage(shell, root, '@leyyo/platform', {
      workspace: 'api',
      isInstall: false,
    }).notes;
    testMatch.same(rest, []);
    // The preset modules are the catalog's.
    assert.match(
      note ?? '',
      /one of @leyyo\/platform\/fly, @leyyo\/platform\/heroku, @leyyo\/platform\/railway, @leyyo\/platform\/render\)/,
    );
    assert.match(
      note ?? '',
      /only @leyyo\/caller-ip reads the header a preset names \(leyyo add @leyyo\/caller-ip\)/,
    );
    assert.match(note ?? '', /pipeline\.use\(registry\.get\(CallerIp\)\)/);
    assert.match(note ?? '', /set CALLER_IP_TRUSTED_PROXIES in the deployment/);
    // With the reader among the dependencies its install is not named.
    const both = addPackage(shell, root, ['@leyyo/caller-ip', '@leyyo/platform'], {
      workspace: 'api',
      isInstall: false,
    }).notes;
    assert.equal(both.length, 1);
    assert.doesNotMatch(both[0] ?? '', /leyyo add/);
    // A component imports no preset; the application that uses it does.
    testMatch.same(
      addPackage(shell, root, '@leyyo/platform', { workspace: 'base', isInstall: false }).notes,
      [],
    );
  });

  test('[cli-t654] a GraphQL host package gets its import in the entry of an app, once; a component gets none (graphql-235)', async () => {
    const root = makeRepo({ api: {} });
    const main = path.join(root, 'workspaces/api/src/main.ts');
    write(
      main,
      "// Starts the app.\nimport { lifecycle } from '@leyyo/core';\nimport './hello.ts';\n\nawait lifecycle.start();\n",
    );
    const shell = new RegistryShell({ '@leyyo/graphql-http': '2.0.4' });
    const result = addPackage(shell, root, '@leyyo/graphql-http', {
      workspace: 'api',
      isInstall: false,
    });
    testMatch.same(result.imported, ['@leyyo/graphql-http']);
    assert.equal(
      fs.readFileSync(main, 'utf8'),
      "// Starts the app.\nimport { lifecycle } from '@leyyo/core';\nimport './hello.ts';\nimport '@leyyo/graphql-http';\n\nawait lifecycle.start();\n",
    );
    // Added again (a dependency already), the import is not written twice; graphql-ws gets its own.
    await cli.one(
      ['add', '@leyyo/graphql-http', '@leyyo/graphql-ws@^2.0.0', '-w', 'api', '--no-install'],
      root,
      shell,
    );
    const text = fs.readFileSync(main, 'utf8');
    assert.equal(text.split("import '@leyyo/graphql-http';").length, 2);
    assert.match(text, /import '@leyyo\/graphql-http';\nimport '@leyyo\/graphql-ws';\n/);
    // A component imports no host; the application that uses it does.
    const base = addPackage(shell, root, '@leyyo/graphql-http', {
      workspace: 'base',
      isInstall: false,
    });
    testMatch.same(base.imported, []);
    assert.equal(fs.existsSync(path.join(root, 'workspaces/base/src/main.ts')), false);
  });

  test('[cli-t243] a wrong name or a package the registry lacks fails', () => {
    const root = makeRepo();
    const shell = new RegistryShell();
    assert.equal(
      keyOf(() => addPackage(shell, root, 'Not A Name', { workspace: 'base' })),
      'leyyo.cli.add.invalid-name',
    );
    assert.equal(
      keyOf(() => addPackage(shell, root, '@leyyo/nothing', { workspace: 'base' })),
      'leyyo.cli.add.not-found',
    );
  });

  test('[cli-t640] several names are added together; a wrong one among them writes nothing (cli-544)', async () => {
    const root = makeRepo({ api: {} });
    const shell = new RegistryShell();
    await cli.one(
      ['add', 'zod@^4.0.0', 'yaml@^2.0.0', 'zod@^4.0.0', '-w', 'api', '--no-install'],
      root,
      shell,
    );
    testMatch.same(read(path.join(root, 'workspaces/api/package.json'))['dependencies'], {
      yaml: '^2.0.0',
      zod: '^4.0.0',
    });
    assert.equal(
      keyOf(() =>
        addPackage(shell, root, ['ms@^2.0.0', 'Not A Name'], {
          workspace: 'api',
          isInstall: false,
        }),
      ),
      'leyyo.cli.add.invalid-name',
    );
    assert.equal(
      keyOf(() => addPackage(shell, root, [], { workspace: 'api', isInstall: false })),
      'leyyo.cli.add.invalid-name',
    );
    assert.equal(
      read(path.join(root, 'workspaces/api/package.json'))['dependencies']?.['ms'],
      undefined,
    );
  });
});

describe('run', () => {
  test('[cli-t244] runs the start script with the task and its arguments; without one it lists', async () => {
    const root = makeRepo({ api: { build: 'tsc', start: 'node .' } });
    fs.mkdirSync(path.join(root, 'workspaces/api/dist'));
    const shell = new RegistryShell();
    assert.equal(runTask(shell, root, 'entity.schema', ['--dry-run']), '@acme/api');
    await cli.one(
      ['run', 'entity.schema', 'orders', '--dry-run', '-w', 'api', '--build'],
      root,
      shell,
    );
    await cli.one(['run'], root, shell);
    testMatch.same(shell.runs, [
      'api: npm run start',
      'api: npm run build',
      'api: npm run start',
      'api: npm run start',
    ]);
    testMatch.same(shell.tasks, [
      'entity.schema ["--dry-run"]',
      'entity.schema ["orders","--dry-run"]',
      'list []',
    ]);
  });

  test('[cli-t245] an app without a build or a start script fails', () => {
    const shell = new RegistryShell();
    const root = makeRepo({ api: { build: 'tsc', start: 'node .' } });
    assert.equal(
      keyOf(() => runTask(shell, root, 'entity.schema', [])),
      'leyyo.cli.run.not-built',
    );
    const bare = makeRepo({ api: { dev: 'x' } });
    assert.equal(
      keyOf(() => runTask(shell, bare, 'entity.schema', [])),
      'leyyo.cli.run.no-script',
    );
  });

  test('[cli-t246] the arguments after the task go to it as given, the task without a time limit', async () => {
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
    testMatch.same(shell.tasks, [
      'orders.import ["--count","5","all","-m","note","--registry","x","--dry-run","--build","-w"]',
    ]);
    testMatch.same(shell.timeouts, { 'npm run build': undefined, 'npm run start': 0 });
    // --help after the task is the task's; before it, the CLI's.
    await cli.one(['run', 'orders.import', '--help'], root, shell);
    assert.equal(shell.tasks.at(-1), 'orders.import ["--help"]');
  });

  test('[cli-t247] migrate runs the task sql.migrate with its --<tech> [connection] unchanged', async () => {
    const root = makeRepo({ api: { build: 'tsc', start: 'node .' } });
    fs.mkdirSync(path.join(root, 'workspaces/api/dist'));
    const shell = new RegistryShell();
    await cli.one(['migrate'], root, shell);
    await cli.one(['migrate', '--mysql'], root, shell);
    await cli.one(['migrate', '--mysql', 'reports', '-w', 'api'], root, shell);
    await cli.one(['migrate', '-w', 'api', '--postgres', 'main', '--build'], root, shell);
    await cli.one(['run', 'sql.migrate', '--mysql', 'reports'], root, shell);
    testMatch.same(shell.tasks, [
      'sql.migrate []',
      'sql.migrate ["--mysql"]',
      'sql.migrate ["--mysql","reports"]',
      'sql.migrate ["--postgres","main"]',
      'sql.migrate ["--mysql","reports"]',
    ]);
    testMatch.same(shell.runs, [
      'api: npm run start',
      'api: npm run start',
      'api: npm run start',
      'api: npm run build',
      'api: npm run start',
      'api: npm run start',
    ]);
    testMatch.same(shell.timeouts, { 'npm run build': undefined, 'npm run start': 0 });
  });

  test('[cli-t248] seed runs the task sql.seed the same way; it fails like run', async () => {
    const root = makeRepo({ api: { build: 'tsc', start: 'node .' } });
    const shell = new RegistryShell();
    await assert.rejects(
      cli.one(['seed', '--mysql'], root, shell),
      (e: DeveloperError) => e.params['$code'] === 'leyyo.cli.run.not-built',
    );
    fs.mkdirSync(path.join(root, 'workspaces/api/dist'));
    await cli.one(['seed'], root, shell);
    await cli.one(['seed', '--mssql', 'reports', '-w', 'api'], root, shell);
    testMatch.same(shell.tasks, ['sql.seed []', 'sql.seed ["--mssql","reports"]']);
  });

  test('[cli-t249] migrate and seed take the area first: document.migrate with its --<tech> [connection]', async () => {
    const root = makeRepo({ api: { build: 'tsc', start: 'node .' } });
    fs.mkdirSync(path.join(root, 'workspaces/api/dist'));
    const shell = new RegistryShell();
    await cli.one(['migrate', 'document', '--mongodb', 'reports'], root, shell);
    await cli.one(['seed', 'document', '-w', 'api'], root, shell);
    await cli.one(['migrate', 'sql', '--postgres'], root, shell);
    testMatch.same(shell.tasks, [
      'document.migrate ["--mongodb","reports"]',
      'document.seed []',
      'sql.migrate ["--postgres"]',
    ]);
    await assert.rejects(
      cli.one(['migrate', 'Document_Stores'], root, shell),
      (e: DeveloperError) => e.params['$code'] === 'leyyo.cli.migrate.invalid-area',
    );
  });
});
