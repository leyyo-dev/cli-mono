import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError, logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import {
  cli,
  devServices,
  serviceRunner,
  type DevProbe,
  type DevServicesOptions,
  type ServiceChild,
  type ServiceRunnerOptions,
  type ServiceSpec,
  type Shell,
} from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

const keyOf = async (fn: () => unknown): Promise<unknown> => {
  try {
    await fn();
  } catch (e) {
    return e instanceof DeveloperError ? e.params['$code'] : (e as Error).name;
  }
  return undefined;
};

const paramsOf = async (fn: () => unknown): Promise<Readonly<Record<string, unknown>>> => {
  try {
    await fn();
  } catch (e) {
    return e instanceof DeveloperError ? e.params : {};
  }
  return {};
};

/** Waits until `check` holds, up to `timeoutMs`; answers whether it held. */
const waitFor = async (
  check: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<boolean> => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return check();
};

/** A fake service process: the test writes its lines, ends it and reads the signals it got. */
class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly signals: NodeJS.Signals[] = [];

  /** `spec` is what it was started with; `onKill` says what a signal does to it. */
  constructor(
    readonly spec: ServiceSpec,
    private readonly _onKill: (child: FakeChild, signal: NodeJS.Signals) => void,
  ) {
    super();
  }

  kill(signal: NodeJS.Signals): void {
    this.signals.push(signal);
    this._onKill(this, signal);
  }

  /** Ends the process: its streams close, then it exits. */
  end(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.stdout.end();
    this.stderr.end();
    this.emit('exit', code, signal);
  }
}

/** Fake processes, signals and a terminal for the runner. */
class FakeTerminal {
  readonly children: FakeChild[] = [];
  readonly signals = new EventEmitter();
  readonly out: string[] = [];
  readonly err: string[] = [];

  /** By default a process ends on `SIGTERM` as a stopped dev script does (130). */
  constructor(
    private readonly _onKill: (child: FakeChild, signal: NodeJS.Signals) => void = (child) => {
      child.end(130);
    },
  ) {}

  options(more: ServiceRunnerOptions = {}): ServiceRunnerOptions {
    return {
      spawn: (spec): ServiceChild => {
        const child = new FakeChild(spec, this._onKill);
        this.children.push(child);
        return child;
      },
      signals: this.signals,
      out: (text) => this.out.push(text),
      err: (text) => this.err.push(text),
      isColor: false,
      ...more,
    };
  }

  child(name: string): FakeChild {
    const child = this.children.find((c) => c.spec.name === name);
    assert.ok(child, `no service ${name} was started`);
    return child;
  }
}

const spec = (name: string): ServiceSpec => ({
  name,
  command: 'npm',
  args: ['run', 'dev'],
  cwd: `/tmp/${name}`,
  env: {},
});

describe('the runner of several services (cli-22)', () => {
  test('[cli-t897] every line carries the name of its service, padded to one width; stdout and stderr stay apart; colours only when asked', async () => {
    const terminal = new FakeTerminal();
    const run = serviceRunner.run([spec('orders'), spec('web')], terminal.options());
    terminal.child('orders').stdout.write('listening on 8041\nready');
    terminal.child('web').stderr.write('warn: slow\r\n');
    terminal.child('web').stdout.write('half a ');
    terminal.child('web').stdout.write('line\n');
    terminal.child('orders').end(0);
    terminal.child('web').end(0);
    const result = await run;
    // A last line without a line break is still shown.
    testMatch.same(terminal.out.sort(), [
      'orders | listening on 8041\n',
      'orders | ready\n',
      'web    | half a line\n',
    ]);
    testMatch.same(terminal.err, ['web    | warn: slow\n']);
    testMatch.same(
      result.exits.map((e) => [e.name, e.code, e.isFailed]),
      [
        ['orders', 0, false],
        ['web', 0, false],
      ],
    );
    assert.equal(result.stoppedBy, undefined);

    const coloured = new FakeTerminal();
    const second = serviceRunner.run(
      [spec('orders'), spec('web')],
      coloured.options({ isColor: true }),
    );
    coloured.child('orders').stdout.write('a\n');
    coloured.child('web').stdout.write('b\n');
    coloured.child('orders').end(0);
    coloured.child('web').end(0);
    await second;
    testMatch.same(coloured.out.sort(), [
      '\u001b[35mweb    | \u001b[0mb\n',
      '\u001b[36morders | \u001b[0ma\n',
    ]);
  });

  test('[cli-t898] a service that fails is reported with its code and the others keep running; the run ends when all ended', async () => {
    const terminal = new FakeTerminal();
    let isDone = false;
    const run = serviceRunner.run([spec('orders'), spec('web')], terminal.options()).then((r) => {
      isDone = true;
      return r;
    });
    terminal.child('orders').end(3);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(isDone, false);
    // The other one was sent nothing and still writes.
    testMatch.same(terminal.child('web').signals, []);
    terminal.child('web').stdout.write('still here\n');
    terminal.child('web').end(0);
    const result = await run;
    testMatch.same(terminal.out, ['web    | still here\n']);
    testMatch.same(result.exits, [
      { name: 'orders', code: 3, signal: null, isFailed: true },
      { name: 'web', code: 0, signal: null, isFailed: false },
    ]);
    // A process that cannot start counts as one that failed, with 127.
    const broken = new FakeTerminal();
    const second = serviceRunner.run([spec('orders')], broken.options());
    broken.child('orders').emit('error', new TypeError('spawn npm ENOENT'));
    testMatch.same((await second).exits, [
      { name: 'orders', code: 127, signal: null, isFailed: true },
    ]);
  });

  test('[cli-t899] a stop signal sends SIGTERM to every service and SIGKILL to one still there after the wait; a second signal kills at once; an end after a stop is no failure', async () => {
    // web ignores SIGTERM and ends only when killed.
    const terminal = new FakeTerminal((child, signal) => {
      if (child.spec.name === 'orders' || signal === 'SIGKILL') {
        child.end(signal === 'SIGKILL' ? null : 130, signal === 'SIGKILL' ? 'SIGKILL' : null);
      }
    });
    const run = serviceRunner.run(
      [spec('orders'), spec('web')],
      terminal.options({ stopWaitMs: 40 }),
    );
    terminal.signals.emit('SIGINT');
    const result = await run;
    testMatch.same(terminal.child('orders').signals, ['SIGTERM']);
    testMatch.same(terminal.child('web').signals, ['SIGTERM', 'SIGKILL']);
    assert.equal(result.stoppedBy, 'SIGINT');
    testMatch.same(
      result.exits.map((e) => [e.name, e.code, e.signal, e.isFailed]),
      [
        ['orders', 130, null, false],
        ['web', null, 'SIGKILL', false],
      ],
    );
    // The listeners are gone with the run.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      assert.equal(terminal.signals.listenerCount(signal), 0);
    }

    const impatient = new FakeTerminal((child, signal) => {
      if (signal === 'SIGKILL') {
        child.end(null, 'SIGKILL');
      }
    });
    const second = serviceRunner.run([spec('web')], impatient.options({ stopWaitMs: 60_000 }));
    impatient.signals.emit('SIGTERM');
    impatient.signals.emit('SIGINT');
    const stopped = await second;
    testMatch.same(impatient.child('web').signals, ['SIGTERM', 'SIGKILL']);
    assert.equal(stopped.stoppedBy, 'SIGTERM');
  });

  test(
    '[cli-t907] real processes: each leads a group of its own, a stop reaches the process it started too, and the exit codes are theirs',
    { timeout: 30_000 },
    async () => {
      const dir = testKit.tempFolder({
        // A server started by a shell that stays, as a dev script starts one.
        'server.cjs': `require('node:fs').writeFileSync(require('node:path').join(__dirname, 'pid'), String(process.pid));
console.log('up');
setInterval(() => undefined, 1000);
`,
      }).path;
      const signals = new EventEmitter();
      const out: string[] = [];
      const env = { ...process.env };
      const run = serviceRunner.run(
        [
          { name: 'server', command: 'sh', args: ['-c', 'node server.cjs && true'], cwd: dir, env },
          { name: 'job', command: 'sh', args: ['-c', 'echo done; exit 4'], cwd: dir, env },
        ],
        { signals, out: (text) => out.push(text), err: () => undefined, isColor: false },
      );
      const pidFile = path.join(dir, 'pid');
      assert.ok(await waitFor(() => out.includes('server | up\n') && fs.existsSync(pidFile)));
      assert.ok(await waitFor(() => out.includes('job    | done\n')));
      const server = Number(fs.readFileSync(pidFile, 'utf8'));
      const isAlive = (): boolean => {
        try {
          process.kill(server, 0);
          return true;
        } catch {
          return false;
        }
      };
      assert.ok(isAlive());
      signals.emit('SIGTERM');
      const result = await run;
      assert.ok(await waitFor(() => !isAlive()), 'the server outlived the stop');
      testMatch.like(result.exits[0], { name: 'job', code: 4, isFailed: true });
      testMatch.like(result.exits[1], { name: 'server', isFailed: false });
      assert.equal(result.stoppedBy, 'SIGTERM');
    },
  );
});

/** A fake docker: containers by name with their state; it records what ran. */
class DockerShell implements Shell {
  readonly runs: string[] = [];

  constructor(readonly states: Record<string, string> = {}) {}

  capture(command: string, args: readonly string[]): string {
    assert.equal(command, 'docker');
    const [verb] = args;
    if (verb === 'version') {
      return '29.0.0';
    }
    if (verb === 'compose') {
      return '5.6.1';
    }
    if (verb === 'ps') {
      const filter = args.find((a) => a.startsWith('name=')) ?? '';
      return this.states[filter.slice('name=^'.length, -1)] ?? '';
    }
    return verb === 'inspect' ? 'healthy' : 'ok';
  }

  run(command: string, args: readonly string[]): void {
    this.runs.push([command, ...args].join(' '));
  }
}

/** A probe whose ports are open; it never waits. */
class FakeProbe implements DevProbe {
  isOpen(): Promise<boolean> {
    return Promise.resolve(true);
  }
  sleep(): Promise<void> {
    return Promise.resolve();
  }
}

/** One application of a test monorepo. */
interface AppSeed {
  readonly dependencies?: Record<string, string>;
  readonly leyyoDev?: unknown;
  readonly env?: string;
  readonly scripts?: Record<string, string>;
  /** Its sources, by their path under `src`. */
  readonly sources?: Record<string, string>;
  /** Its package name; `@acme/<folder>` without it. */
  readonly name?: string;
}

/** A monorepo with the applications given (by folder, under `apps/`) and a home folder. */
function makeMono(apps: Readonly<Record<string, AppSeed>>): {
  root: string;
  home: string;
  dirOf: (folder: string) => string;
} {
  const files: Record<string, string> = {
    'home/.keep': '',
    'mono/package.json': JSON.stringify({
      name: 'acme-mono',
      private: true,
      keywords: ['x-monorepo'],
      workspaces: Object.keys(apps).map((folder) => `apps/${folder}`),
    }),
  };
  for (const [folder, seed] of Object.entries(apps)) {
    const dir = `mono/apps/${folder}`;
    files[`${dir}/package.json`] = JSON.stringify({
      name: seed.name ?? `@acme/${path.basename(folder)}`,
      keywords: ['x-bare-app', 'x-mr-child'],
      scripts: seed.scripts ?? { dev: 'tsx watch src/main.ts' },
      dependencies: seed.dependencies ?? {},
      ...(seed.leyyoDev === undefined ? {} : { leyyo: { dev: seed.leyyoDev } }),
    });
    if (seed.env !== undefined) {
      files[`${dir}/.env`] = seed.env;
    }
    for (const [file, text] of Object.entries(seed.sources ?? {})) {
      files[`${dir}/src/${file}`] = text;
    }
  }
  const base = testKit.tempFolder(files).path;
  const root = path.join(base, 'mono');
  return { root, home: path.join(base, 'home'), dirOf: (f) => path.join(root, 'apps', f) };
}

/** The contract `OrderApi`, as a shared file of the two sides. */
const ORDER_API = `
import { Get, HttpApi } from '@leyyo/common-http';
import { contract } from '@leyyo/core';
@HttpApi('/orders')
export class OrderApi {
  @Get()
  list(): Promise<string[]> {
    return contract();
  }
}
`;

/** A service that serves `OrderApi`. */
const SERVES_ORDERS = {
  'order.api.ts': ORDER_API,
  'order.controller.ts': `
import { Controller } from '@leyyo/server';
import { OrderApi } from './order.api.ts';
@Controller()
export class OrderController extends OrderApi {}
`,
};

/** A service whose remote calls `OrderApi` at the address of `ORDER_REMOTE_BASE_URL`. */
const CALLS_ORDERS = {
  'order.api.ts': ORDER_API,
  'order-remote.config.ts': `
import { Config, Field } from '@leyyo/core';
@Config('acme.web', { prefix: 'ORDER_REMOTE' })
export class OrderRemoteConfig {
  @Field('leyyo.core.PlainText')
  baseUrl!: string;
}
`,
  'order.remote.ts': `
import { config } from '@leyyo/core';
import { Remote, remoteContract } from '@leyyo/http';
import { OrderRemoteConfig } from './order-remote.config.ts';
import { OrderApi } from './order.api.ts';
@Remote({ baseUrl: () => config.get(OrderRemoteConfig).baseUrl, timeoutMs: 5000 })
export class OrderRemote extends remoteContract.of(OrderApi) {}
`,
};

/** The config section of an application of `leyyo new`: `PRJ_PORT`, 3000 without it. */
const PRJ_CONFIG = {
  'config/prj.config.ts': `
import { Alias, Config, Field } from '@leyyo/core';
@Config('acme.app', { prefix: 'PRJ' })
export class PrjConfig {
  @Field('leyyo.core.Integer')
  @Alias('PORT')
  port = 3000;
}
`,
};

const optionsOf = (
  home: string,
  terminal: FakeTerminal,
  more: DevServicesOptions = {},
): DevServicesOptions => ({
  home,
  probe: new FakeProbe(),
  runner: terminal.options(),
  ...more,
});

/** Runs the services until all were started, then ends them with 0. */
async function ran(
  shell: Shell,
  root: string,
  options: DevServicesOptions,
  terminal: FakeTerminal,
  count: number,
): ReturnType<typeof devServices.run> {
  const run = devServices.run(shell, root, options);
  let failure: unknown;
  run.catch((e: unknown) => {
    failure = e;
  });
  await waitFor(() => terminal.children.length === count || failure !== undefined);
  for (const child of terminal.children) {
    child.end(0);
  }
  return run;
}

describe('leyyo dev of several services (cli-22)', () => {
  test('[cli-t900] every application of the monorepo runs; a server several need is made ready once, each .env gets the keys of its own drivers', async () => {
    const { root, home, dirOf } = makeMono({
      orders: { dependencies: { '@leyyo/sql-postgres': '^2.0.0' }, env: 'PORT=8041\n' },
      web: {
        dependencies: { '@leyyo/sql-postgres': '^2.0.0', '@leyyo/cache-redis': '^2.0.0' },
        env: 'PORT=8042\n',
      },
    });
    const shell = new DockerShell();
    const terminal = new FakeTerminal();
    const result = await ran(shell, root, optionsOf(home, terminal), terminal, 2);
    const compose = `docker compose -p leyyo-resources -f ${path.join(home, '.leyyo/dev/compose.yaml')}`;
    // postgres and the dashboard with the first service; only redis is left for the second.
    testMatch.same(shell.runs, [
      `${compose} --profile postgres --profile aspire-dashboard up -d --no-recreate ly-postgres ly-aspire-dashboard`,
      `${compose} --profile redis up -d --no-recreate ly-redis`,
    ]);
    testMatch.same(
      result.services.map((s) => [s.name, s.port, s.url]),
      [
        ['orders', 8041, 'http://127.0.0.1:8041'],
        ['web', 8042, 'http://127.0.0.1:8042'],
      ],
    );
    const ordersEnv = fs.readFileSync(path.join(dirOf('orders'), '.env'), 'utf8');
    const webEnv = fs.readFileSync(path.join(dirOf('web'), '.env'), 'utf8');
    assert.ok(ordersEnv.includes('SQL_POSTGRES_') && !ordersEnv.includes('CACHE_REDIS_'));
    assert.ok(webEnv.includes('SQL_POSTGRES_') && webEnv.includes('CACHE_REDIS_'));
    // Each runs its own dev script in its folder, with the OTLP endpoint of the dashboard.
    testMatch.same(
      terminal.children.map((c) => [c.spec.name, c.spec.command, ...c.spec.args, c.spec.cwd]),
      [
        ['orders', 'npm', 'run', 'dev', dirOf('orders')],
        ['web', 'npm', 'run', 'dev', dirOf('web')],
      ],
    );
    for (const child of terminal.children) {
      assert.equal(child.spec.env['OTEL_EXPORTER_OTLP_ENDPOINT'], 'http://localhost:48890');
    }
    testMatch.same(result.failed, []);
    testMatch.same(
      result.exits.map((e) => e.name),
      ['orders', 'web'],
    );
  });

  test('[cli-t901] two services on one port stop the command before anything starts, naming both; the port of a service is the one of its .env, else the default of its config section', async () => {
    const shell = new DockerShell();
    const same = makeMono({
      orders: { dependencies: { '@leyyo/sql-postgres': '^2.0.0' }, env: 'PORT=8041\n' },
      web: { env: 'SERVER_PORT=8041\n' },
    });
    const terminal = new FakeTerminal();
    const run = (): Promise<unknown> =>
      devServices.run(shell, same.root, optionsOf(same.home, terminal));
    assert.equal(await keyOf(run), 'leyyo.cli.dev.port-shared');
    testMatch.like(await paramsOf(run), { port: 8041, services: ['orders', 'web'] });
    testMatch.same(shell.runs, []);
    testMatch.same(terminal.children, []);
    assert.ok(!fs.existsSync(path.join(same.home, '.leyyo/dev/compose.yaml')));

    // Neither names a port: both would listen on the 3000 of their config section.
    const unset = makeMono({ orders: { sources: PRJ_CONFIG }, web: { sources: PRJ_CONFIG } });
    const failed = await paramsOf(() =>
      devServices.run(shell, unset.root, optionsOf(unset.home, terminal)),
    );
    testMatch.like(failed, { $code: 'leyyo.cli.dev.port-shared', port: 3000 });

    // PRJ_PORT of the .env first; the default of the section; 8040 without a section.
    const mixed = makeMono({
      orders: { sources: PRJ_CONFIG, env: 'PRJ_PORT=8041\nPORT=9999\n' },
      web: { sources: PRJ_CONFIG },
      jobs: {},
    });
    const dry = await devServices.run(
      shell,
      mixed.root,
      optionsOf(mixed.home, terminal, { isDryRun: true }),
    );
    testMatch.same(
      dry.services.map((s) => [s.name, s.port]),
      [
        ['orders', 8041],
        ['web', 3000],
        ['jobs', 8040],
      ],
    );
    // A service on a host port of the catalog fails as it does alone.
    const taken = makeMono({ orders: { env: 'PORT=36379\n' }, web: { env: 'PORT=8042\n' } });
    assert.equal(
      await keyOf(() => devServices.run(shell, taken.root, optionsOf(taken.home, terminal))),
      'leyyo.cli.dev.port-taken',
    );
  });

  test('[cli-t902] a service whose remote calls the contract another serves gets its URL in the variable the remote reads, in the environment of its process; its .env is not touched and a value set there stays', async () => {
    const { root, home, dirOf } = makeMono({
      orders: { sources: SERVES_ORDERS, env: 'PORT=8041\n' },
      web: { sources: CALLS_ORDERS, env: 'PORT=8042\n' },
    });
    const shell = new DockerShell();
    const terminal = new FakeTerminal();
    const result = await ran(
      shell,
      root,
      optionsOf(home, terminal, { isDashboard: false }),
      terminal,
      2,
    );
    testMatch.same(result.services[1]?.addresses, {
      ORDER_REMOTE_BASE_URL: 'http://127.0.0.1:8041',
    });
    testMatch.same(result.services[0]?.addresses, {});
    assert.equal(terminal.child('web').spec.env['ORDER_REMOTE_BASE_URL'], 'http://127.0.0.1:8041');
    assert.equal(terminal.child('orders').spec.env['ORDER_REMOTE_BASE_URL'], undefined);
    assert.equal(fs.readFileSync(path.join(dirOf('web'), '.env'), 'utf8'), 'PORT=8042\n');

    // The developer points web at another orders service: left as it is, and reported.
    const pinned = makeMono({
      orders: { sources: SERVES_ORDERS, env: 'PORT=8041\n' },
      web: {
        sources: CALLS_ORDERS,
        env: 'PORT=8042\nORDER_REMOTE_BASE_URL=https://orders.staging.example\n',
      },
    });
    const kept = await devServices.run(
      shell,
      pinned.root,
      optionsOf(pinned.home, terminal, { isDryRun: true, isDashboard: false }),
    );
    testMatch.same(kept.services[1]?.addresses, {});
    testMatch.same(kept.services[1]?.keptAddresses, ['ORDER_REMOTE_BASE_URL']);
  });

  test('[cli-t903] calls of leyyo.dev names a called service the remotes do not show; two services that serve one contract give no address until calls picks one', async () => {
    const shell = new DockerShell();
    const terminal = new FakeTerminal();
    const dry = (mono: { root: string; home: string }): ReturnType<typeof devServices.run> =>
      devServices.run(
        shell,
        mono.root,
        optionsOf(mono.home, terminal, { isDryRun: true, isDashboard: false }),
      );
    const explicit = makeMono({
      orders: { env: 'PORT=8041\n' },
      web: {
        env: 'PORT=8042\n',
        leyyoDev: { calls: { ORDERS_URL: 'orders', BILLING_URL: '@acme/billing' } },
      },
    });
    // billing is not part of the run: nothing is given for it.
    testMatch.same((await dry(explicit)).services[1]?.addresses, {
      ORDERS_URL: 'http://127.0.0.1:8041',
    });

    const twice = {
      orders: { sources: SERVES_ORDERS, env: 'PORT=8041\n' },
      'orders-v2': { sources: SERVES_ORDERS, env: 'PORT=8043\n' },
    };
    const unclear = makeMono({ ...twice, web: { sources: CALLS_ORDERS, env: 'PORT=8042\n' } });
    testMatch.same((await dry(unclear)).services[2]?.addresses, {});
    const picked = makeMono({
      ...twice,
      web: {
        sources: CALLS_ORDERS,
        env: 'PORT=8042\n',
        leyyoDev: { calls: { ORDER_REMOTE_BASE_URL: 'orders-v2' } },
      },
    });
    testMatch.same((await dry(picked)).services[2]?.addresses, {
      ORDER_REMOTE_BASE_URL: 'http://127.0.0.1:8043',
    });
    assert.equal(
      await keyOf(() =>
        dry(makeMono({ orders: {}, web: { env: 'PORT=1\n', leyyoDev: { calls: [] } } })),
      ),
      'leyyo.cli.dev.bad-overrides',
    );
  });

  test('[cli-t904] names pick the services; an unknown name, a service without a dev script and two that set one server differently fail before anything starts; --stop stops the containers of all', async () => {
    const seeds = {
      orders: { dependencies: { '@leyyo/sql-postgres': '^2.0.0' }, env: 'PORT=8041\n' },
      web: { dependencies: { '@leyyo/cache-redis': '^2.0.0' }, env: 'PORT=8042\n' },
      jobs: { env: 'PORT=8041\n', scripts: { build: 'tsc' } },
    };
    const { root, home } = makeMono(seeds);
    const shell = new DockerShell({
      'ly-postgres': 'running|leyyo-resources',
      'ly-redis': 'running|leyyo-resources',
    });
    const terminal = new FakeTerminal();
    const options = (more: DevServicesOptions): DevServicesOptions =>
      optionsOf(home, terminal, { isDashboard: false, ...more });
    // jobs, which has no dev script and shares a port, is not part of the run.
    const result = await ran(
      shell,
      root,
      options({ names: ['web', '@acme/orders', 'web'] }),
      terminal,
      2,
    );
    testMatch.same(
      result.services.map((s) => s.name),
      ['web', 'orders'],
    );
    testMatch.same(shell.runs, []);
    assert.equal(
      await keyOf(() => devServices.run(shell, root, options({ names: ['web', 'nope'] }))),
      'leyyo.cli.start.no-app',
    );
    assert.equal(
      await keyOf(() => devServices.run(shell, root, options({}))),
      'leyyo.cli.start.no-script',
    );
    const stopped = await devServices.run(
      shell,
      root,
      options({ names: ['orders', 'web'], isStop: true }),
    );
    const compose = `docker compose -p leyyo-resources -f ${path.join(home, '.leyyo/dev/compose.yaml')}`;
    testMatch.same(shell.runs, [
      `${compose} --profile postgres stop ly-postgres`,
      `${compose} --profile redis stop ly-redis`,
    ]);
    testMatch.same(stopped.exits, []);
    assert.equal(terminal.children.length, 2);

    const differs = makeMono({
      orders: {
        dependencies: { '@leyyo/sql-postgres': '^2.0.0' },
        env: 'PORT=8041\n',
        leyyoDev: { servers: { postgres: { ports: { '5432': 35433 } } } },
      },
      web: { dependencies: { '@leyyo/sql-postgres': '^2.0.0' }, env: 'PORT=8042\n' },
    });
    const other = new DockerShell();
    assert.equal(
      await keyOf(() => devServices.run(other, differs.root, optionsOf(differs.home, terminal))),
      'leyyo.cli.dev.server-differs',
    );
    testMatch.same(other.runs, []);
  });

  test(
    '[cli-t905] the command: at the root of a monorepo it runs every application, in the folder of one or with one name that one alone; it fails when a service failed (real npm processes)',
    { timeout: 60_000 },
    async () => {
      const marker = (name: string): string =>
        `node -e "require('node:fs').writeFileSync('ran-${name}', String(process.env.ORDERS_URL))"`;
      const { root, home, dirOf } = makeMono({
        orders: { env: 'PORT=8041\n', scripts: { dev: marker('orders') } },
        web: {
          env: 'PORT=8042\n',
          scripts: { dev: marker('web') },
          leyyoDev: { calls: { ORDERS_URL: 'orders' } },
        },
      });
      const shell = new DockerShell();
      const before = process.env['HOME'];
      process.env['HOME'] = home;
      try {
        // Both, by their real dev scripts.
        await cli.one(['dev', '--no-dashboard'], root, shell);
        assert.equal(
          fs.readFileSync(path.join(dirOf('orders'), 'ran-orders'), 'utf8'),
          'undefined',
        );
        assert.equal(
          fs.readFileSync(path.join(dirOf('web'), 'ran-web'), 'utf8'),
          'http://127.0.0.1:8041',
        );
        testMatch.same(shell.runs, []);
        // One name, -w, or the folder of one: that one alone, through the shell as before.
        await cli.one(['dev', 'web', '--no-dashboard'], root, shell);
        await cli.one(['dev', '--no-dashboard', '-w', 'orders'], root, shell);
        await cli.one(['dev', '--no-dashboard'], dirOf('web'), shell);
        testMatch.same(shell.runs, ['npm run dev', 'npm run dev', 'npm run dev']);
        await cli.one(['dev', 'orders', 'web', '--dry-run'], root, shell);
        await cli.one(['dev', '--stop'], root, shell);
        testMatch.same(shell.runs.length, 3);

        // One of the two fails: the other still runs to its end, then the command fails.
        fs.rmSync(path.join(dirOf('web'), 'ran-web'));
        const json = path.join(dirOf('orders'), 'package.json');
        fs.writeFileSync(
          json,
          fs.readFileSync(json, 'utf8').replace(/"dev":"[^}]*"\}/, '"dev":"exit 3"}'),
        );
        assert.equal(
          await keyOf(() => cli.one(['dev', '--no-dashboard'], root, shell)),
          'CliCommandError',
        );
        assert.ok(fs.existsSync(path.join(dirOf('web'), 'ran-web')));
      } finally {
        process.env['HOME'] = before;
      }
    },
  );
});
