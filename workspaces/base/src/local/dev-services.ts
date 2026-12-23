import path from 'node:path';
import { DeveloperError, logger } from '@leyyo/core';
import { type Manifest, readManifest } from '@leyyo/cli-manifest';
import type { Shell } from '../shell.ts';
import {
  APP_PORT_KEYS,
  type DevOptions,
  type DevPlan,
  devPlanOf,
  devPrepare,
  type DevResult,
  envValuesOf,
} from './dev.ts';
import {
  type ServiceExit,
  serviceRunner,
  type ServiceRunnerOptions,
  type ServiceSpec,
} from './service-runner.ts';
import { type App, appsOf, pickApp, requireScripts, startEnvOf } from './start.ts';

const log = logger.named('leyyo.cli.Dev');

/** The host of a service on the developer machine, as `{{host}}` of the catalog. */
const LOCAL_HOST = '127.0.0.1';

/** What `leyyo dev` of several services was given. */
export interface DevServicesOptions extends Omit<DevOptions, 'workspace'> {
  /** The services to run (folder or package names); every application of the project without it. */
  readonly names?: readonly string[];
  /** How the services run; tests give fake processes and signals. */
  readonly runner?: ServiceRunnerOptions;
}

/** One service of the run: where it listens and the addresses it was given. */
export interface DevServiceResult {
  /** Its name in the lines: its folder, or its package name when several share the folder name. */
  readonly name: string;
  readonly dir: string;
  readonly port: number;
  /** Its local address, `http://127.0.0.1:<port>`. */
  readonly url: string;
  /**
   * The addresses of the services it calls, by the variable that holds each, given through the
   * environment of its process.
   */
  readonly addresses: Readonly<Record<string, string>>;
  /** The variables of an address its `.env` or the shell sets already; left as they are. */
  readonly keptAddresses: readonly string[];
  /** What `leyyo dev` did for its servers and its `.env`. */
  readonly prepared: DevResult;
}

/** What `leyyo dev` of several services did. */
export interface DevServicesResult {
  readonly services: readonly DevServiceResult[];
  /** How the services ended; empty for a dry run and `--stop`. */
  readonly exits: readonly ServiceExit[];
  /** The names of the services that ended on their own with another code than 0. */
  readonly failed: readonly string[];
  /** The signal that stopped the run, when one did. */
  readonly stoppedBy?: NodeJS.Signals;
}

/** A service being read: its application, its sources and its plan. */
interface Service {
  readonly name: string;
  readonly app: App;
  readonly manifest: Manifest;
  readonly plan: DevPlan;
  readonly port: number;
  readonly url: string;
}

/** Runs the applications of a monorepo together with their servers. */
export interface DevServices {
  /**
   * The local development environment of several services (`leyyo dev` at the root of a
   * monorepo, cli-22).
   * @throws {DeveloperError} `leyyo.cli.start.no-app`, `leyyo.cli.start.which-app`,
   * `leyyo.cli.start.no-script`, `leyyo.cli.dev.port-shared`, `leyyo.cli.dev.server-differs`
   * and those of `dev`.
   * @throws {DevNotReadyError} a container does not answer in time.
   * @throws {CliCommandError} a docker command fails.
   */
  run(shell: Shell, root: string, options?: DevServicesOptions): Promise<DevServicesResult>;
}

/**
 * `leyyo dev` of several services: the applications of a monorepo (all of them, or those named),
 * each prepared as `leyyo dev` prepares one (its servers through the compose project, its
 * `.env`), a container that several need made ready once; then every `dev` script runs, each
 * with the addresses of the services it calls in its environment, their lines merged in the
 * terminal (`serviceRunner`).
 *
 * - Ports: each service keeps the port of its `.env` (`PRJ_PORT`, `PORT`, `SERVER_PORT`), else
 *   `appPorts`, else the default its config section names, else 8040. Two services on one port
 *   stop the command before anything starts.
 * - Addresses: a remote whose `baseUrl` reads a config section
 *   (`() => config.get(OrderRemoteConfig).baseUrl`) gets the URL of the one service of the run
 *   whose controller serves its contract, in the variable of that field
 *   (`ORDER_REMOTE_BASE_URL`); `calls` of `leyyo.dev` names what cannot be read so. A variable
 *   the `.env` of the caller or the shell sets already is left as it is.
 */
class DevServicesImpl implements DevServices {
  async run(
    shell: Shell,
    root: string,
    options: DevServicesOptions = {},
  ): Promise<DevServicesResult> {
    const isStop = options.isStop === true;
    const services = this._services(root, options);
    if (!isStop) {
      this._checkPorts(services);
    }
    this._checkServers(services);
    const addresses = new Map(services.map((s) => [s.name, this._addressesOf(s, services)]));

    // One container per server: what an earlier service made ready is used by the later ones.
    const ready = new Set<string>();
    const results: DevServiceResult[] = [];
    for (const service of services) {
      log.info(isStop ? 'service' : 'preparing', { service: service.name, port: service.port });
      const prepared = await devPrepare(shell, service.plan, options, ready);
      const { given, kept } = addresses.get(service.name) ?? { given: {}, kept: [] };
      results.push({
        name: service.name,
        dir: service.app.dir,
        port: service.port,
        url: service.url,
        addresses: isStop ? {} : given,
        keptAddresses: isStop ? [] : kept,
        prepared,
      });
    }
    if (isStop || options.isDryRun === true) {
      for (const result of isStop ? [] : results) {
        for (const [key, value] of Object.entries(result.addresses)) {
          log.info('would give', { service: result.name, key, value });
        }
      }
      return { services: results, exits: [], failed: [] };
    }

    const specs = results.map((result): ServiceSpec => {
      for (const [key, value] of Object.entries(result.addresses)) {
        log.info('address', { service: result.name, key, value });
      }
      return {
        name: result.name,
        command: 'npm',
        args: ['run', 'dev'],
        cwd: result.dir,
        env: startEnvOf({
          ...(options.isMigrate === true ? { isMigrate: true } : {}),
          ...(options.isSeed === true ? { isSeed: true } : {}),
          env: { ...result.prepared.serviceEnv, ...result.addresses },
        }) ?? { ...process.env },
      };
    });
    const ran = await serviceRunner.run(specs, options.runner);
    return {
      services: results,
      exits: ran.exits,
      failed: ran.exits.filter((e) => e.isFailed).map((e) => e.name),
      ...(ran.stoppedBy === undefined ? {} : { stoppedBy: ran.stoppedBy }),
    };
  }

  /** The services of the run, read: those named, else every application of the project. */
  private _services(root: string, options: DevServicesOptions): Service[] {
    const picked =
      options.names === undefined || options.names.length === 0
        ? appsOf(root)
        : options.names.map((name) => pickApp(root, name, 'dev'));
    const apps = [...new Map(picked.map((a) => [a.dir, a])).values()];
    if (apps.length === 0) {
      // The error of one service: no application here.
      pickApp(root, undefined, 'dev');
    }
    const folders = apps.map((a) => path.basename(a.dir));
    return apps.map((app, index) => {
      requireScripts(app, ['dev']);
      const folder = folders[index] ?? '';
      const isShared = folders.filter((f) => f === folder).length > 1;
      const name = isShared && app.json.name !== undefined ? app.json.name : folder;
      const manifest = this._manifestOf(app, name);
      const plan = devPlanOf(app, options, this._defaultPortOf(manifest));
      const [port = 0] = plan.ports;
      return { name, app, manifest, plan, port, url: `http://${LOCAL_HOST}:${String(port)}` };
    });
  }

  /** The sources of a service, read statically; one that cannot be read gives no addresses. */
  private _manifestOf(app: App, name: string): Manifest {
    try {
      return readManifest(app.dir);
    } catch (e) {
      log.warn('the sources of the service could not be read; it gets and gives no address', {
        service: name,
        cause: e instanceof Error ? e.message : String(e),
      });
      return { entries: [] } as unknown as Manifest;
    }
  }

  /**
   * The port an application listens on when its `.env` names none: the initial value of the
   * config field one of the port keys belongs to (`port = 3000` of `PrjConfig`, `PRJ_PORT`).
   */
  private _defaultPortOf(manifest: Manifest): number | undefined {
    const fields = manifest.entries
      .filter((e) => e.kind === 'config')
      .flatMap((e) => e.fields ?? []);
    for (const key of APP_PORT_KEYS) {
      const port = Number(fields.find((f) => f.env === key)?.initial);
      if (Number.isInteger(port) && port > 0) {
        return port;
      }
    }
    return undefined;
  }

  /**
   * Stops before anything starts when two services listen on one port.
   * @throws {DeveloperError} `leyyo.cli.dev.port-shared`.
   */
  private _checkPorts(services: readonly Service[]): void {
    const owners = new Map<number, Service>();
    for (const service of services) {
      for (const port of service.plan.ports) {
        const other = owners.get(port);
        if (other !== undefined && other !== service) {
          throw new DeveloperError(
            'leyyo.cli.dev.port-shared',
            `${other.name} and ${service.name} both listen on ${String(port)}`,
            {
              port,
              services: [other.name, service.name],
              hint: 'leyyo dev runs the services together, each on the port of its own .env; two of them cannot listen on one port.',
              fix: `Give one of them another port: PORT=<a free port> in ${path.join(service.app.dir, '.env')} (PRJ_PORT and SERVER_PORT are read too).`,
            },
          );
        }
        owners.set(port, service);
      }
    }
  }

  /**
   * Stops before anything starts when two services override one server differently: the
   * container is one, made as the first names it and never made again.
   * @throws {DeveloperError} `leyyo.cli.dev.server-differs`.
   */
  private _checkServers(services: readonly Service[]): void {
    const seen = new Map<string, { service: Service; text: string }>();
    for (const service of services) {
      for (const need of service.plan.needed) {
        const text = JSON.stringify(need.server);
        const other = seen.get(need.container);
        if (other !== undefined && other.text !== text) {
          throw new DeveloperError(
            'leyyo.cli.dev.server-differs',
            `${other.service.name} and ${service.name} set the server ${need.name} differently`,
            {
              server: need.name,
              container: need.container,
              services: [other.service.name, service.name],
              hint: 'The services of a run share one container per server; leyyo.dev of each package.json is laid over the catalog for its own service, so two that change one server must change it alike.',
              fix: `Make servers.${need.name} of leyyo.dev the same in both package.json files, or move it to ~/.leyyo/dev.json, which holds for every service.`,
            },
          );
        }
        seen.set(need.container, { service, text });
      }
    }
  }

  /**
   * The addresses a service gets: of the services its remotes call and of `calls` of its
   * `leyyo.dev`; `kept` are the variables its `.env` or the shell sets to something else.
   */
  private _addressesOf(
    caller: Service,
    services: readonly Service[],
  ): { given: Record<string, string>; kept: string[] } {
    const wanted = new Map<string, Service>();
    for (const remote of caller.manifest.entries.filter((e) => e.kind === 'remote')) {
      const read = remote.baseUrlConfig;
      if (remote.contract === undefined || read === undefined) {
        continue;
      }
      const key = caller.manifest.entries
        .find((e) => e.kind === 'config' && e.name === read.section)
        ?.fields?.find((f) => f.name === read.field)?.env;
      const serving = services.filter((s) =>
        s.manifest.entries.some((e) => e.kind === 'controller' && e.contract === remote.contract),
      );
      // A service that serves the contract itself still calls the other one that does.
      const others = serving.filter((s) => s !== caller);
      const [callee, ...more] = others.length > 0 ? others : serving;
      if (key === undefined || callee === undefined) {
        continue;
      }
      if (more.length > 0) {
        log.warn('several services serve the contract; no address given', {
          service: caller.name,
          remote: remote.name,
          contract: remote.contract,
          services: [callee, ...more].map((s) => s.name),
          fix: `Name the one it calls in leyyo.dev of its package.json: { "calls": { "${key}": "${callee.name}" } }.`,
        });
        continue;
      }
      wanted.set(key, callee);
    }
    for (const [key, target] of Object.entries(caller.plan.catalog.calls)) {
      const callee = services.find(
        (s) =>
          s.name === target || s.app.json.name === target || path.basename(s.app.dir) === target,
      );
      if (callee === undefined) {
        log.info('a called service is not part of this run', {
          service: caller.name,
          key,
          calls: target,
        });
        wanted.delete(key);
        continue;
      }
      wanted.set(key, callee);
    }
    const own = envValuesOf(caller.plan.envText);
    const given: Record<string, string> = {};
    const kept: string[] = [];
    for (const [key, callee] of wanted) {
      const set = [own[key], process.env[key]].find((v) => v !== undefined && v !== '');
      if (set !== undefined && set !== callee.url) {
        kept.push(key);
        log.info('kept', {
          service: caller.name,
          key,
          note: `set by the developer; ${callee.name} runs at ${callee.url}`,
        });
        continue;
      }
      given[key] = callee.url;
    }
    return { given, kept };
  }
}

/** `leyyo dev` of several services. */
export const devServices: DevServices = new DevServicesImpl();
