import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError, logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import {
  cli,
  devServices,
  serviceOrder,
  serviceRunner,
  type DevProbe,
  type DevServicesOptions,
  nodeProbe,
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
  hasStarted(): Promise<boolean> {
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

  test('[cli-t941] a remote that calls the contract of another package finds the service that defines it, by the reference; a namesake contract of a third service is another contract', async () => {
    const shell = new DockerShell();
    const terminal = new FakeTerminal();
    // web imports the contract from the package of the orders service; billing keeps a contract
    // of its own under the same name.
    const remote = CALLS_ORDERS['order.remote.ts'].replace('./order.api.ts', '@acme/orders');
    const { 'order.api.ts': _api, ...calls } = CALLS_ORDERS;
    assert.ok(_api.length > 0 && remote.includes("from '@acme/orders'"));
    const mono = makeMono({
      billing: { sources: SERVES_ORDERS, env: 'PORT=8043\n' },
      orders: { sources: SERVES_ORDERS, env: 'PORT=8041\n' },
      web: { sources: { ...calls, 'order.remote.ts': remote }, env: 'PORT=8042\n' },
    });
    const result = await devServices.run(
      shell,
      mono.root,
      optionsOf(mono.home, terminal, { isDryRun: true, isDashboard: false }),
    );
    testMatch.same(result.services[2]?.addresses, {
      ORDER_REMOTE_BASE_URL: 'http://127.0.0.1:8041',
    });
  });

  test('[cli-t989] a service with two contracts of one name calls the services that serve each, by the file of its copy; two config sections of one name are told apart', async () => {
    const under = (
      folder: string,
      files: Readonly<Record<string, string>>,
    ): Record<string, string> =>
      Object.fromEntries(Object.entries(files).map(([f, text]) => [`${folder}/${f}`, text]));
    const calls = (folder: string): Record<string, string> =>
      under(
        folder,
        Object.fromEntries(
          Object.entries(CALLS_ORDERS).map(([f, text]) => [
            f,
            text.replaceAll('ORDER_REMOTE', `${folder.toUpperCase()}_REMOTE`),
          ]),
        ),
      );
    const mono = makeMono({
      billing: { sources: under('billing', SERVES_ORDERS), env: 'PORT=8043\n' },
      shipping: { sources: under('shipping', SERVES_ORDERS), env: 'PORT=8041\n' },
      web: { sources: { ...calls('billing'), ...calls('shipping') }, env: 'PORT=8042\n' },
    });
    const result = await devServices.run(
      new DockerShell(),
      mono.root,
      optionsOf(mono.home, new FakeTerminal(), { isDryRun: true, isDashboard: false }),
    );
    testMatch.same(result.services.find((s) => s.name === 'web')?.addresses, {
      BILLING_REMOTE_BASE_URL: 'http://127.0.0.1:8043',
      SHIPPING_REMOTE_BASE_URL: 'http://127.0.0.1:8041',
    });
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

/** A probe whose ports the test opens; it records what was asked and sleeps a few ms at most. */
class PortProbe implements DevProbe {
  readonly open = new Set<number>();
  readonly asked: number[] = [];

  isOpen(port: number): Promise<boolean> {
    this.asked.push(port);
    return Promise.resolve(this.open.has(port));
  }

  hasStarted(port: number, paths: readonly string[]): Promise<boolean> {
    return nodeProbe.hasStarted(port, paths);
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5)));
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The processes a service was started as, in their order. */
const startsOf = (terminal: FakeTerminal, name: string): FakeChild[] =>
  terminal.children.filter((c) => c.spec.name === name);

describe('the start order and the restarts of the runner (cli-22)', () => {
  test('[cli-t909] the order of the services: a caller after those it calls; a name outside the run and a call to itself are left out; a cycle is named as a closed path and its members wait for none of it, the others keep their order', () => {
    const plain = serviceOrder.of(
      new Map([
        ['orders', []],
        ['billing', ['orders', 'billing', 'ledger']],
        ['web', ['orders', 'billing', 'orders']],
      ]),
    );
    testMatch.same(
      [...plain.after],
      [
        ['orders', []],
        ['billing', ['orders']],
        ['web', ['orders', 'billing']],
      ],
    );
    testMatch.same(plain.cycles, []);

    // web -> orders -> billing -> web is a cycle; gateway calls web and still waits for it.
    const cyclic = serviceOrder.of(
      new Map([
        ['gateway', ['web']],
        ['web', ['orders', 'db-admin']],
        ['orders', ['billing']],
        ['billing', ['web', 'db-admin']],
        ['db-admin', []],
      ]),
    );
    testMatch.same(cyclic.cycles, [['web', 'orders', 'billing', 'web']]);
    testMatch.same(
      [...cyclic.after],
      [
        ['gateway', ['web']],
        ['web', ['db-admin']],
        ['orders', []],
        ['billing', ['db-admin']],
        ['db-admin', []],
      ],
    );
    // Two cycles are two findings.
    const two = serviceOrder.of(
      new Map([
        ['a', ['b']],
        ['b', ['a']],
        ['c', ['d', 'a']],
        ['d', ['c']],
      ]),
    );
    testMatch.same([...two.cycles].sort(), [
      ['a', 'b', 'a'],
      ['c', 'd', 'c'],
    ]);
    testMatch.same(two.after.get('c'), ['a']);
  });

  test('[cli-t910] a service with after starts only once the port of each service it waits for answers; one nobody waits for is never asked; a stop while it waits ends the run without starting it', async () => {
    const terminal = new FakeTerminal();
    const probe = new PortProbe();
    const specs: ServiceSpec[] = [
      { ...spec('web'), after: ['orders', 'billing', 'nope'], port: 8042 },
      { ...spec('orders'), port: 8041 },
      { ...spec('billing'), after: ['orders'], port: 8043 },
    ];
    const run = serviceRunner.run(specs, terminal.options({ probe, readyStepMs: 5 }));
    await pause(40);
    testMatch.same(
      terminal.children.map((c) => c.spec.name),
      ['orders'],
    );
    probe.open.add(8041);
    assert.ok(await waitFor(() => terminal.children.length === 2));
    await pause(40);
    // web still waits for billing.
    testMatch.same(
      terminal.children.map((c) => c.spec.name),
      ['orders', 'billing'],
    );
    probe.open.add(8043);
    assert.ok(await waitFor(() => terminal.children.length === 3));
    // The port of web, which nobody waits for, was never asked.
    assert.ok(!probe.asked.includes(8042));
    for (const child of terminal.children) {
      child.end(0);
    }
    const result = await run;
    testMatch.same(result.exits.map((e) => e.name).sort(), ['billing', 'orders', 'web']);
    testMatch.same(
      [result.notReady, result.notStarted, result.cycles],
      [undefined, undefined, undefined],
    );

    // Ctrl-C while web waits: orders is stopped, web is never started, the run ends.
    const second = new FakeTerminal();
    const stopped = serviceRunner.run(
      [
        { ...spec('web'), after: ['orders'] },
        { ...spec('orders'), port: 8041 },
      ],
      second.options({ probe: new PortProbe(), readyStepMs: 5 }),
    );
    await pause(30);
    second.signals.emit('SIGINT');
    const ended = await stopped;
    await pause(30);
    testMatch.same(
      second.children.map((c) => c.spec.name),
      ['orders'],
    );
    testMatch.same(ended.notStarted, ['web']);
    testMatch.same(ended.exits, [{ name: 'orders', code: 130, signal: null, isFailed: false }]);
    assert.equal(ended.stoppedBy, 'SIGINT');
    assert.equal(ended.notReady, undefined);
  });

  test('[cli-t911] a service that does not answer in time, or that ended before it did, is a warning and those that wait for it start anyway; one without a port counts as ready once started; services that wait for each other start together and the cycle is named', async () => {
    const late = new FakeTerminal();
    const probe = new PortProbe();
    const slow = serviceRunner.run(
      [
        { ...spec('web'), after: ['orders'] },
        { ...spec('orders'), port: 8041 },
      ],
      late.options({ probe, readyStepMs: 5, readyTimeoutMs: 30 }),
    );
    assert.ok(await waitFor(() => late.children.length === 2));
    assert.ok(probe.asked.length >= 2);
    for (const child of late.children) {
      child.end(0);
    }
    const result = await slow;
    testMatch.same(result.notReady, ['orders']);
    testMatch.same(
      result.exits.map((e) => e.isFailed),
      [false, false],
    );

    // orders crashes while web waits: web starts, the failure stays the one of orders.
    const crashed = new FakeTerminal();
    const second = serviceRunner.run(
      [
        { ...spec('web'), after: ['orders'] },
        { ...spec('orders'), port: 8041 },
      ],
      crashed.options({ probe: new PortProbe(), readyStepMs: 5, readyTimeoutMs: 60_000 }),
    );
    await pause(20);
    crashed.child('orders').end(1);
    assert.ok(await waitFor(() => crashed.children.length === 2));
    crashed.child('web').end(0);
    const afterCrash = await second;
    testMatch.same(afterCrash.notReady, ['orders']);
    testMatch.same(
      afterCrash.exits.map((e) => [e.name, e.isFailed]),
      [
        ['orders', true],
        ['web', false],
      ],
    );

    // No port: nothing to ask, ready as soon as it was started.
    const blind = new FakeTerminal();
    const asked = new PortProbe();
    const third = serviceRunner.run(
      [{ ...spec('web'), after: ['orders'] }, spec('orders')],
      blind.options({ probe: asked }),
    );
    assert.ok(await waitFor(() => blind.children.length === 2));
    testMatch.same(asked.asked, []);
    blind.child('orders').end(0);
    blind.child('web').end(0);
    assert.equal((await third).notReady, undefined);

    // A cycle: both start at once, no port is waited for.
    const cyclic = new FakeTerminal();
    const fourth = serviceRunner.run(
      [
        { ...spec('web'), after: ['orders'], port: 8042 },
        { ...spec('orders'), after: ['web'], port: 8041 },
      ],
      cyclic.options({ probe: new PortProbe() }),
    );
    testMatch.same(
      cyclic.children.map((c) => c.spec.name),
      ['web', 'orders'],
    );
    cyclic.child('orders').end(0);
    cyclic.child('web').end(0);
    testMatch.same((await fourth).cycles, [['web', 'orders', 'web']]);
  });

  test('[cli-t912] with isRestart a service that failed is started again, each wait twice the one before up to the longest; one that ended with 0 or could not be started is not; the last end counts and carries the restarts', async () => {
    const terminal = new FakeTerminal();
    const run = serviceRunner.run(
      [spec('orders'), spec('web'), spec('jobs')],
      terminal.options({ isRestart: true, restartBaseMs: 40, restartMaxMs: 100 }),
    );
    terminal.child('web').end(0);
    terminal.child('jobs').emit('error', new TypeError('spawn npm ENOENT'));
    // 40 ms, 80 ms, then 100 ms (160 without the limit).
    const waits: number[] = [];
    for (const count of [1, 2, 3]) {
      const endedAt = Date.now();
      startsOf(terminal, 'orders')[count - 1]?.end(3);
      assert.ok(await waitFor(() => startsOf(terminal, 'orders').length === count + 1));
      waits.push(Date.now() - endedAt);
    }
    assert.ok((waits[0] ?? 0) >= 38, `first wait ${String(waits[0])}`);
    assert.ok((waits[1] ?? 0) >= 78, `second wait ${String(waits[1])}`);
    assert.ok((waits[2] ?? 0) >= 98, `third wait ${String(waits[2])}`);
    // Only orders was started again.
    assert.equal(startsOf(terminal, 'web').length, 1);
    assert.equal(startsOf(terminal, 'jobs').length, 1);
    startsOf(terminal, 'orders')[3]?.end(0);
    const result = await run;
    // jobs, whose pipes stay open, is given its time to hand over its last lines.
    testMatch.same(
      [...result.exits].sort((a, b) => a.name.localeCompare(b.name)),
      [
        { name: 'jobs', code: 127, signal: null, isFailed: true },
        { name: 'orders', code: 0, signal: null, isFailed: false, restarts: 3 },
        { name: 'web', code: 0, signal: null, isFailed: false },
      ],
    );

    // The longest wait holds from the first crash on when it is below the first wait.
    const capped = new FakeTerminal();
    const second = serviceRunner.run(
      [spec('orders')],
      capped.options({ isRestart: true, restartBaseMs: 5000, restartMaxMs: 10 }),
    );
    const endedAt = Date.now();
    capped.child('orders').end(1);
    assert.ok(await waitFor(() => capped.children.length === 2));
    assert.ok(Date.now() - endedAt < 4000);
    capped.children[1]?.end(0);
    await second;

    // Without isRestart nothing is started again.
    const plain = new FakeTerminal();
    const third = serviceRunner.run([spec('orders')], plain.options());
    plain.child('orders').end(3);
    testMatch.same((await third).exits, [
      { name: 'orders', code: 3, signal: null, isFailed: true },
    ]);
    assert.equal(plain.children.length, 1);
  });

  test('[cli-t913] a service that stayed up long enough waits the first wait again after its next crash; a stop while a service waits to be started again ends the run, and its failure stays', async () => {
    const terminal = new FakeTerminal();
    const run = serviceRunner.run(
      [spec('orders')],
      terminal.options({
        isRestart: true,
        restartBaseMs: 500,
        restartMaxMs: 60_000,
        restartResetMs: 100,
      }),
    );
    terminal.child('orders').end(1);
    assert.ok(await waitFor(() => terminal.children.length === 2));
    // Up for longer than restartResetMs: the next wait is 500 ms again, not 1000 ms.
    await pause(150);
    const endedAt = Date.now();
    terminal.children[1]?.end(1);
    assert.ok(await waitFor(() => terminal.children.length === 3));
    const waited = Date.now() - endedAt;
    assert.ok(waited >= 490 && waited < 950, `waited ${String(waited)} ms`);
    // It crashes at once: 1000 ms now; the developer stops before it is over.
    terminal.children[2]?.end(2);
    await pause(100);
    terminal.signals.emit('SIGINT');
    const result = await run;
    assert.equal(terminal.children.length, 3);
    testMatch.same(result.exits, [
      { name: 'orders', code: 2, signal: null, isFailed: true, restarts: 2 },
    ]);
    assert.equal(result.stoppedBy, 'SIGINT');
    await pause(50);
    assert.equal(terminal.children.length, 3);
  });
});

describe('leyyo dev of several services: order, names and addresses outside the run (cli-22)', () => {
  test('[cli-t914] a service starts after the services it was given the address of answer on their ports; an address the developer kept and isOrdered false make no order; two that call each other are named and start together', async () => {
    const seeds = {
      web: { sources: CALLS_ORDERS, env: 'PORT=8042\n' },
      orders: { sources: SERVES_ORDERS, env: 'PORT=8041\n' },
    };
    const { root, home } = makeMono(seeds);
    const shell = new DockerShell();
    const terminal = new FakeTerminal();
    const probe = new PortProbe();
    // The containers are asked through the same probe: none is needed here.
    const options = optionsOf(home, terminal, { isDashboard: false, probe });
    const run = devServices.run(shell, root, options);
    assert.ok(await waitFor(() => terminal.children.length === 1));
    await pause(40);
    testMatch.same(
      terminal.children.map((c) => c.spec.name),
      ['orders'],
    );
    testMatch.like(terminal.child('orders').spec, { port: 8041, after: [] });
    probe.open.add(8041);
    assert.ok(await waitFor(() => terminal.children.length === 2));
    testMatch.like(terminal.child('web').spec, { port: 8042, after: ['orders'] });
    for (const child of terminal.children) {
      child.end(0);
    }
    const result = await run;
    testMatch.same(
      result.services.map((s) => [s.name, s.after]),
      [
        ['web', ['orders']],
        ['orders', []],
      ],
    );
    testMatch.same([result.cycles, result.notReady], [[], []]);

    const dry = (
      mono: { root: string; home: string },
      more: DevServicesOptions = {},
    ): ReturnType<typeof devServices.run> =>
      devServices.run(
        shell,
        mono.root,
        optionsOf(mono.home, terminal, { isDryRun: true, isDashboard: false, ...more }),
      );
    // --no-wait: the address is still given, the order is not.
    const unordered = await dry({ root, home }, { isOrdered: false });
    testMatch.same(
      unordered.services.map((s) => [s.after, Object.keys(s.addresses)]),
      [
        [[], ['ORDER_REMOTE_BASE_URL']],
        [[], []],
      ],
    );
    // web points at another orders service: it does not wait for the one of the run.
    const pinned = await dry(
      makeMono({
        ...seeds,
        web: { ...seeds.web, env: 'PORT=8042\nORDER_REMOTE_BASE_URL=https://orders.example\n' },
      }),
    );
    testMatch.same(pinned.services[0]?.after, []);
    // web calls orders by its remote, orders calls web by calls of its leyyo.dev.
    const cyclic = await dry(
      makeMono({
        ...seeds,
        orders: { ...seeds.orders, leyyoDev: { calls: { WEB_URL: 'web' } } },
        jobs: { env: 'PORT=8043\n', leyyoDev: { calls: { ORDERS_URL: 'orders' } } },
      }),
    );
    testMatch.same(cyclic.cycles, [['web', 'orders', 'web']]);
    testMatch.same(
      cyclic.services.map((s) => [s.name, s.after]),
      [
        ['web', []],
        ['orders', []],
        ['jobs', ['orders']],
      ],
    );
  });

  test('[cli-t915] every process gets OTEL_SERVICE_NAME: its package name without the scope, the one of its .env when that sets it; a name the shell sets for all is not passed on', async () => {
    const { root, home } = makeMono({
      orders: { env: 'PORT=8041\n', name: '@acme/order-service' },
      web: { env: 'PORT=8042\nOTEL_SERVICE_NAME=storefront\n' },
      jobs: { env: 'PORT=8043\nOTEL_SERVICE_NAME=\n', name: 'jobs-runner' },
    });
    const shell = new DockerShell();
    const terminal = new FakeTerminal();
    const before = process.env['OTEL_SERVICE_NAME'];
    process.env['OTEL_SERVICE_NAME'] = 'from-the-shell';
    try {
      const result = await ran(
        shell,
        root,
        optionsOf(home, terminal, { isDashboard: false }),
        terminal,
        3,
      );
      testMatch.same(
        terminal.children.map((c) => [c.spec.name, c.spec.env['OTEL_SERVICE_NAME']]),
        [
          ['orders', 'order-service'],
          ['web', 'storefront'],
          ['jobs', 'jobs-runner'],
        ],
      );
      testMatch.same(
        result.services.map((s) => s.serviceName),
        ['order-service', 'storefront', 'jobs-runner'],
      );
    } finally {
      if (before === undefined) {
        delete process.env['OTEL_SERVICE_NAME'];
      } else {
        process.env['OTEL_SERVICE_NAME'] = before;
      }
    }
  });

  test('[cli-t916] a remote whose contract no service of the run serves and a calls entry of a service outside the run get no address; each is named with the variable to set and whether the developer set it; the addresses given are http', async () => {
    const shell = new DockerShell();
    const terminal = new FakeTerminal();
    const { root, home } = makeMono({
      web: {
        sources: CALLS_ORDERS,
        env: 'PORT=8042\nBILLING_URL=https://billing.staging.example\n',
        leyyoDev: {
          calls: { BILLING_URL: '@acme/billing', LEDGER_URL: 'ledger', JOBS_URL: 'jobs' },
        },
      },
      jobs: { env: 'PORT=8043\n' },
    });
    const result = await ran(
      shell,
      root,
      optionsOf(home, terminal, { isDashboard: false }),
      terminal,
      2,
    );
    const [web, jobs] = result.services;
    testMatch.same(web?.addresses, { JOBS_URL: 'http://127.0.0.1:8043' });
    testMatch.same(web?.outsideAddresses, [
      { key: 'ORDER_REMOTE_BASE_URL', remote: 'OrderRemote', contract: 'OrderApi', isSet: false },
      { key: 'BILLING_URL', calls: '@acme/billing', isSet: true },
      { key: 'LEDGER_URL', calls: 'ledger', isSet: false },
    ]);
    testMatch.same(jobs?.outsideAddresses, []);
    const { env } = terminal.child('web').spec;
    testMatch.same(
      [env['ORDER_REMOTE_BASE_URL'], env['LEDGER_URL'], env['JOBS_URL']],
      [undefined, undefined, 'http://127.0.0.1:8043'],
    );

    // calls names the service of the run for the remote's variable: no longer outside.
    const named = makeMono({
      web: {
        sources: CALLS_ORDERS,
        env: 'PORT=8042\n',
        leyyoDev: { calls: { ORDER_REMOTE_BASE_URL: 'legacy' } },
      },
      legacy: { env: 'PORT=8044\n' },
    });
    const dry = await devServices.run(
      shell,
      named.root,
      optionsOf(named.home, terminal, { isDryRun: true, isDashboard: false }),
    );
    testMatch.same(dry.services[0]?.outsideAddresses, []);
    testMatch.same(dry.services[0]?.addresses, { ORDER_REMOTE_BASE_URL: 'http://127.0.0.1:8044' });
    // --stop reads no addresses.
    const stopped = await devServices.run(
      shell,
      root,
      optionsOf(home, terminal, { isStop: true, isDashboard: false }),
    );
    testMatch.same(
      stopped.services.map((s) => [s.outsideAddresses, s.after]),
      [
        [[], []],
        [[], []],
      ],
    );
  });

  test(
    '[cli-t917] the command: --restart starts a dev script that failed again and the command succeeds once it ends with 0; without it the command fails; --no-wait starts a caller without waiting (real npm processes)',
    { timeout: 60_000 },
    async () => {
      // The first run of the script fails, the second succeeds.
      const flaky = `node -e "const fs=require('node:fs');if(fs.existsSync('ran')){fs.writeFileSync('again',String(process.env.OTEL_SERVICE_NAME))}else{fs.writeFileSync('ran','');process.exit(5)}"`;
      const { root, home, dirOf } = makeMono({
        orders: { env: 'PORT=8041\n', scripts: { dev: flaky } },
        web: {
          env: 'PORT=8042\n',
          scripts: { dev: 'node -e "process.exit(0)"' },
          leyyoDev: { calls: { ORDERS_URL: 'orders' } },
        },
      });
      const shell = new DockerShell();
      const before = process.env['HOME'];
      process.env['HOME'] = home;
      try {
        await cli.one(['dev', '--no-dashboard', '--restart', '--no-wait'], root, shell);
        assert.equal(fs.readFileSync(path.join(dirOf('orders'), 'again'), 'utf8'), 'orders');
        fs.rmSync(path.join(dirOf('orders'), 'ran'));
        assert.equal(
          await keyOf(() => cli.one(['dev', '--no-dashboard', '--no-wait'], root, shell)),
          'CliCommandError',
        );
      } finally {
        process.env['HOME'] = before;
      }
    },
  );
});

describe('a held port and a real stop of the runner (cli-22)', () => {
  test('[cli-t959] the port of a service others wait for that answers before the service was started is held by something else: the service is named in portHeld, it and those that wait for it start at once and the port is not asked again; a free port is waited for as before; a stop while the port is asked starts nothing', async () => {
    const terminal = new FakeTerminal();
    const probe = new PortProbe();
    probe.open.add(8041);
    const held = serviceRunner.run(
      [
        { ...spec('web'), after: ['orders'], port: 8042 },
        { ...spec('orders'), port: 8041 },
        { ...spec('jobs'), port: 8041 },
      ],
      terminal.options({ probe, readyStepMs: 5 }),
    );
    assert.ok(await waitFor(() => terminal.children.length === 3));
    await pause(30);
    // Once, before orders was started; jobs, which nobody waits for, is never asked.
    testMatch.same(probe.asked, [8041]);
    for (const child of terminal.children) {
      child.end(0);
    }
    const result = await held;
    testMatch.same([result.portHeld, result.notReady], [['orders'], undefined]);

    // A real port another program listens on, asked by the probe of the process.
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      const real = new FakeTerminal();
      const run = serviceRunner.run(
        [
          { ...spec('web'), after: ['orders'] },
          { ...spec('orders'), port },
        ],
        real.options({ probe: nodeProbe }),
      );
      assert.ok(await waitFor(() => real.children.length === 2));
      for (const child of real.children) {
        child.end(0);
      }
      testMatch.same((await run).portHeld, ['orders']);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // A free port: nothing is held, the caller waits until the service answers.
    const free = new FakeTerminal();
    const freeProbe = new PortProbe();
    const waited = serviceRunner.run(
      [
        { ...spec('web'), after: ['orders'] },
        { ...spec('orders'), port: 8041 },
      ],
      free.options({ probe: freeProbe, readyStepMs: 5 }),
    );
    await pause(40);
    testMatch.same(
      free.children.map((c) => c.spec.name),
      ['orders'],
    );
    freeProbe.open.add(8041);
    assert.ok(await waitFor(() => free.children.length === 2));
    for (const child of free.children) {
      child.end(0);
    }
    assert.equal((await waited).portHeld, undefined);

    // Ctrl-C while the port is asked: neither service is ever started.
    const answers: ((isOpen: boolean) => void)[] = [];
    const slowProbe: DevProbe = {
      isOpen: () =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve);
        }),
      hasStarted: () => Promise.resolve(true),
      sleep: () => Promise.resolve(),
    };
    const early = new FakeTerminal();
    const stopped = serviceRunner.run(
      [
        { ...spec('web'), after: ['orders'] },
        { ...spec('orders'), port: 8041 },
      ],
      early.options({ probe: slowProbe }),
    );
    await pause(10);
    early.signals.emit('SIGINT');
    const ended = await stopped;
    for (const answer of answers) {
      answer(true);
    }
    await pause(20);
    testMatch.same(early.children, []);
    testMatch.same(
      [ended.notStarted, ended.portHeld, ended.stoppedBy],
      [['web', 'orders'], undefined, 'SIGINT'],
    );
  });

  test('[cli-t1000] a service whose port is open is ready only once its startup probe stops answering 503; a path that is not there, or no HTTP at all, leaves the port to decide', async () => {
    let status = 503;
    const asked: string[] = [];
    const server = http.createServer((request, response) => {
      asked.push(request.url ?? '');
      response.writeHead(request.url === '/infra/startup' ? status : 404).end();
    });
    const raw = net.createServer((socket) => socket.end('no http\n'));
    const portOf = async (item: net.Server): Promise<number> => {
      await new Promise<void>((resolve) => item.listen(0, '127.0.0.1', resolve));
      return (item.address() as net.AddressInfo).port;
    };
    const port = await portOf(server);
    const rawPort = await portOf(raw);
    onTestFinished(() => {
      server.close();
      raw.close();
    });
    const paths = ['/orders/infra/startup', '/infra/startup'];
    const terminal = new FakeTerminal();
    const probe = new PortProbe();
    probe.isOpen = (p) => Promise.resolve(terminal.children.length > 0 && p === port);
    const run = serviceRunner.run(
      [
        { ...spec('web'), after: ['orders'] },
        { ...spec('orders'), port, startup: { port, paths } },
      ],
      terminal.options({ probe, readyStepMs: 5 }),
    );
    assert.ok(await waitFor(() => asked.length >= 4));
    testMatch.same(asked.slice(0, 2), paths);
    testMatch.same(
      terminal.children.map((c) => c.spec.name),
      ['orders'],
    );
    status = 200;
    assert.ok(await waitFor(() => terminal.children.length === 2));
    for (const child of terminal.children) {
      child.end(0);
    }
    assert.equal((await run).notReady, undefined);

    assert.equal(await nodeProbe.hasStarted(port, ['/nowhere']), true);
    assert.equal(await nodeProbe.hasStarted(rawPort, paths), true);
  });

  test(
    '[cli-t960] a real SIGINT to the process of the runner, as Ctrl-C of a terminal sends it: every service gets SIGTERM in its own group and drains, the process they started ends too, the run answers stoppedBy without a failure and the process ends with 0; a process that exits another way leaves no service behind',
    { timeout: 60_000 },
    async () => {
      const dir = testKit.tempFolder({
        // A server a shell started, as a dev script starts one; it drains on SIGTERM.
        'server.cjs': `const fs = require('node:fs');
const path = require('node:path');
const name = process.argv[2];
process.on('SIGTERM', () => {
  fs.writeFileSync(path.join(__dirname, 'drained-' + name), '');
  process.exit(0);
});
fs.writeFileSync(path.join(__dirname, 'pid-' + name), String(process.pid));
setInterval(() => undefined, 1000);
`,
        // The process of the CLI: the runner with the signals and the spawn of the process.
        'host.mjs': `import fs from 'node:fs';
import path from 'node:path';
const [, , runner, dir, mode] = process.argv;
const { serviceRunner } = await import(runner);
const service = (name) => ({
  name,
  command: 'sh',
  args: ['-c', 'node server.cjs ' + name + ' && true'],
  cwd: dir,
  env: process.env,
});
if (mode === 'exit') {
  void serviceRunner.run([service('orders'), service('web')]);
  setInterval(() => {
    if (fs.existsSync(path.join(dir, 'leave'))) {
      process.exit(3);
    }
  }, 20);
} else {
  const result = await serviceRunner.run([service('orders'), service('web')]);
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
  process.exit(result.exits.some((e) => e.isFailed) ? 1 : 0);
}
`,
      }).path;
      const base = path.resolve(import.meta.dirname, '..');
      const host = (mode: string): ReturnType<typeof spawn> =>
        spawn(
          process.execPath,
          [
            '--import',
            'tsx',
            '--conditions=@leyyo/cli-mono',
            path.join(dir, 'host.mjs'),
            path.join(base, 'src/local/service-runner.ts'),
            dir,
            mode,
          ],
          { cwd: base, stdio: 'ignore' },
        );
      const exitOf = (child: ReturnType<typeof spawn>): Promise<number | null> =>
        new Promise((resolve) =>
          child.once('exit', (code) => {
            resolve(code);
          }),
        );
      const pidOf = (name: string): number =>
        Number(fs.readFileSync(path.join(dir, `pid-${name}`), 'utf8'));
      const isAlive = (pid: number): boolean => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      const isUp = (): boolean =>
        ['orders', 'web'].every((name) => {
          const file = path.join(dir, `pid-${name}`);
          return (
            fs.existsSync(file) && fs.readFileSync(file, 'utf8') !== '' && isAlive(pidOf(name))
          );
        });

      const stopped = host('run');
      const code = exitOf(stopped);
      assert.ok(await waitFor(isUp, 30_000), 'the services did not start');
      const pids = [pidOf('orders'), pidOf('web')];
      stopped.kill('SIGINT');
      assert.equal(await code, 0);
      assert.ok(await waitFor(() => !pids.some(isAlive)), 'a service outlived the stop');
      testMatch.same(
        ['orders', 'web'].map((name) => fs.existsSync(path.join(dir, `drained-${name}`))),
        [true, true],
      );
      const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')) as {
        stoppedBy?: string;
        exits: { name: string; isFailed: boolean }[];
      };
      assert.equal(result.stoppedBy, 'SIGINT');
      testMatch.same(result.exits.map((e) => [e.name, e.isFailed]).sort(), [
        ['orders', false],
        ['web', false],
      ]);

      // The process ends without a stop: the groups are killed, nothing drains.
      for (const name of ['orders', 'web']) {
        fs.rmSync(path.join(dir, `pid-${name}`));
        fs.rmSync(path.join(dir, `drained-${name}`));
      }
      const left = host('exit');
      const leftCode = exitOf(left);
      assert.ok(await waitFor(isUp, 30_000), 'the services did not start again');
      const second = [pidOf('orders'), pidOf('web')];
      fs.writeFileSync(path.join(dir, 'leave'), '');
      assert.equal(await leftCode, 3);
      assert.ok(await waitFor(() => !second.some(isAlive)), 'a service outlived the process');
      assert.ok(!fs.existsSync(path.join(dir, 'drained-orders')));
    },
  );

  // POSIX only: process groups.
  test.skipIf(process.platform === 'win32')(
    '[cli-t997] a stop reaches a watcher under npm once, so the server under it drains; what the leader leaves behind is stopped too, and the service ends with the last of its group',
    { timeout: 60_000 },
    async () => {
      const dir = testKit.tempFolder({
        'package.json': JSON.stringify({ scripts: { dev: 'node watcher.cjs' } }),
        // As `tsx watch`: the first signal goes to the server, the second kills it.
        'watcher.cjs': `const { spawn } = require('node:child_process');
const server = spawn(process.execPath, ['server.cjs', 'watched'], { stdio: 'inherit' });
let signals = 0;
process.on('SIGTERM', () => server.kill(++signals === 1 ? 'SIGTERM' : 'SIGKILL'));
server.on('exit', () => process.exit(0));
`,
        'server.cjs': `const fs = require('node:fs');
const name = process.argv[2];
process.on('SIGTERM', () => setTimeout(() => {
  fs.writeFileSync('drained-' + name, '');
  process.exit(0);
}, 400));
fs.writeFileSync('up-' + name, '');
setInterval(() => undefined, 1000);
`,
      }).path;
      const signals = new EventEmitter();
      const has = (file: string): boolean => fs.existsSync(path.join(dir, file));
      const spec = (name: string, command: string, args: string[]): ServiceSpec => ({
        name,
        command,
        args,
        cwd: dir,
        env: process.env,
      });
      const running = serviceRunner.run(
        [
          spec('watched', 'npm', ['run', 'dev']),
          // The shell ends on the signal and hands nothing down.
          spec('left', 'sh', ['-c', 'node server.cjs left && true']),
        ],
        { signals, out: () => undefined, err: () => undefined },
      );
      assert.ok(await waitFor(() => has('up-watched') && has('up-left'), 30_000), 'not started');
      signals.emit('SIGINT');
      const result = await running;
      assert.equal(result.stoppedBy, 'SIGINT');
      // Both are there as the run ends: it waited for the last process of each group.
      testMatch.same([has('drained-watched'), has('drained-left')], [true, true]);
    },
  );
});

describe('leyyo dev of several services: a missing .env (cli-22)', () => {
  test('[cli-t961] two services on one port because one has no .env beside a .env.example that names a port: the refusal names the example to copy and its port; with a .env, or an example without a port, it names the port to set', async () => {
    const shell = new DockerShell();
    const terminal = new FakeTerminal();
    const mono = makeMono({ hook: {}, orders: {}, jobs: { env: 'PORT=8040\n' } });
    const example = (name: string, text: string): string => {
      const file = path.join(mono.dirOf(name), '.env.example');
      fs.writeFileSync(file, text);
      return file;
    };
    const hook = example('hook', '# the port\nPORT=7250\n');
    example('orders', '# PORT=7251\nLOG_LEVEL=info\n');
    const refused = (names: string[]): Promise<Readonly<Record<string, unknown>>> =>
      paramsOf(() => devServices.run(shell, mono.root, optionsOf(mono.home, terminal, { names })));

    // hook has an example with a port, orders one without: only hook's is named.
    const both = await refused(['hook', 'orders']);
    testMatch.like(both, {
      $code: 'leyyo.cli.dev.port-shared',
      port: 8040,
      services: ['hook', 'orders'],
      examples: [hook],
    });
    assert.equal(
      both['fix'],
      `Copy ${hook} to ${path.join(mono.dirOf('hook'), '.env')} (port 7250): without a .env the service listens on its default port, not on the one of its .env.example.`,
    );
    // Neither has an example to copy: the port to set, as before.
    const plain = await refused(['orders', 'jobs']);
    assert.equal(plain['examples'], undefined);
    assert.equal(
      plain['fix'],
      `Give one of them another port: PORT=<a free port> in ${path.join(mono.dirOf('jobs'), '.env')} (PRJ_PORT and SERVER_PORT are read too).`,
    );
    testMatch.same([shell.runs, terminal.children], [[], []]);
    // Nothing was copied for the developer.
    assert.ok(!fs.existsSync(path.join(mono.dirOf('hook'), '.env')));
  });
});
