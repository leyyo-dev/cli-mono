import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DeveloperError, logger } from '@leyyo/core';
import { DevNotReadyError } from '../dev-not-ready.error.ts';
import type { Shell } from '../shell.ts';
import {
  containerOf,
  type DevCatalog,
  type DevServer,
  fillTemplate,
  loadDevCatalog,
} from './dev-catalog.ts';
import {
  DEV_COMPOSE_FILE,
  DEV_COMPOSE_PROJECT,
  devComposeOf,
  devComposeText,
} from './dev-compose.ts';
import { type EnvBlock, mergeEnv } from './dev-env.ts';
import { type App, pickApp, requireScripts, start } from './start.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('Dev'));

/** The port `@leyyo/server` listens on when the application names none. */
const DEFAULT_APP_PORT = 8040;
/** How long `leyyo dev` waits for a server by default: 2 minutes. */
const READY_TIMEOUT_SEC = 120;
/** How often a server that is not ready yet is asked again. */
const READY_STEP_MS = 1000;
/** How long one readiness command (`docker exec`) may take. */
const EXEC_TIMEOUT_MS = 30_000;
const DEPENDENCY_KINDS = ['dependencies', 'devDependencies', 'peerDependencies'] as const;

/** How `leyyo dev` checks that a server answers; tests give a fake one. */
export interface DevProbe {
  /** Whether something accepts connections on `127.0.0.1:port`. */
  isOpen(port: number): Promise<boolean>;
  /**
   * Whether the application behind an open port has started: `false` while one of the `paths` (its
   * startup probe) answers 503. A path that is not there, or a port that speaks no HTTP, says
   * nothing against it.
   */
  hasStarted(port: number, paths: readonly string[]): Promise<boolean>;
  sleep(ms: number): Promise<void>;
}

class NodeProbe implements DevProbe {
  isOpen(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port, timeout: 1000 });
      const end = (isOpen: boolean): void => {
        socket.destroy();
        resolve(isOpen);
      };
      socket.once('connect', () => {
        end(true);
      });
      socket.once('timeout', () => {
        end(false);
      });
      socket.once('error', () => {
        end(false);
      });
    });
  }

  async hasStarted(port: number, paths: readonly string[]): Promise<boolean> {
    for (const path of paths) {
      const status = await this._statusOf(port, path);
      if (status === 200 || status === 503) {
        return status === 200;
      }
    }
    return true;
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** The status of a `GET`; `undefined` when no HTTP answer came within a second. */
  private _statusOf(port: number, path: string): Promise<number | undefined> {
    return new Promise((resolve) => {
      const request = http.get({ host: '127.0.0.1', port, path, agent: false, timeout: 1000 });
      request.once('response', (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      request.once('timeout', () => {
        request.destroy();
        resolve(undefined);
      });
      request.once('error', () => {
        resolve(undefined);
      });
    });
  }
}

/** The probe of the process: TCP connections, HTTP requests and timers. */
export const nodeProbe: DevProbe = new NodeProbe();

/** What `leyyo dev` was given. */
export interface DevOptions {
  /** The application when the project has several (a folder or package name). */
  readonly workspace?: string;
  /** Starts the trace dashboard and points the service at it; `true` by default. */
  readonly isDashboard?: boolean;
  /** Writes the missing variables into the application's `.env`; `true` by default. */
  readonly isEnv?: boolean;
  /** Prints the docker commands and the `.env` changes only; nothing runs or is written. */
  readonly isDryRun?: boolean;
  /**
   * Stops the running containers of the service that the compose project owns
   * (`docker compose stop`, the containers stay) instead of starting anything.
   */
  readonly isStop?: boolean;
  /** As `leyyo start --migrate` / `--seed`. */
  readonly isMigrate?: boolean;
  readonly isSeed?: boolean;
  /** The home folder, for `~/.leyyo/dev.json` and `~` in the data root. */
  readonly home?: string;
  readonly probe?: DevProbe;
}

/** The state of a container before `leyyo dev` touched it. */
export type DevContainerState = 'running' | 'stopped' | 'paused' | 'missing';

/** A server of the service and what `leyyo dev` did (or would do) with its container. */
export interface DevServerResult {
  readonly name: string;
  readonly container: string;
  readonly state: DevContainerState;
  /**
   * Whether the compose project `leyyo-resources` owns the container (or will: a missing one);
   * `false` for a container made without compose, which `leyyo dev` starts with plain docker.
   */
  readonly isCompose: boolean;
  /** The docker commands of this container alone (`docker start`, `docker unpause`), as text. */
  readonly commands: readonly string[];
}

/** What `leyyo dev` did. */
export interface DevResult {
  readonly app: string;
  readonly servers: readonly DevServerResult[];
  /** The compose file written from the catalog and the `docker compose` commands run. */
  readonly compose: { readonly file: string; readonly commands: readonly string[] };
  /** The `.env` of the application and the keys added to it or kept; absent with `isEnv: false`. */
  readonly env?: {
    readonly file: string;
    readonly added: readonly string[];
    readonly kept: readonly string[];
  };
  /** The variables the service process gets besides its environment (the OTLP endpoint). */
  readonly serviceEnv: Readonly<Record<string, string>>;
  /** The address of the dashboard's UI. */
  readonly dashboard?: string;
}

interface AppJson {
  readonly name?: string;
  readonly leyyo?: { readonly dev?: unknown };
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

/** A server the service needs, with its catalog entry. */
interface Needed {
  readonly name: string;
  readonly server: DevServer;
  readonly container: string;
}

/** A docker command with the text it is shown as. */
interface DockerCommand {
  readonly args: readonly string[];
  readonly text: string;
}

/**
 * The servers the service needs: those of its driver packages (its dependencies of every kind),
 * with `add` and without `remove` of the overrides, and the dashboard.
 * @throws {DeveloperError} `leyyo.cli.dev.unknown-server`.
 */
function neededOf(json: AppJson, catalog: DevCatalog, isDashboard: boolean): Needed[] {
  const packages = new Set(DEPENDENCY_KINDS.flatMap((k) => Object.keys(json[k] ?? {})));
  const names = new Set<string>();
  for (const pkg of [...packages].sort()) {
    const driver = catalog.drivers[pkg];
    if (driver !== undefined) {
      names.add(driver.server);
    }
  }
  for (const name of catalog.add) {
    names.add(name);
  }
  for (const name of catalog.remove) {
    names.delete(name);
  }
  if (isDashboard && !catalog.remove.includes(catalog.dashboard)) {
    names.add(catalog.dashboard);
  }
  return [...names].map((name) => {
    const server = catalog.servers[name];
    if (server === undefined) {
      throw new DeveloperError('leyyo.cli.dev.unknown-server', `No server ${name} in the catalog`, {
        server: name,
        known: Object.keys(catalog.servers),
        hint: 'A server of leyyo dev (a driver of the catalog, or add of leyyo.dev) must be in its catalog, or be added with an image and ports.',
        fix: `Use one of: ${Object.keys(catalog.servers).join(', ')}; or add ${name} under servers of ~/.leyyo/dev.json with its image and ports.`,
      });
    }
    return { name, server, container: containerOf(name, server) };
  });
}

/** The values of `KEY=value` lines of a `.env` text. */
export function envValuesOf(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([^"'#\s]*)/.exec(line);
    if (match?.[1] !== undefined) {
      values[match[1]] = match[2] ?? '';
    }
  }
  return values;
}

/**
 * The keys of a `.env` that name the port of the application, the first that is set first:
 * `PRJ_PORT` of an application of `leyyo new` (its alias is `PORT`), `SERVER_PORT` of the
 * server's own section.
 */
export const APP_PORT_KEYS: readonly string[] = ['PRJ_PORT', 'PORT', 'SERVER_PORT'];

/**
 * The ports of the application: `PRJ_PORT` / `PORT` / `SERVER_PORT` of its `.env` and `appPorts`
 * of the overrides; `fallback` (8040, the default of `@leyyo/server`) when none is set.
 */
function appPortsOf(catalog: DevCatalog, envText: string, fallback = DEFAULT_APP_PORT): number[] {
  const env = envValuesOf(envText);
  const fromEnv = APP_PORT_KEYS.map((k) => Number(env[k])).filter(
    (p) => Number.isInteger(p) && p > 0,
  );
  const ports = [...new Set([...fromEnv, ...catalog.appPorts])];
  return ports.length > 0 ? ports : [fallback];
}

/**
 * Stops before anything starts when a port of the application is a host port of the catalog, or
 * when two servers of the service share a host port (docker catalog `dck.3.6`, `dck.2.6`).
 * @throws {DeveloperError} `leyyo.cli.dev.port-taken`.
 */
function checkPorts(
  appPorts: readonly number[],
  catalog: DevCatalog,
  needed: readonly Needed[],
): void {
  const owners = new Map<number, string>();
  for (const [name, server] of Object.entries(catalog.servers)) {
    for (const port of Object.values(server.ports)) {
      owners.set(port, containerOf(name, server));
    }
  }
  for (const port of appPorts) {
    const owner = owners.get(port);
    if (owner !== undefined) {
      throw new DeveloperError(
        'leyyo.cli.dev.port-taken',
        `The application listens on ${String(port)}, a host port of ${owner}`,
        {
          port,
          container: owner,
          hint: 'A local port of an application never equals a host port of the docker catalog; the side that took the port later moves.',
          fix: `Move the application to a free port (PORT in its .env, or appPorts of leyyo.dev), or move ${owner} in ~/.leyyo/dev.json: { "servers": { "<name>": { "ports": { "<container port>": <free host port> } } } }.`,
        },
      );
    }
  }
  const taken = new Map<number, string>();
  for (const { container, server } of needed) {
    for (const port of Object.values(server.ports)) {
      const other = taken.get(port);
      if (other !== undefined) {
        throw new DeveloperError(
          'leyyo.cli.dev.port-taken',
          `${container} and ${other} both take the host port ${String(port)}`,
          {
            port,
            container,
            hint: 'The host ports of the docker catalog never collide.',
            fix: `Move one of them to a free host port in ~/.leyyo/dev.json or leyyo.dev of package.json.`,
          },
        );
      }
      taken.set(port, container);
    }
  }
}

/** A docker command, its text with the password of the server hidden. */
function docker(args: readonly string[], password?: string): DockerCommand {
  const text = ['docker', ...args]
    .map((a) => (/[\s'"!$`*&~>]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : a))
    .join(' ');
  return {
    args,
    text: password === undefined || password === '' ? text : text.split(password).join('***'),
  };
}

/** Answers the trimmed output of a docker command, or `undefined` when it failed. */
function tryCapture(shell: Shell, args: readonly string[], cwd: string): string | undefined {
  try {
    return shell.capture('docker', args, cwd, EXEC_TIMEOUT_MS);
  } catch {
    return undefined;
  }
}

/** A container: its state and the compose project that made it (`undefined` without one). */
interface ContainerInfo {
  readonly state: DevContainerState;
  readonly project: string | undefined;
}

/** The state and project of a container: `docker ps -a` with its exact name. */
function infoOf(shell: Shell, container: string, cwd: string): ContainerInfo {
  const line = tryCapture(
    shell,
    [
      'ps',
      '-a',
      '--filter',
      `name=^${container}$`,
      '--format',
      '{{.State}}|{{.Label "com.docker.compose.project"}}',
    ],
    cwd,
  );
  if (line === undefined || line === '') {
    return { state: 'missing', project: undefined };
  }
  const [state = '', project = ''] = line.split('|');
  return {
    state: state === 'running' ? 'running' : state === 'paused' ? 'paused' : 'stopped',
    project: project === '' ? undefined : project,
  };
}

/**
 * The commands of a container outside the compose project (made by `docker run`): a stopped
 * one is started, a paused one unpaused, a running one used. A paused container of the project is
 * unpaused the same way; compose starts the stopped and missing ones of the project.
 */
function directCommandsOf(
  container: string,
  state: DevContainerState,
  isCompose: boolean,
): DockerCommand[] {
  if (state === 'paused') {
    return [docker(['unpause', container])];
  }
  return state === 'stopped' && !isCompose ? [docker(['start', container])] : [];
}

/** `docker compose -p leyyo-resources -f <file> --profile <name>... <verb> <container>...`. */
function composeOf(
  file: string,
  needed: readonly Needed[],
  verb: readonly string[],
): DockerCommand {
  return docker([
    'compose',
    '-p',
    DEV_COMPOSE_PROJECT,
    '-f',
    file,
    ...needed.flatMap((n) => ['--profile', n.name]),
    ...verb,
    ...needed.map((n) => n.container),
  ]);
}

/**
 * Waits until a server answers: its first host port accepts connections, then the container is
 * healthy when its compose service has a `healthcheck`, then its readiness command (`docker exec`)
 * succeeds.
 * @throws {DevNotReadyError} when it does not within its time.
 */
async function waitReady(shell: Shell, probe: DevProbe, need: Needed, cwd: string): Promise<void> {
  const { name, server, container } = need;
  const seconds = server.ready?.timeoutSec ?? READY_TIMEOUT_SEC;
  const [port] = Object.values(server.ports);
  const command = server.ready?.command?.map((a) => fillTemplate(a, name, server));
  const hasHealth = server.compose?.['healthcheck'] !== undefined;
  const startedAt = Date.now();
  for (let steps = 0; ; steps++) {
    // The clock counts too: a slow docker exec (up to EXEC_TIMEOUT_MS each) must not stretch
    // the wait to many times its time.
    const waitedMs = Math.max(steps * READY_STEP_MS, Date.now() - startedAt);
    const isOpen = port === undefined || (await probe.isOpen(port));
    if (
      isOpen &&
      (!hasHealth ||
        tryCapture(shell, ['inspect', '--format', '{{.State.Health.Status}}', container], cwd) ===
          'healthy') &&
      (command === undefined ||
        tryCapture(shell, ['exec', container, ...command], cwd) !== undefined)
    ) {
      return;
    }
    if (waitedMs >= seconds * 1000) {
      throw new DevNotReadyError({ container, seconds, port });
    }
    await probe.sleep(READY_STEP_MS);
  }
}

/**
 * The local development environment of one service (`leyyo dev`): writes the compose file of its
 * catalog (`~/.leyyo/dev/compose.yaml`) and gets the containers of its drivers ready through it,
 * in the compose project `leyyo-resources` of leyyo's test containers
 * (`docker compose up -d --no-recreate`: pull, create, start; a container of the project is never
 * made again, stopped or removed), writes the missing variables into its `.env`, starts the trace
 * dashboard, and runs the service as `leyyo start` does, with `OTEL_EXPORTER_OTLP_ENDPOINT`
 * pointing at the dashboard. A container of the same name made without compose is started with
 * plain docker and used as it is. Ctrl-C stops the service; the containers keep running.
 * `isDryRun` only reports the commands and the `.env` changes; `isStop` stops the running
 * containers of the service that the project owns (`docker compose stop`) and nothing else.
 * @see OTLP
 * @see OpenTelemetry Specification
 * @throws {DeveloperError} `leyyo.cli.start.no-app`, `leyyo.cli.start.which-app`,
 * `leyyo.cli.start.no-script`, `leyyo.cli.dev.bad-overrides`, `leyyo.cli.dev.unknown-server`,
 * `leyyo.cli.dev.bad-placeholder`, `leyyo.cli.dev.port-taken`, `leyyo.cli.dev.no-docker`,
 * `leyyo.cli.dev.no-compose`.
 * @throws {DevNotReadyError} a container does not answer in time.
 * @throws {CliCommandError} a docker command fails.
 */
export async function dev(
  shell: Shell,
  root: string,
  options: DevOptions = {},
): Promise<DevResult> {
  const app = pickApp(root, options.workspace, 'dev');
  requireScripts(app, ['dev']);
  const result = await devPrepare(shell, devPlanOf(app, options), options);
  if (options.isDryRun !== true && options.isStop !== true) {
    start(shell, root, {
      ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
      ...(options.isMigrate === true ? { isMigrate: true } : {}),
      ...(options.isSeed === true ? { isSeed: true } : {}),
      env: result.serviceEnv,
    });
  }
  return result;
}

/** What `leyyo dev` read of one service before anything runs: its catalog, servers and ports. */
export interface DevPlan {
  readonly app: App;
  /** The package name of the application, else its folder. */
  readonly appName: string;
  readonly catalog: DevCatalog;
  /** The servers the service needs, each with its container name. */
  readonly needed: readonly {
    readonly name: string;
    readonly server: DevServer;
    readonly container: string;
  }[];
  readonly envFile: string;
  /** The text of its `.env`; empty without the file. */
  readonly envText: string;
  /** The ports the application listens on, the one of its `.env` first. */
  readonly ports: readonly number[];
  readonly packages: ReadonlySet<string>;
}

/**
 * Reads one service for `leyyo dev`: its catalog (the overrides laid over it), the servers of its
 * drivers and its ports, checked against the host ports of the catalog unless `isStop`.
 * `fallbackPort` is the port of an application that names none (8040 without it).
 * @throws {DeveloperError} `leyyo.cli.dev.bad-overrides`, `leyyo.cli.dev.unknown-server`,
 * `leyyo.cli.dev.bad-placeholder`, `leyyo.cli.dev.port-taken`.
 */
export function devPlanOf(app: App, options: DevOptions = {}, fallbackPort?: number): DevPlan {
  const json = JSON.parse(fs.readFileSync(path.join(app.dir, 'package.json'), 'utf8')) as AppJson;
  const catalog = loadDevCatalog(json.leyyo?.dev, options.home);
  const needed = neededOf(json, catalog, options.isDashboard !== false);
  const envFile = path.join(app.dir, '.env');
  const envText = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
  const ports = appPortsOf(catalog, envText, fallbackPort);
  if (options.isStop !== true) {
    checkPorts(ports, catalog, needed);
  }
  return {
    app,
    appName: json.name ?? app.dir,
    catalog,
    needed,
    envFile,
    envText,
    ports,
    packages: new Set(DEPENDENCY_KINDS.flatMap((k) => Object.keys(json[k] ?? {}))),
  };
}

/**
 * Gets the servers of one service ready and writes its `.env`: everything `leyyo dev` does but
 * running the service. A container named in `ready` was made ready earlier in the same run (by
 * another service of `leyyo dev` in a monorepo): it is used as it is, without a docker command or
 * a wait; the containers this call made ready are added to it.
 * @throws {DeveloperError} `leyyo.cli.dev.no-docker`, `leyyo.cli.dev.no-compose`.
 * @throws {DevNotReadyError} a container does not answer in time.
 * @throws {CliCommandError} a docker command fails.
 */
export async function devPrepare(
  shell: Shell,
  plan: DevPlan,
  options: DevOptions = {},
  ready = new Set<string>(),
): Promise<DevResult> {
  const probe = options.probe ?? nodeProbe;
  const isDryRun = options.isDryRun === true;
  const { app, appName, catalog, needed, envFile, envText, packages } = plan;

  const blocks: EnvBlock[] = [];
  const serviceEnv: Record<string, string> = {};
  for (const need of needed) {
    const fill = (values: Readonly<Record<string, string>>): Record<string, string> =>
      Object.fromEntries(
        Object.entries(values).map(([k, v]) => [k, fillTemplate(v, need.name, need.server)]),
      );
    if (need.name === catalog.dashboard) {
      Object.assign(serviceEnv, fill(need.server.serviceEnv ?? {}));
      continue;
    }
    for (const pkg of [...packages].sort()) {
      const driver = catalog.drivers[pkg];
      if (driver?.server === need.name) {
        blocks.push({ title: `${need.container} (${pkg})`, values: fill(driver.env) });
      }
    }
    if (need.server.serviceEnv !== undefined) {
      blocks.push({ title: need.container, values: fill(need.server.serviceEnv) });
    }
  }

  const isDocker = tryCapture(shell, ['version', '--format', '{{.Server.Version}}'], app.dir);
  if (isDocker === undefined && !isDryRun) {
    throw new DeveloperError('leyyo.cli.dev.no-docker', 'Docker does not answer', {
      hint: 'leyyo dev runs the containers of the service with docker; its daemon must be running.',
      fix: 'Start Docker Desktop (or the docker daemon), then run leyyo dev again; leyyo dev --dry-run shows what it would do.',
    });
  }
  if (
    isDocker !== undefined &&
    !isDryRun &&
    tryCapture(shell, ['compose', 'version', '--short'], app.dir) === undefined
  ) {
    throw new DeveloperError('leyyo.cli.dev.no-compose', 'docker compose does not answer', {
      hint: 'leyyo dev starts its containers with docker compose (v2, the docker plugin), in the compose project leyyo-resources.',
      fix: 'Install the compose plugin of docker (Docker Desktop has it; on Linux the docker-compose-plugin package), then run leyyo dev again.',
    });
  }
  const composeFile = path.join(options.home ?? os.homedir(), DEV_COMPOSE_FILE);
  const composeText = devComposeText(devComposeOf(catalog));
  if (!isDryRun) {
    fs.mkdirSync(path.dirname(composeFile), { recursive: true });
    fs.writeFileSync(composeFile, composeText, { mode: 0o600 });
  }
  const servers = needed.map((need) => {
    const isReady = ready.has(need.container) && options.isStop !== true;
    const info: ContainerInfo = isReady
      ? { state: 'running', project: DEV_COMPOSE_PROJECT }
      : isDocker === undefined
        ? { state: 'missing', project: undefined }
        : infoOf(shell, need.container, app.dir);
    const isCompose = info.state === 'missing' || info.project === DEV_COMPOSE_PROJECT || isReady;
    return {
      need,
      isReady,
      state: info.state,
      isCompose,
      commands:
        options.isStop === true ? [] : directCommandsOf(need.container, info.state, isCompose),
    };
  });
  for (const { need, state } of servers.filter((s) => !s.isCompose)) {
    log.warn('not a container of the compose project', {
      container: need.container,
      state,
      note: `made without compose (an older leyyo dev, docker run); used as it is. Remove it (docker rm ${need.container}) to let docker compose make it again in ${DEV_COMPOSE_PROJECT}.`,
    });
  }
  const toCompose = servers.filter((s) =>
    options.isStop === true
      ? s.isCompose && s.state !== 'missing' && s.state !== 'stopped'
      : s.isCompose && (s.state === 'missing' || s.state === 'stopped'),
  );
  const compose: DockerCommand[] =
    toCompose.length === 0
      ? []
      : [
          composeOf(
            composeFile,
            toCompose.map((s) => s.need),
            options.isStop === true ? ['stop'] : ['up', '-d', '--no-recreate'],
          ),
        ];
  // Leyyo's own compose file has more services in the project: compose must not warn of them.
  const composeEnv = { ...process.env, COMPOSE_IGNORE_ORPHANS: 'true' };
  for (const command of [...compose, ...servers.flatMap((s) => s.commands)]) {
    if (isDryRun) {
      log.info('would run', { command: command.text });
    } else {
      log.info('run', { command: command.text });
      shell.run(
        'docker',
        command.args,
        app.dir,
        command.args[0] === 'compose' ? composeEnv : undefined,
      );
    }
  }
  const resultOf = (): Pick<DevResult, 'app' | 'servers' | 'compose'> => ({
    app: appName,
    servers: servers.map(({ need, state, isCompose, commands }) => ({
      name: need.name,
      container: need.container,
      state,
      isCompose,
      commands: commands.map((c) => c.text),
    })),
    compose: { file: composeFile, commands: compose.map((c) => c.text) },
  });
  if (options.isStop === true) {
    return { ...resultOf(), serviceEnv: {} };
  }
  for (const { need } of servers.filter((s) => s.state === 'running' && isDryRun)) {
    log.info('would use', { container: need.container, state: 'running' });
  }
  if (!isDryRun) {
    for (const { need, state, isReady } of servers) {
      if (isReady) {
        continue;
      }
      await waitReady(shell, probe, need, app.dir);
      if (state === 'missing') {
        for (const step of need.server.setup ?? []) {
          const args = [
            'exec',
            need.container,
            ...step.map((a) => fillTemplate(a, need.name, need.server)),
          ];
          if (tryCapture(shell, args, app.dir) === undefined) {
            // Set up already (its data volume outlived an earlier container), or a real failure.
            log.warn('setup step failed', { command: docker(args, need.server.password).text });
          }
        }
      }
      log.info('ready', { container: need.container, was: state });
      ready.add(need.container);
    }
  } else {
    for (const { need } of servers) {
      ready.add(need.container);
    }
  }

  let env: DevResult['env'];
  if (options.isEnv !== false) {
    const merged = mergeEnv(envText, blocks);
    env = { file: envFile, added: merged.added, kept: merged.kept };
    if (!isDryRun && merged.text !== envText) {
      fs.writeFileSync(envFile, merged.text);
    }
    for (const key of merged.added) {
      log.info(isDryRun ? 'would add to .env' : 'added to .env', { key });
    }
    for (const key of merged.kept) {
      log.info('kept in .env', {
        key,
        note: 'set by the developer; the catalog has another value',
      });
    }
  }
  const dashboardServer = needed.find((n) => n.name === catalog.dashboard);
  const dashboard =
    dashboardServer?.server.ui === undefined
      ? undefined
      : fillTemplate(dashboardServer.server.ui, dashboardServer.name, dashboardServer.server);
  if (dashboard !== undefined) {
    log.info(isDryRun ? 'dashboard would be' : 'dashboard', { url: dashboard });
  }
  for (const key of Object.keys(serviceEnv)) {
    log.info('service env', { key, value: serviceEnv[key] });
  }
  return {
    ...resultOf(),
    ...(env === undefined ? {} : { env }),
    serviceEnv,
    ...(dashboard === undefined ? {} : { dashboard }),
  };
}
