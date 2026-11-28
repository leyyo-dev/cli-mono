import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError, logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import {
  cli,
  dev,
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

/** A fake docker: containers by name with their state, images and networks it has. */
class DockerShell implements Shell {
  /** The `docker` and `npm` commands run, as text. */
  readonly runs: string[] = [];
  /** The `docker exec` commands asked. */
  readonly execs: string[] = [];
  /** The environment the service was started with. */
  serviceEnv: NodeJS.ProcessEnv | undefined;

  constructor(
    readonly states: Record<string, string> = {},
    readonly images: Set<string> = new Set(),
    readonly networks: Set<string> = new Set(['ly']),
    readonly isUp = true,
    readonly failExec: (line: string) => boolean = () => false,
  ) {}

  capture(command: string, args: readonly string[]): string {
    assert.equal(command, 'docker');
    const [verb, sub] = args;
    if (!this.isUp) {
      throw new Error('Cannot connect to the Docker daemon');
    }
    if (verb === 'version') {
      return '29.0.0';
    }
    if (verb === 'ps') {
      const filter = args.find((a) => a.startsWith('name=')) ?? '';
      return this.states[filter.slice('name=^'.length, -1)] ?? '';
    }
    if (verb === 'image' && this.images.has(args.at(-1) ?? '')) {
      return 'sha256:1';
    }
    if (verb === 'network' && sub === 'inspect' && this.networks.has(args[2] ?? '')) {
      return '[]';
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
  }

  /** The docker commands run, without their long tail (the first `count` words). */
  docker(count = 3): string[] {
    return this.runs
      .filter((r) => r.startsWith('docker '))
      .map((r) => r.split(' ').slice(0, count).join(' '));
  }
}

/** A probe whose ports are open (or closed); it never waits. */
class FakeProbe implements DevProbe {
  sleeps = 0;
  constructor(private readonly _isOpen = true) {}
  isOpen(): Promise<boolean> {
    return Promise.resolve(this._isOpen);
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
    const shell = new DockerShell({}, new Set(['postgres:16-alpine']));
    await dev(shell, root, options(home, { isDashboard: false }));
    const run = shell.runs.find((r) => r.startsWith('docker run')) ?? '';
    assert.ok(run.includes('-p 5433:5432'), run);
    assert.ok(run.includes(`-v ${path.join(home, 'data/ly-postgres')}:/var/lib/postgresql/data`));
    assert.ok(run.includes('POSTGRES_PASSWORD=secret'));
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
  test('[cli-t130] a missing image is pulled and run; a missing container is run; the network is made', async () => {
    const { root, home } = makeApp({
      '@leyyo/sql-postgres': '^2.0.0',
      '@leyyo/cache-redis': '^2.0.0',
    });
    const shell = new DockerShell({}, new Set(['redis:8']), new Set());
    await dev(shell, root, options(home, { isDashboard: false }));
    testMatch.same(shell.docker(), [
      'docker network create',
      'docker run -d',
      'docker pull postgres:16-alpine',
      'docker run -d',
    ]);
    const redis = shell.runs.find((r) => r.includes('--name ly-redis')) ?? '';
    assert.equal(
      redis,
      'docker run -d --name ly-redis --network ly -p 36379:6379 -v ly-redis-data:/data redis:8 redis-server --appendonly yes --requirepass Foobar123!! --user leyyo on >Foobar123!! ~* &* +@all',
    );
    const postgres = shell.runs.find((r) => r.includes('--name ly-postgres')) ?? '';
    assert.ok(
      postgres.includes(
        '-v ly-postgres-data:/var/lib/postgresql/data -e POSTGRES_USER=leyyo -e POSTGRES_PASSWORD=Foobar123!! -e POSTGRES_DB=leyyo_test postgres:16-alpine',
      ),
    );
    assert.ok(!postgres.includes('--network'));
  });

  test('[cli-t131] a stopped container is started, a paused one unpaused, a running one used; none is stopped or removed', async () => {
    const { root, home } = makeApp({
      '@leyyo/sql-postgres': '^2.0.0',
      '@leyyo/cache-redis': '^2.0.0',
      '@leyyo/broker-kafka': '^2.0.0',
    });
    const shell = new DockerShell({
      'ly-postgres': 'exited',
      'ly-redis': 'running',
      'ly-kafka': 'paused',
      'ly-aspire-dashboard': 'running',
    });
    const result = await dev(shell, root, options(home));
    testMatch.same(
      result.servers.map((s) => `${s.container} ${s.state}`),
      ['ly-kafka paused', 'ly-redis running', 'ly-postgres stopped', 'ly-aspire-dashboard running'],
    );
    testMatch.same(shell.docker(), ['docker unpause ly-kafka', 'docker start ly-postgres']);
    assert.ok(!shell.runs.some((r) => /^docker (stop|rm|kill|restart)/.test(r)));
    // A running container is set up already: its setup steps never run again.
    assert.ok(!shell.execs.some((e) => e.includes('rs.initiate')));
  });

  test('[cli-t132] an amd64 image gets --platform; a new container runs its setup once, a failed step only warns', async () => {
    const { root, home } = makeApp({
      '@leyyo/sql-mssql': '^2.0.0',
      '@leyyo/document-mongodb': '^2.0.0',
    });
    const shell = new DockerShell({}, new Set(), new Set(['ly']), true, (line) =>
      line.includes('rs.initiate'),
    );
    await dev(shell, root, options(home, { isDashboard: false }));
    testMatch.same(shell.docker(4), [
      'docker pull mongo:8',
      'docker run -d --name',
      'docker pull --platform linux/amd64',
      'docker run -d --name',
    ]);
    assert.ok(
      shell.runs.some((r) => r.startsWith('docker run -d --name ly-mssql --platform linux/amd64')),
    );
    assert.ok(shell.execs.some((e) => e.includes('CREATE DATABASE leyyo_test')));
    assert.ok(shell.execs.some((e) => e.includes('rs.initiate')));
    // Started all the same: the failed setup step was a warning.
    assert.ok(shell.runs.includes('npm run dev'));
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
    const down = new DockerShell({}, new Set(), new Set(), false);
    assert.equal(await keyOf(() => dev(down, root, options(home))), 'leyyo.cli.dev.no-docker');
    testMatch.same(down.runs, []);
  });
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
    const shell = new DockerShell({ 'ly-redis': 'running', 'ly-aspire-dashboard': 'running' });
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
    // PRJ_PORT of the PrjConfig of leyyo new counts too.
    const fromPrj = makeApp({ '@leyyo/sql-postgres': '^2.0.0' }, undefined, 'PRJ_PORT=36379\n');
    assert.equal(
      await keyOf(() => dev(shell, fromPrj.root, options(fromPrj.home))),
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

  test('[cli-t137] --dry-run reports the commands and the .env changes and runs nothing', async () => {
    const { root, home, envFile } = makeApp({ '@leyyo/sql-postgres': '^2.0.0' });
    const shell = new DockerShell({ 'ly-aspire-dashboard': 'exited' });
    const result = await dev(shell, root, options(home, { isDryRun: true }));
    testMatch.same(shell.runs, []);
    assert.ok(!fs.existsSync(envFile));
    testMatch.same(
      result.servers.map((s) => s.commands.map((c) => c.split(' ').slice(0, 2).join(' '))),
      [['docker pull', 'docker run'], ['docker start']],
    );
    // The password is hidden in the commands shown.
    const run = result.servers[0]?.commands[1] ?? '';
    assert.ok(run.includes("'POSTGRES_PASSWORD=***'") && !run.includes('Foobar123'), run);
    assert.equal(result.env?.added.length, 5);
    // Without docker a dry run still lists every step.
    const down = new DockerShell({}, new Set(), new Set(), false);
    const all = await dev(down, root, options(home, { isDryRun: true }));
    testMatch.same(
      all.servers.map((s) => s.state),
      ['missing', 'missing'],
    );
  });

  test('[cli-t138] the dashboard runs and the service gets its OTLP endpoint; --no-dashboard leaves both out', async () => {
    const { root, home } = makeApp({});
    const shell = new DockerShell(
      {},
      new Set(['mcr.microsoft.com/dotnet/aspire-dashboard:13.6.5']),
    );
    const result = await dev(shell, root, options(home));
    assert.equal(
      shell.runs[0],
      'docker run -d --name ly-aspire-dashboard -p 48888:18888 -p 48889:18889 -p 48890:18890 -e DASHBOARD__FRONTEND__AUTHMODE=Unsecured -e DASHBOARD__OTLP__AUTHMODE=Unsecured mcr.microsoft.com/dotnet/aspire-dashboard:13.6.5',
    );
    assert.equal(result.dashboard, 'http://localhost:48888');
    assert.equal(shell.serviceEnv?.['OTEL_EXPORTER_OTLP_ENDPOINT'], 'http://localhost:48890');
    assert.equal(shell.runs.at(-1), 'npm run dev');
    const off = new DockerShell();
    const none = await dev(off, root, options(home, { isDashboard: false, isMigrate: true }));
    testMatch.same(off.docker(), []);
    assert.equal(none.dashboard, undefined);
    assert.equal(
      off.serviceEnv?.['OTEL_EXPORTER_OTLP_ENDPOINT'],
      process.env['OTEL_EXPORTER_OTLP_ENDPOINT'],
    );
    assert.equal(off.serviceEnv?.['SQL_MIGRATE_ON_START'], 'true');
  });

  test('[cli-t139] leyyo dev reads its flags', async () => {
    const { root, home, envFile } = makeApp({ '@leyyo/cache-redis': '^2.0.0' });
    const shell = new DockerShell({ 'ly-redis': 'running' });
    // The command reads ~/.leyyo/dev.json of the home folder: the test's own.
    const before = process.env['HOME'];
    process.env['HOME'] = home;
    try {
      await cli.one(['dev', '--dry-run'], root, shell);
      await cli.one(['dev', '--no-dashboard', '--no-env', '--dry-run', '-w', 'api'], root, shell);
    } finally {
      process.env['HOME'] = before;
    }
    testMatch.same(shell.runs, []);
    assert.ok(!fs.existsSync(envFile));
    assert.ok('dev' in cli.help('one'));
  });
});
