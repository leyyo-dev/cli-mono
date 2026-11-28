import fs from 'node:fs';
import net from 'node:net';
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
import { type EnvBlock, mergeEnv } from './dev-env.ts';
import { pickApp, requireScripts, start } from './start.ts';

const log = logger.named('leyyo.cli.Dev');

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

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/** The probe of the process: TCP connections and timers. */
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
  /** The commands, as text (the password as `***`). */
  readonly commands: readonly string[];
}

/** What `leyyo dev` did. */
export interface DevResult {
  readonly app: string;
  readonly servers: readonly DevServerResult[];
  /** `docker network create`, when it was needed. */
  readonly network: readonly string[];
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
function envValuesOf(text: string): Record<string, string> {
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
 * The ports of the application: `appPorts` of the overrides and `PRJ_PORT` / `PORT` /
 * `SERVER_PORT` of its `.env`; 8040, the default of `@leyyo/server`, when none is set.
 */
function appPortsOf(catalog: DevCatalog, envText: string): number[] {
  const env = envValuesOf(envText);
  const fromEnv = ['PRJ_PORT', 'PORT', 'SERVER_PORT']
    .map((k) => Number(env[k]))
    .filter((p) => Number.isInteger(p) && p > 0);
  const ports = [...new Set([...catalog.appPorts, ...fromEnv])];
  return ports.length > 0 ? ports : [DEFAULT_APP_PORT];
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

/** The arguments of `docker run` for a server, as in its catalog entry. */
function runArgsOf(need: Needed, catalog: DevCatalog): string[] {
  const { name, server, container } = need;
  const fill = (text: string): string => fillTemplate(text, name, server);
  const args = ['run', '-d', '--name', container];
  if (server.platform !== undefined) {
    args.push('--platform', server.platform);
  }
  if (server.network === true) {
    args.push('--network', catalog.network);
  }
  for (const [inner, outer] of Object.entries(server.ports)) {
    args.push('-p', `${String(outer)}:${inner}`);
  }
  for (const [part, inner] of Object.entries(server.volumes ?? {})) {
    const source =
      catalog.dataRoot === undefined
        ? `${container}-${part === '' ? 'data' : part}`
        : path.join(catalog.dataRoot, container, part);
    args.push('-v', `${source}:${inner}`);
  }
  args.push(...(server.args ?? []).map(fill));
  for (const [key, value] of Object.entries(server.containerEnv ?? {})) {
    args.push('-e', `${key}=${fill(value)}`);
  }
  args.push(server.image, ...(server.command ?? []).map(fill));
  return args;
}

/** Answers the trimmed output of a docker command, or `undefined` when it failed. */
function tryCapture(shell: Shell, args: readonly string[], cwd: string): string | undefined {
  try {
    return shell.capture('docker', args, cwd, EXEC_TIMEOUT_MS);
  } catch {
    return undefined;
  }
}

/** The state of a container: `docker ps -a` with its exact name. */
function stateOf(shell: Shell, container: string, cwd: string): DevContainerState {
  const state = tryCapture(
    shell,
    ['ps', '-a', '--filter', `name=^${container}$`, '--format', '{{.State}}'],
    cwd,
  );
  if (state === undefined || state === '') {
    return 'missing';
  }
  return state === 'running' ? 'running' : state === 'paused' ? 'paused' : 'stopped';
}

/**
 * The commands that get a container ready (docker catalog `dck.3.2`): a missing image is
 * pulled, a missing container run, a stopped one started, a paused one unpaused; a running one
 * is used as it is. Containers are never stopped, removed or created again (`dck.3.3`).
 */
function commandsOf(
  shell: Shell,
  need: Needed,
  state: DevContainerState,
  catalog: DevCatalog,
  cwd: string,
): DockerCommand[] {
  const { server, container } = need;
  const password = server.password;
  switch (state) {
    case 'running':
      return [];
    case 'stopped':
      return [docker(['start', container])];
    case 'paused':
      return [docker(['unpause', container])];
    case 'missing': {
      const platform = server.platform === undefined ? [] : ['--platform', server.platform];
      const hasImage =
        tryCapture(shell, ['image', 'inspect', '--format', '{{.Id}}', server.image], cwd) !==
        undefined;
      return [
        ...(hasImage ? [] : [docker(['pull', ...platform, server.image])]),
        docker(runArgsOf(need, catalog), password),
      ];
    }
  }
}

/**
 * Waits until a server answers: its first host port accepts connections, then its readiness
 * command (`docker exec`) succeeds.
 * @throws {DevNotReadyError} when it does not within its time.
 */
async function waitReady(shell: Shell, probe: DevProbe, need: Needed, cwd: string): Promise<void> {
  const { name, server, container } = need;
  const seconds = server.ready?.timeoutSec ?? READY_TIMEOUT_SEC;
  const [port] = Object.values(server.ports);
  const command = server.ready?.command?.map((a) => fillTemplate(a, name, server));
  for (let waitedMs = 0; ; waitedMs += READY_STEP_MS) {
    const isOpen = port === undefined || (await probe.isOpen(port));
    if (
      isOpen &&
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
 * The local development environment of one service (`leyyo dev`): gets the containers of its
 * drivers ready with the values of the docker catalog (pull, run, start; never stop or remove),
 * writes the missing variables into its `.env`, starts the trace dashboard, and runs the service
 * as `leyyo start` does, with `OTEL_EXPORTER_OTLP_ENDPOINT` pointing at the dashboard. Ctrl-C
 * stops the service; the containers keep running. `isDryRun` only reports the commands and the
 * `.env` changes.
 * @see OTLP
 * @see OpenTelemetry Specification
 * @throws {DeveloperError} `leyyo.cli.start.no-app`, `leyyo.cli.start.which-app`,
 * `leyyo.cli.start.no-script`, `leyyo.cli.dev.bad-overrides`, `leyyo.cli.dev.unknown-server`,
 * `leyyo.cli.dev.bad-placeholder`, `leyyo.cli.dev.port-taken`, `leyyo.cli.dev.no-docker`.
 * @throws {DevNotReadyError} a container does not answer in time.
 * @throws {CliCommandError} a docker command fails.
 */
export async function dev(
  shell: Shell,
  root: string,
  options: DevOptions = {},
): Promise<DevResult> {
  const probe = options.probe ?? nodeProbe;
  const isDryRun = options.isDryRun === true;
  const app = pickApp(root, options.workspace, 'dev');
  requireScripts(app, ['dev']);
  const json = JSON.parse(fs.readFileSync(path.join(app.dir, 'package.json'), 'utf8')) as AppJson;
  const appName = json.name ?? app.dir;
  const catalog = loadDevCatalog(json.leyyo?.dev, options.home);
  const needed = neededOf(json, catalog, options.isDashboard !== false);
  const envFile = path.join(app.dir, '.env');
  const envText = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
  checkPorts(appPortsOf(catalog, envText), catalog, needed);

  const blocks: EnvBlock[] = [];
  const serviceEnv: Record<string, string> = {};
  const packages = new Set(DEPENDENCY_KINDS.flatMap((k) => Object.keys(json[k] ?? {})));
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
  const network: DockerCommand[] = [];
  if (
    needed.some((n) => n.server.network === true) &&
    (isDocker === undefined ||
      tryCapture(shell, ['network', 'inspect', catalog.network], app.dir) === undefined)
  ) {
    network.push(docker(['network', 'create', catalog.network]));
  }
  const servers = needed.map((need) => {
    const state: DevContainerState =
      isDocker === undefined ? 'missing' : stateOf(shell, need.container, app.dir);
    return { need, state, commands: commandsOf(shell, need, state, catalog, app.dir) };
  });

  for (const command of [...network, ...servers.flatMap((s) => s.commands)]) {
    if (isDryRun) {
      log.info('would run', { command: command.text });
    } else {
      log.info('run', { command: command.text });
      shell.run('docker', command.args, app.dir);
    }
  }
  for (const { need } of servers.filter((s) => s.state === 'running' && isDryRun)) {
    log.info('would use', { container: need.container, state: 'running' });
  }
  if (!isDryRun) {
    for (const { need, state } of servers) {
      await waitReady(shell, probe, need, app.dir);
      if (state === 'missing') {
        for (const step of need.server.setup ?? []) {
          const args = [
            'exec',
            need.container,
            ...step.map((a) => fillTemplate(a, need.name, need.server)),
          ];
          if (tryCapture(shell, args, app.dir) === undefined) {
            // Set up already (its data folder outlived an earlier container), or a real failure.
            log.warn('setup step failed', { command: docker(args, need.server.password).text });
          }
        }
      }
      log.info('ready', { container: need.container, was: state });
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
  const result: DevResult = {
    app: appName,
    servers: servers.map(({ need, state, commands }) => ({
      name: need.name,
      container: need.container,
      state,
      commands: commands.map((c) => c.text),
    })),
    network: network.map((c) => c.text),
    ...(env === undefined ? {} : { env }),
    serviceEnv,
    ...(dashboard === undefined ? {} : { dashboard }),
  };
  if (!isDryRun) {
    start(shell, root, {
      ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
      ...(options.isMigrate === true ? { isMigrate: true } : {}),
      ...(options.isSeed === true ? { isSeed: true } : {}),
      env: serviceEnv,
    });
  }
  return result;
}
