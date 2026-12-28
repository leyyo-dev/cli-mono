import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError, logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import {
  cli,
  DEV_COMPOSE_PROJECT,
  dev,
  devComposeOf,
  devComposeText,
  DevNotReadyError,
  loadDevCatalog,
  mergeEnv,
  type DevOptions,
  type DevProbe,
  type Shell,
} from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`);
};

const keyOf = async (fn: () => unknown): Promise<unknown> => {
  try {
    await fn();
  } catch (e) {
    return e instanceof DeveloperError ? e.params['$code'] : (e as Error).name;
  }
  return undefined;
};

/**
 * A fake docker: containers by name with their state (`exited`, or `exited|leyyo-resources` for
 * one of the compose project), and whether compose answers.
 */
class DockerShell implements Shell {
  /** The `docker` and `npm` commands run, as text. */
  readonly runs: string[] = [];
  /** The `docker exec` commands asked. */
  readonly execs: string[] = [];
  /** The environment the service was started with. */
  serviceEnv: NodeJS.ProcessEnv | undefined;

  /** The environment of the `docker compose` commands. */
  composeEnv: NodeJS.ProcessEnv | undefined;

  constructor(
    readonly states: Record<string, string> = {},
    readonly isUp = true,
    readonly failExec: (line: string) => boolean = () => false,
    readonly hasCompose = true,
  ) {}

  capture(command: string, args: readonly string[]): string {
    assert.equal(command, 'docker');
    const [verb] = args;
    if (!this.isUp) {
      throw new Error('Cannot connect to the Docker daemon');
    }
    if (verb === 'version') {
      return '29.0.0';
    }
    if (verb === 'compose' && this.hasCompose) {
      return '5.6.1';
    }
    if (verb === 'ps') {
      const filter = args.find((a) => a.startsWith('name=')) ?? '';
      return this.states[filter.slice('name=^'.length, -1)] ?? '';
    }
    if (verb === 'inspect') {
      this.execs.push(args.join(' '));
      return 'healthy';
    }
    if (verb === 'exec') {
      const line = args.join(' ');
      this.execs.push(line);
      if (!this.failExec(line)) {
        return 'ok';
      }
    }
    throw new Error(`fake docker: ${args.join(' ')} failed`);
  }

  run(command: string, args: readonly string[], _cwd: string, env?: NodeJS.ProcessEnv): void {
    this.runs.push([command, ...args].join(' '));
    if (command === 'npm') {
      this.serviceEnv = env;
    }
    if (args[0] === 'compose') {
      this.composeEnv = env;
    }
  }
}

/** A probe whose ports are open (or closed); it never waits. */
class FakeProbe implements DevProbe {
  sleeps = 0;
  constructor(private readonly _isOpen = true) {}
  isOpen(): Promise<boolean> {
    return Promise.resolve(this._isOpen);
  }
  hasStarted(): Promise<boolean> {
    return Promise.resolve(true);
  }
  sleep(): Promise<void> {
    this.sleeps++;
    return Promise.resolve();
  }
}

/** An application with the given dependencies, `leyyo.dev` and `.env`, and a home folder. */
function makeApp(
  dependencies: Record<string, string>,
  leyyoDev?: unknown,
  env?: string,
): { root: string; home: string; envFile: string } {
  const base = testKit.tempFolder({}).path;
  const root = path.join(base, 'api');
  write(path.join(root, 'package.json'), {
    name: '@acme/api',
    keywords: ['x-bare-app'],
    scripts: { dev: 'tsx watch src/main.ts' },
    dependencies,
    ...(leyyoDev === undefined ? {} : { leyyo: { dev: leyyoDev } }),
  });
  if (env !== undefined) {
    write(path.join(root, '.env'), env);
  }
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  return { root, home, envFile: path.join(root, '.env') };
}

/** The compose file `leyyo dev` wrote under a home folder, read back. */
interface ComposeFile {
  readonly name: string;
  readonly networks: { readonly default: { readonly name: string } };
  readonly services: Record<string, Record<string, unknown>>;
  readonly volumes: Record<string, { readonly name: string }>;
}
const composeFileOf = (home: string): string => path.join(home, '.leyyo/dev/compose.yaml');
const readCompose = (home: string): ComposeFile =>
  yaml.load(fs.readFileSync(composeFileOf(home), 'utf8')) as ComposeFile;
/** `docker compose -p leyyo-resources -f <file>` of a home folder. */
const composeCmd = (home: string): string =>
  `docker compose -p leyyo-resources -f ${composeFileOf(home)}`;

const options = (home: string, more: DevOptions = {}): DevOptions => ({
  home,
  probe: new FakeProbe(),
  ...more,
});

describe('the catalog and the servers of a service', () => {
  test('[cli-t127] drivers name their servers; add and remove of leyyo.dev change them', async () => {
    const { root, home } = makeApp(
      {
        '@leyyo/sql-postgres': '^2.0.0',
        '@leyyo/cache-redis': '^2.0.0',
        '@leyyo/queue-bullmq': '^2.0.0',
        '@leyyo/core': '^2.0.0',
      },
      { add: ['memcached'], remove: ['postgres'] },
    );
    const result = await dev(new DockerShell(), root, options(home, { isDryRun: true }));
    testMatch.same(
      result.servers.map((s) => s.container),
      ['ly-redis', 'ly-memcached', 'ly-aspire-dashboard'],
    );
    const catalog = loadDevCatalog(undefined, home);
    testMatch.same(
      Object.fromEntries(
        Object.entries(catalog.drivers)
          .filter(([pkg]) => pkg.startsWith('@leyyo/sql-'))
          .map(([pkg, d]) => [pkg, d.server]),
      ),
      {
        '@leyyo/sql-postgres': 'postgres',
        '@leyyo/sql-mysql': 'mysql',
        '@leyyo/sql-mssql': 'mssql',
        '@leyyo/sql-oracle': 'oracle',
      },
    );
    // Named volumes by default: no data folder unless one is set.
    assert.equal(catalog.dataRoot, undefined);
    const unknown = makeApp({}, { add: ['nope'] });
    assert.equal(
      await keyOf(() => dev(new DockerShell(), unknown.root, options(unknown.home))),
      'leyyo.cli.dev.unknown-server',
    );
  });

  test('[cli-t128] the user file, then leyyo.dev, override the catalog', async () => {
    const { root, home, envFile } = makeApp(
      { '@leyyo/sql-postgres': '^2.0.0' },
      { servers: { postgres: { ports: { '5432': 5433 } } } },
    );
    write(path.join(home, '.leyyo/dev.json'), {
      dataRoot: '~/data',
      servers: { postgres: { password: 'secret', ports: { '5432': 5499 } } },
    });
    const shell = new DockerShell();
    await dev(shell, root, options(home, { isDashboard: false }));
    const postgres = readCompose(home).services['ly-postgres'];
    testMatch.same(postgres?.['ports'], ['5433:5432']);
    testMatch.same(postgres?.['volumes'], [
      `${path.join(home, 'data/ly-postgres')}:/var/lib/postgresql/data`,
    ]);
    assert.equal(
      (postgres?.['environment'] as Record<string, string>)['POSTGRES_PASSWORD'],
      'secret',
    );
    // A data folder instead of the volume: no named volume of postgres.
    assert.equal(readCompose(home).volumes['ly-postgres-data'], undefined);
    const env = fs.readFileSync(envFile, 'utf8');
    assert.ok(env.includes('SQL_POSTGRES_PORT=5433\n'));
    assert.ok(env.includes('SQL_POSTGRES_PASSWORD=secret\n'));
  });

  test('[cli-t129] wrong overrides fail before docker is asked', async () => {
    const bad = makeApp({}, { servers: { foo: { ports: { '1': 1 } } } });
    const shell = new DockerShell();
    assert.equal(
      await keyOf(() => dev(shell, bad.root, options(bad.home))),
      'leyyo.cli.dev.bad-overrides',
    );
    const typo = makeApp({}, { server: {} });
    assert.equal(
      await keyOf(() => dev(shell, typo.root, options(typo.home))),
      'leyyo.cli.dev.bad-overrides',
    );
    const notJson = makeApp({});
    write(path.join(notJson.home, '.leyyo/dev.json'), '{ nope');
    assert.equal(
      await keyOf(() => dev(shell, notJson.root, options(notJson.home))),
      'leyyo.cli.dev.bad-overrides',
    );
    testMatch.same(shell.runs, []);
  });
});

describe('the containers', () => {
  test('[cli-t130] missing containers are made by docker compose in the project leyyo-resources, from the file of the catalog', async () => {
    const { root, home } = makeApp({
      '@leyyo/sql-postgres': '^2.0.0',
      '@leyyo/cache-redis': '^2.0.0',
    });
    const shell = new DockerShell();
    const result = await dev(shell, root, options(home, { isDashboard: false }));
    const up = `${composeCmd(home)} --profile redis --profile postgres up -d --no-recreate ly-redis ly-postgres`;
    testMatch.same(
      shell.runs.filter((r) => r.startsWith('docker ')),
      [up],
    );
    testMatch.same(result.compose.commands, [up]);
    // Orphans of the project (the other services of leyyo's compose file) are no warning.
    assert.equal(shell.composeEnv?.['COMPOSE_IGNORE_ORPHANS'], 'true');
    const file = readCompose(home);
    assert.equal(file.name, DEV_COMPOSE_PROJECT);
    testMatch.same(file.networks, { default: { name: 'ly' } });
    testMatch.same(file.services['ly-redis'], {
      image: 'redis:8',
      container_name: 'ly-redis',
      profiles: ['redis'],
      command: [
        'redis-server',
        '--appendonly',
        'yes',
        '--requirepass',
        'Foobar123!!',
        '--user',
        'leyyo',
        'on',
        '>Foobar123!!',
        '~*',
        '&*',
        '+@all',
      ],
      ports: ['36379:6379'],
      volumes: ['ly-redis-data:/data'],
    });
    testMatch.same(file.volumes['ly-postgres-data'], { name: 'ly-postgres-data' });
    // Every server of the catalog is in the file, so compose stop and ps reach any of them.
    assert.ok('ly-couchbase' in file.services && 'ly-aspire-dashboard' in file.services);
  });

  test('[cli-t131] a stopped container of the project is started by compose, a paused one unpaused, a running one used; none is stopped or removed', async () => {
    const { root, home } = makeApp({
      '@leyyo/sql-postgres': '^2.0.0',
      '@leyyo/cache-redis': '^2.0.0',
      '@leyyo/broker-kafka': '^2.0.0',
    });
    const shell = new DockerShell({
      'ly-postgres': 'exited|leyyo-resources',
      'ly-redis': 'running|leyyo-resources',
      'ly-kafka': 'paused|leyyo-resources',
      'ly-aspire-dashboard': 'running|leyyo-resources',
    });
    const result = await dev(shell, root, options(home));
    testMatch.same(
      result.servers.map((s) => `${s.container} ${s.state}`),
      ['ly-kafka paused', 'ly-redis running', 'ly-postgres stopped', 'ly-aspire-dashboard running'],
    );
    testMatch.same(
      shell.runs.filter((r) => r.startsWith('docker ')),
      [
        `${composeCmd(home)} --profile postgres up -d --no-recreate ly-postgres`,
        'docker unpause ly-kafka',
      ],
    );
    assert.ok(!shell.runs.some((r) => /^docker (compose .* )?(stop|rm|kill|restart|down)/.test(r)));
  });

  test('[cli-t132] an amd64 image gets its platform; a server with a healthcheck is waited for until healthy; a failed setup step only warns', async () => {
    const { root, home } = makeApp(
      {
        '@leyyo/sql-mssql': '^2.0.0',
        '@leyyo/document-mongodb': '^2.0.0',
      },
      { add: ['memcached'], servers: { memcached: { setup: [['memcached-tool', 'stats']] } } },
    );
    const shell = new DockerShell({}, true, (line) => line.includes('memcached-tool'));
    await dev(shell, root, options(home, { isDashboard: false }));
    const file = readCompose(home);
    const { platform, mem_limit: memLimit } = file.services['ly-mssql'] ?? {};
    testMatch.same({ platform, memLimit }, { platform: 'linux/amd64', memLimit: '2g' });
    // The healthchecks set up mssql (its database) and mongo (its replica set): no setup steps.
    testMatch.same(
      shell.execs.filter((e) => e.startsWith('inspect')).map((e) => e.split(' ').at(-1)),
      ['ly-mongo', 'ly-mssql'],
    );
    assert.ok(shell.execs.some((e) => e.includes('memcached-tool')));
    // Started all the same: the failed setup step was a warning.
    assert.ok(shell.runs.includes('npm run dev'));
  });

  test('[cli-t685] the setup steps run once, in a container just created; a stopped or running one gets none', async () => {
    const overrides = {
      add: ['memcached'],
      servers: { memcached: { setup: [['memcached-tool', 'stats']] } },
    };
    for (const state of ['exited', 'running']) {
      const { root, home } = makeApp({}, overrides);
      const shell = new DockerShell({ 'ly-memcached': `${state}|leyyo-resources` });
      await dev(shell, root, options(home, { isDashboard: false }));
      assert.ok(!shell.execs.some((e) => e.includes('memcached-tool')), state);
    }
    const { root, home } = makeApp({}, overrides);
    const shell = new DockerShell({});
    await dev(shell, root, options(home, { isDashboard: false }));
    assert.equal(shell.execs.filter((e) => e.includes('memcached-tool')).length, 1);
  });

  test('[cli-t133] a server that does not answer, or no docker, fails before the service starts', async () => {
    const { root, home } = makeApp(
      { '@leyyo/cache-redis': '^2.0.0' },
      { servers: { redis: { ready: { timeoutSec: 2 } } } },
    );
    const probe = new FakeProbe(false);
    const shell = new DockerShell({ 'ly-redis': 'running' });
    assert.equal(
      await keyOf(() => dev(shell, root, { home, probe, isDashboard: false })),
      'DevNotReadyError',
    );
    assert.equal(probe.sleeps, 2);
    assert.ok(DevNotReadyError.name === 'DevNotReadyError');
    assert.ok(!shell.runs.includes('npm run dev'));
    const down = new DockerShell({}, false);
    assert.equal(await keyOf(() => dev(down, root, options(home))), 'leyyo.cli.dev.no-docker');
    testMatch.same(down.runs, []);
  });
});

describe('docker compose', () => {
  test('[cli-t547] a container of the project is reused, one made without compose is started with docker; --stop stops only the running ones of the project; no compose fails', async () => {
    const { root, home } = makeApp({
      '@leyyo/sql-postgres': '^2.0.0',
      '@leyyo/cache-redis': '^2.0.0',
      '@leyyo/cache-memcached': '^2.0.0',
    });
    // ly-postgres runs in the project (started by leyyo's compose file): nothing to do, a second
    // run neither. ly-redis was made by docker run (an older leyyo dev): compose would stop at its
    // name, so it is started as it is.
    const shell = new DockerShell({
      'ly-postgres': 'running|leyyo-resources',
      'ly-redis': 'exited',
      'ly-aspire-dashboard': 'running|leyyo-resources',
    });
    for (let round = 0; round < 2; round++) {
      shell.runs.length = 0;
      const result = await dev(shell, root, options(home, { isEnv: false }));
      testMatch.same(
        result.servers.map((s) => `${s.container} ${s.state} ${String(s.isCompose)}`),
        [
          'ly-memcached missing true',
          'ly-redis stopped false',
          'ly-postgres running true',
          'ly-aspire-dashboard running true',
        ],
      );
      testMatch.same(
        shell.runs.filter((r) => r.startsWith('docker ')),
        [
          `${composeCmd(home)} --profile memcached up -d --no-recreate ly-memcached`,
          'docker start ly-redis',
        ],
      );
    }
    // The compose file holds the service of every server, the reused ones too.
    testMatch.same(readCompose(home).services['ly-postgres']?.['ports'], ['35432:5432']);

    const stopShell = new DockerShell({
      'ly-postgres': 'running|leyyo-resources',
      'ly-redis': 'running',
      'ly-memcached': 'exited|leyyo-resources',
      'ly-aspire-dashboard': 'paused|leyyo-resources',
    });
    const stopped = await dev(stopShell, root, options(home, { isStop: true }));
    testMatch.same(stopShell.runs, [
      `${composeCmd(home)} --profile postgres --profile aspire-dashboard stop ly-postgres ly-aspire-dashboard`,
    ]);
    assert.equal(stopped.env, undefined);

    const noCompose = new DockerShell({}, true, () => false, false);
    assert.equal(
      await keyOf(() => dev(noCompose, root, options(home))),
      'leyyo.cli.dev.no-compose',
    );
    testMatch.same(noCompose.runs, []);
  });

  /** leyyo's test containers, next to this repository on a leyyo machine; absent elsewhere. */
  const leyyoCompose = path.resolve(
    import.meta.dirname,
    '../../../../docker-compose/test-containers/compose.yaml',
  );
  const hasCompose = ((): boolean => {
    try {
      execFileSync('docker', ['compose', 'version'], { stdio: 'pipe' });
      return fs.existsSync(leyyoCompose);
    } catch {
      return false;
    }
  })();

  test.skipIf(!hasCompose)(
    '[cli-t548] the services of the catalog equal those of leyyo/docker-compose (docker compose config)',
    () => {
      const configOf = (file: string): ComposeFile =>
        JSON.parse(
          execFileSync(
            'docker',
            ['compose', '-f', file, '--profile', '*', 'config', '--format', 'json'],
            { stdio: 'pipe' },
          ).toString(),
        ) as ComposeFile;
      const home = testKit.tempFolder({}).path;
      const ours = path.join(home, 'compose.yaml');
      fs.writeFileSync(ours, devComposeText(devComposeOf(loadDevCatalog(undefined, home))));
      const mine = configOf(ours);
      const theirs = configOf(leyyoCompose);
      assert.equal(mine.name, theirs.name);
      testMatch.same(mine.networks, theirs.networks);
      for (const [name, service] of Object.entries(mine.services)) {
        testMatch.same({ [name]: service }, { [name]: theirs.services[name] });
      }
      for (const [name, volume] of Object.entries(mine.volumes)) {
        testMatch.same({ [name]: volume }, { [name]: theirs.volumes[name] });
      }
    },
  );
});

describe('the .env of the service', () => {
  test('[cli-t134] comments, order and the developer values stay; missing keys are added, empty ones filled', () => {
    const text = '# mine\nPORT=8041\n\nSQL_POSTGRES_HOST=db.local\nSQL_POSTGRES_USER=\n';
    const merged = mergeEnv(text, [
      {
        title: 'ly-postgres (@leyyo/sql-postgres)',
        values: {
          SQL_POSTGRES_HOST: '127.0.0.1',
          SQL_POSTGRES_USER: 'leyyo',
          SQL_POSTGRES_PASSWORD: 'Foobar123!!',
        },
      },
      {
        title: 'ly-postgres (@leyyo/queue-pgboss)',
        values: { SQL_POSTGRES_HOST: '127.0.0.1', QUEUE_PGBOSS_PASSWORD: 'a b' },
      },
    ]);
    assert.equal(
      merged.text,
      '# mine\nPORT=8041\n\nSQL_POSTGRES_HOST=db.local\nSQL_POSTGRES_USER=leyyo\n\n# leyyo dev: ly-postgres (@leyyo/sql-postgres)\nSQL_POSTGRES_PASSWORD=Foobar123!!\n\n# leyyo dev: ly-postgres (@leyyo/queue-pgboss)\nQUEUE_PGBOSS_PASSWORD="a b"\n',
    );
    testMatch.same(merged.added, [
      'SQL_POSTGRES_USER',
      'SQL_POSTGRES_PASSWORD',
      'QUEUE_PGBOSS_PASSWORD',
    ]);
    testMatch.same(merged.kept, ['SQL_POSTGRES_HOST']);
    // A second merge changes nothing.
    assert.equal(
      mergeEnv(merged.text, [{ title: 'x', values: { SQL_POSTGRES_USER: 'leyyo' } }]).text,
      merged.text,
    );
    assert.equal(mergeEnv('', [{ title: 'x', values: { A: '1' } }]).text, '# leyyo dev: x\nA=1\n');
  });

  test('[cli-t476] a CRLF .env: its keys are found, an empty one is filled, CRLF stays', () => {
    const merged = mergeEnv('# mine\r\nPORT=8041\r\nSQL_POSTGRES_USER=\r\n', [
      { title: 'x', values: { PORT: '8040', SQL_POSTGRES_USER: 'leyyo', A: '1' } },
    ]);
    assert.equal(
      merged.text,
      '# mine\r\nPORT=8041\r\nSQL_POSTGRES_USER=leyyo\r\n\r\n# leyyo dev: x\r\nA=1\r\n',
    );
    testMatch.same(merged.added, ['SQL_POSTGRES_USER', 'A']);
    testMatch.same(merged.kept, ['PORT']);
  });

  test('[cli-t135] leyyo dev writes the .env of the application; --no-env leaves it', async () => {
    const { root, home, envFile } = makeApp(
      { '@leyyo/cache-redis': '^2.0.0' },
      undefined,
      'CACHE_REDIS_URL=redis://other:6380\n',
    );
    const shell = new DockerShell({
      'ly-redis': 'running|leyyo-resources',
      'ly-aspire-dashboard': 'running|leyyo-resources',
    });
    const result = await dev(shell, root, options(home));
    testMatch.same(result.env?.kept, ['CACHE_REDIS_URL']);
    assert.equal(fs.readFileSync(envFile, 'utf8'), 'CACHE_REDIS_URL=redis://other:6380\n');
    const fresh = makeApp({ '@leyyo/cache-redis': '^2.0.0', '@leyyo/broker-kafka': '^2.0.0' });
    await dev(shell, fresh.root, options(fresh.home, { isEnv: false }));
    assert.ok(!fs.existsSync(fresh.envFile));
    const written = await dev(shell, fresh.root, options(fresh.home));
    testMatch.same(written.env?.added, ['BROKER_KAFKA_BROKERS', 'CACHE_REDIS_URL']);
    assert.equal(
      fs.readFileSync(fresh.envFile, 'utf8'),
      '# leyyo dev: ly-kafka (@leyyo/broker-kafka)\nBROKER_KAFKA_BROKERS=localhost:39094\n\n# leyyo dev: ly-redis (@leyyo/cache-redis)\nCACHE_REDIS_URL=redis://leyyo:Foobar123!!@127.0.0.1:36379\n',
    );
  });
});

describe('running the service', () => {
  test('[cli-t136] an application port on a host port of the catalog fails before anything runs', async () => {
    const shell = new DockerShell();
    const fromEnv = makeApp({ '@leyyo/sql-postgres': '^2.0.0' }, undefined, 'PORT=36379\n');
    assert.equal(
      await keyOf(() => dev(shell, fromEnv.root, options(fromEnv.home))),
      'leyyo.cli.dev.port-taken',
    );
    // SERVER_PORT, the key of the server's own section, counts too.
    const fromServer = makeApp(
      { '@leyyo/sql-postgres': '^2.0.0' },
      undefined,
      'SERVER_PORT=36379\n',
    );
    assert.equal(
      await keyOf(() => dev(shell, fromServer.root, options(fromServer.home))),
      'leyyo.cli.dev.port-taken',
    );
    const fromFile = makeApp({}, { appPorts: [48888] });
    assert.equal(
      await keyOf(() => dev(shell, fromFile.root, options(fromFile.home))),
      'leyyo.cli.dev.port-taken',
    );
    const twice = makeApp(
      {},
      { servers: { memcached: { ports: { '11211': 48888 } } }, add: ['memcached'] },
    );
    assert.equal(
      await keyOf(() => dev(shell, twice.root, options(twice.home))),
      'leyyo.cli.dev.port-taken',
    );
    testMatch.same(shell.runs, []);
  });

  test('[cli-t137] --dry-run reports the commands and the .env changes and runs or writes nothing', async () => {
    const { root, home, envFile } = makeApp({ '@leyyo/sql-postgres': '^2.0.0' });
    const shell = new DockerShell({ 'ly-aspire-dashboard': 'exited|leyyo-resources' });
    const result = await dev(shell, root, options(home, { isDryRun: true }));
    testMatch.same(shell.runs, []);
    assert.ok(!fs.existsSync(envFile));
    assert.ok(!fs.existsSync(composeFileOf(home)));
    testMatch.same(result.compose.commands, [
      `${composeCmd(home)} --profile postgres --profile aspire-dashboard up -d --no-recreate ly-postgres ly-aspire-dashboard`,
    ]);
    // The passwords stay in the compose file; the commands shown carry none.
    assert.ok(!result.compose.commands.some((c) => c.includes('Foobar123')));
    assert.equal(result.env?.added.length, 5);
    // Without docker a dry run still lists every step.
    const down = new DockerShell({}, false);
    const all = await dev(down, root, options(home, { isDryRun: true }));
    testMatch.same(
      all.servers.map((s) => s.state),
      ['missing', 'missing'],
    );
    assert.equal(all.compose.commands.length, 1);
  });

  test('[cli-t138] the dashboard runs and the service gets its OTLP endpoint; --no-dashboard leaves both out', async () => {
    const { root, home } = makeApp({});
    const shell = new DockerShell();
    const result = await dev(shell, root, options(home));
    assert.equal(
      shell.runs[0],
      `${composeCmd(home)} --profile aspire-dashboard up -d --no-recreate ly-aspire-dashboard`,
    );
    testMatch.same(readCompose(home).services['ly-aspire-dashboard'], {
      image: 'mcr.microsoft.com/dotnet/aspire-dashboard:13.6.5',
      container_name: 'ly-aspire-dashboard',
      profiles: ['aspire-dashboard'],
      environment: {
        DASHBOARD__FRONTEND__AUTHMODE: 'Unsecured',
        DASHBOARD__OTLP__AUTHMODE: 'Unsecured',
      },
      ports: ['48888:18888', '48889:18889', '48890:18890'],
    });
    assert.equal(result.dashboard, 'http://localhost:48888');
    assert.equal(shell.serviceEnv?.['OTEL_EXPORTER_OTLP_ENDPOINT'], 'http://localhost:48890');
    assert.equal(shell.runs.at(-1), 'npm run dev');
    const off = new DockerShell();
    const none = await dev(off, root, options(home, { isDashboard: false, isMigrate: true }));
    testMatch.same(
      off.runs.filter((r) => r.startsWith('docker ')),
      [],
    );
    assert.equal(none.dashboard, undefined);
    assert.equal(
      off.serviceEnv?.['OTEL_EXPORTER_OTLP_ENDPOINT'],
      process.env['OTEL_EXPORTER_OTLP_ENDPOINT'],
    );
    assert.equal(off.serviceEnv?.['SQL_MIGRATE_ON_START'], 'true');
  });

  test('[cli-t139] leyyo dev reads its flags', async () => {
    const { root, home, envFile } = makeApp({ '@leyyo/cache-redis': '^2.0.0' });
    const shell = new DockerShell({ 'ly-redis': 'running|leyyo-resources' });
    // The command reads ~/.leyyo/dev.json of the home folder: the test's own.
    const before = process.env['HOME'];
    process.env['HOME'] = home;
    try {
      await cli.one(['dev', '--dry-run'], root, shell);
      await cli.one(['dev', '--no-dashboard', '--no-env', '--dry-run', '-w', 'api'], root, shell);
      await cli.one(['dev', '--stop', '--dry-run'], root, shell);
    } finally {
      process.env['HOME'] = before;
    }
    testMatch.same(shell.runs, []);
    assert.ok(!fs.existsSync(envFile));
    assert.ok(cli.help('one').some((c) => c.name === 'dev' && c.short === 'd'));
  });
});
