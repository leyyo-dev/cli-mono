import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError, logger } from '@leyyo/core';
import { type Manifest, manifestRef, readManifest } from '@leyyo/cli-manifest';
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
import { serviceOrder } from './service-order.ts';
import { type App, appsOf, pickApp, requireScripts, startEnvOf } from './start.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('Dev'));

/** The host of a service on the developer machine, as `{{host}}` of the catalog. */
const LOCAL_HOST = '127.0.0.1';

/** The variable the OpenTelemetry SDKs read the name of a service from. */
const OTEL_SERVICE_NAME = 'OTEL_SERVICE_NAME';

/** The package whose startup probe says when an application has started. */
const APP_INFRA = '@leyyo/app-infra';

/** What `leyyo dev` of several services was given. */
export interface DevServicesOptions extends Omit<DevOptions, 'workspace'> {
  /** The services to run (folder or package names); every application of the project without it. */
  readonly names?: readonly string[];
  /** How the services run; tests give fake processes and signals. */
  readonly runner?: ServiceRunnerOptions;
  /**
   * Starts a service after the services it calls answer on their ports; `true` by default.
   * With `false` all start at once.
   */
  readonly isOrdered?: boolean;
  /**
   * Starts a service again when its `dev` script ended with another code than 0, after a wait
   * that doubles per crash (`isRestart` of the runner); `false` by default.
   */
  readonly isRestart?: boolean;
}

/** An address a service reads that no service of the run answers at. */
export interface DevOutsideAddress {
  /** The variable the developer sets (in the `.env` of the caller) to reach it. */
  readonly key: string;
  /** The remote that reads the variable, when the sources show one. */
  readonly remote?: string;
  /** The contract the remote calls. */
  readonly contract?: string;
  /** The service `calls` of `leyyo.dev` names for the variable. */
  readonly calls?: string;
  /** Whether the `.env` of the caller or the shell sets the variable. */
  readonly isSet: boolean;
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
  /**
   * The addresses it reads that no service of the run answers at (a service of another
   * repository, one left out of the run): the runner gives none, the developer sets the variable.
   */
  readonly outsideAddresses: readonly DevOutsideAddress[];
  /** The services of the run it starts after: those it was given the address of. */
  readonly after: readonly string[];
  /** Its `OTEL_SERVICE_NAME`: the one of its `.env`, else its package name without the scope. */
  readonly serviceName: string;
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
  /**
   * The services that call each other in a cycle, each cycle as a closed path
   * (`['web', 'orders', 'web']`); they start together.
   */
  readonly cycles: readonly (readonly string[])[];
  /** The services others waited for that were not ready in time; the others started anyway. */
  readonly notReady: readonly string[];
  /**
   * The services others waited for whose port something else held before they were started;
   * they were started all the same and the others without a wait.
   */
  readonly portHeld: readonly string[];
}

/** What a service reads of the others: the addresses given, kept and outside the run. */
interface Addresses {
  readonly given: Record<string, string>;
  readonly kept: string[];
  readonly outside: DevOutsideAddress[];
  /** The names of the services whose address was given. */
  readonly callees: string[];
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

/** A `.env.example` that names the port of a service without a `.env`. */
interface PortExample {
  readonly service: Service;
  readonly file: string;
  readonly port: string;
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
 *   the `.env` of the caller or the shell sets already is left as it is. The addresses are
 *   `http://`: a leyyo server has no setting that makes it serve TLS in development. A remote
 *   or a `calls` entry that no service of the run answers gets no address and is named in the
 *   summary with the variable to set.
 * - Order: a service starts after the services it was given the address of answer on their
 *   ports (`serviceOrder`, `after` of the runner) and, with `@leyyo/app-infra`, their startup probe
 *   no longer answers 503; a cycle is a warning and its members start
 *   together; `isOrdered: false` starts all at once.
 * - `OTEL_SERVICE_NAME` of each process is its package name without the scope (what
 *   `systemInfo.serviceName` of `@leyyo/core` is), unless its `.env` sets the variable.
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
    const order = serviceOrder.of(
      new Map(
        services.map((s) => [
          s.name,
          options.isOrdered === false ? [] : (addresses.get(s.name)?.callees ?? []),
        ]),
      ),
    );

    // One container per server: what an earlier service made ready is used by the later ones.
    const ready = new Set<string>();
    const results: DevServiceResult[] = [];
    for (const service of services) {
      log.info(isStop ? 'service' : 'preparing', { service: service.name, port: service.port });
      const prepared = await devPrepare(shell, service.plan, options, ready);
      const read = addresses.get(service.name);
      results.push({
        name: service.name,
        dir: service.app.dir,
        port: service.port,
        url: service.url,
        addresses: isStop ? {} : (read?.given ?? {}),
        keptAddresses: isStop ? [] : (read?.kept ?? []),
        outsideAddresses: isStop ? [] : (read?.outside ?? []),
        after: isStop ? [] : (order.after.get(service.name) ?? []),
        serviceName: this._serviceNameOf(service),
        prepared,
      });
    }
    if (isStop) {
      return { services: results, exits: [], failed: [], cycles: [], notReady: [], portHeld: [] };
    }
    const isDryRun = options.isDryRun === true;
    this._summarize(results, order.cycles, isDryRun);
    if (isDryRun) {
      return {
        services: results,
        exits: [],
        failed: [],
        cycles: order.cycles,
        notReady: [],
        portHeld: [],
      };
    }

    const specs = results.map((result): ServiceSpec => ({
      name: result.name,
      command: 'npm',
      args: ['run', 'dev'],
      cwd: result.dir,
      env: startEnvOf({
        ...(options.isMigrate === true ? { isMigrate: true } : {}),
        ...(options.isSeed === true ? { isSeed: true } : {}),
        env: {
          ...result.prepared.serviceEnv,
          [OTEL_SERVICE_NAME]: result.serviceName,
          ...result.addresses,
        },
      }) ?? { ...process.env },
      after: result.after,
      port: result.port,
      ...this._startupOf(services.find((s) => s.name === result.name)),
    }));
    const ran = await serviceRunner.run(specs, {
      ...(options.probe === undefined ? {} : { probe: options.probe }),
      ...(options.isRestart === true ? { isRestart: true } : {}),
      ...options.runner,
    });
    return {
      services: results,
      exits: ran.exits,
      failed: ran.exits.filter((e) => e.isFailed).map((e) => e.name),
      ...(ran.stoppedBy === undefined ? {} : { stoppedBy: ran.stoppedBy }),
      cycles: order.cycles,
      notReady: ran.notReady ?? [],
      portHeld: ran.portHeld ?? [],
    };
  }

  /**
   * The start summary: what each service is given, what it waits for, the addresses outside the
   * run with the variable to set, and the cycles.
   */
  private _summarize(
    results: readonly DevServiceResult[],
    cycles: readonly (readonly string[])[],
    isDryRun: boolean,
  ): void {
    for (const result of results) {
      const service = result.name;
      for (const [key, value] of Object.entries(result.addresses)) {
        log.info(isDryRun ? 'would give' : 'address', { service, key, value });
      }
      log.info(isDryRun ? 'would give' : 'service name', {
        service,
        key: OTEL_SERVICE_NAME,
        value: result.serviceName,
      });
      if (result.after.length > 0) {
        log.info(isDryRun ? 'would start after' : 'starts after', {
          service,
          after: result.after,
          note: 'once each answers on its port and has started',
        });
      }
      for (const outside of result.outsideAddresses) {
        const what = {
          service,
          key: outside.key,
          ...(outside.remote === undefined ? {} : { remote: outside.remote }),
          ...(outside.contract === undefined ? {} : { contract: outside.contract }),
          ...(outside.calls === undefined ? {} : { calls: outside.calls }),
        };
        if (outside.isSet) {
          log.info('not in the run; the address the developer set is used', what);
        } else {
          log.warn('not in the run; no address given', {
            ...what,
            fix: `Set ${outside.key}=<the address of the service> in ${path.join(result.dir, '.env')}, or add the service to the run.`,
          });
        }
      }
    }
    for (const cycle of cycles) {
      log.warn('the services call each other; they start together', {
        cycle: cycle.join(' -> '),
        note: 'no order holds for a cycle; a first call may meet a service that still starts',
      });
    }
  }

  /**
   * The `OTEL_SERVICE_NAME` of a service: the one its `.env` sets, else its package name without
   * the scope (as `systemInfo.serviceName`), else its name in the run.
   */
  private _serviceNameOf(service: Service): string {
    const own = envValuesOf(service.plan.envText)[OTEL_SERVICE_NAME];
    if (own !== undefined && own !== '') {
      return own;
    }
    const name = service.app.json.name?.replace(/^@[^/]+\//, '');
    return name === undefined || name === '' ? service.name : name;
  }

  /**
   * The startup probe of a service with `@leyyo/app-infra`, on its internal port when it has one.
   * The context path stands in its code (`contextPath`), so both places are asked: below
   * `PRJ_CONTEXT_PATH` or else the name of the package, as the convention has it, and at the root.
   */
  private _startupOf(service: Service | undefined): Pick<ServiceSpec, 'startup'> {
    if (service?.app.json.dependencies?.[APP_INFRA] === undefined) {
      return {};
    }
    const values = { ...envValuesOf(service.plan.envText), ...process.env };
    const infra = (values['INFRA_HEALTH_PATH'] ?? 'infra').replace(/^\/+|\/+$/g, '');
    const internal = Number(values['SERVER_INTERNAL_PORT']);
    const name =
      values['PRJ_CONTEXT_PATH'] ?? service.app.json.name?.replace(/^@[^/]+\//, '') ?? service.name;
    return {
      startup: {
        port: Number.isInteger(internal) && internal > 0 ? internal : service.port,
        paths: [`/${name}/${infra}/startup`, `/${infra}/startup`],
      },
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
          const examples = this._examplesOf([other, service]);
          throw new DeveloperError(
            'leyyo.cli.dev.port-shared',
            `${other.name} and ${service.name} both listen on ${String(port)}`,
            {
              port,
              services: [other.name, service.name],
              hint: 'leyyo dev runs the services together, each on the port of its own .env; two of them cannot listen on one port.',
              fix: this._portFixOf(service, examples),
              ...(examples.length === 0 ? {} : { examples: examples.map((e) => e.file) }),
            },
          );
        }
        owners.set(port, service);
      }
    }
  }

  /**
   * The `.env.example` files of the services that have no `.env` and whose example names a
   * port: what the developer most likely forgot to copy.
   */
  private _examplesOf(services: readonly Service[]): PortExample[] {
    return services.flatMap((service) => {
      const file = path.join(service.app.dir, '.env.example');
      if (fs.existsSync(path.join(service.app.dir, '.env')) || !fs.existsSync(file)) {
        return [];
      }
      const values = envValuesOf(fs.readFileSync(file, 'utf8'));
      const port = APP_PORT_KEYS.map((key) => values[key]).find(
        (value) => value !== undefined && value !== '',
      );
      return port === undefined ? [] : [{ service, file, port }];
    });
  }

  /**
   * How two services on one port are told apart: the `.env.example` to copy when a service has
   * no `.env` and its example names a port, else a port to set in the `.env` of the second.
   */
  private _portFixOf(second: Service, examples: readonly PortExample[]): string {
    if (examples.length > 0) {
      const copies = examples
        .map((e) => `${e.file} to ${path.join(e.service.app.dir, '.env')} (port ${e.port})`)
        .join(', ');
      return `Copy ${copies}: without a .env the service listens on its default port, not on the one of its .env.example.`;
    }
    return `Give one of them another port: PORT=<a free port> in ${path.join(second.app.dir, '.env')} (PRJ_PORT and SERVER_PORT are read too).`;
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
   * Whether the contract a remote calls (`called`, written in the manifest `from`) is the one a
   * controller serves (`served`, written in the manifest `at`). Both are references
   * (`manifestRef`): the remote names a contract of another package by its FQN or as
   * `@package/Name`, the service that defines it by its name alone. Two services that each keep
   * a copy of the contract file name it by the same local name: they are the same contract,
   * whatever FQN each copy has (`leyyo generate resource` writes one per service, below its namespace).
   */
  private _isSameContract(
    called: string | undefined,
    from: Manifest,
    served: string | undefined,
    at: Manifest,
    manifests: readonly Manifest[],
  ): boolean {
    const a = manifestRef.resolve(called, from, manifests);
    const b = manifestRef.resolve(served, at, manifests);
    if (a === undefined || b === undefined || called === undefined || served === undefined) {
      return false;
    }
    if (manifestRef.isSame(a, b)) {
      return true;
    }
    const areLocal =
      manifestRef.parse(called).kind === 'local' && manifestRef.parse(served).kind === 'local';
    // Of two contracts of one name in a service, the copy is the one in the same file.
    const isShared = [a, b].some((r) => r.isUnclear === true || (r.ref ?? r.name) !== r.name);
    return (
      areLocal &&
      a.name === b.name &&
      (!isShared || (a.entry !== undefined && a.entry.file === b.entry?.file))
    );
  }

  /**
   * The addresses a service gets: of the services its remotes call and of `calls` of its
   * `leyyo.dev`; `kept` are the variables its `.env` or the shell sets to something else.
   */
  private _addressesOf(caller: Service, services: readonly Service[]): Addresses {
    const own = envValuesOf(caller.plan.envText);
    const setOf = (key: string): string | undefined =>
      [own[key], process.env[key]].find((v) => v !== undefined && v !== '');
    const wanted = new Map<string, Service>();
    const outside = new Map<string, DevOutsideAddress>();
    for (const remote of caller.manifest.entries.filter((e) => e.kind === 'remote')) {
      const read = remote.baseUrlConfig;
      if (remote.contract === undefined || read === undefined) {
        continue;
      }
      const key = caller.manifest.entries
        .find(
          (e) => e.kind === 'config' && manifestRef.ofObject(caller.manifest, e) === read.section,
        )
        ?.fields?.find((f) => f.name === read.field)?.env;
      const manifests = services.map((s) => s.manifest);
      const serving = services.filter((s) =>
        s.manifest.entries.some(
          (e) =>
            e.kind === 'controller' &&
            this._isSameContract(
              remote.contract,
              caller.manifest,
              e.contract,
              s.manifest,
              manifests,
            ),
        ),
      );
      // A service that serves the contract itself still calls the other one that does.
      const others = serving.filter((s) => s !== caller);
      const [callee, ...more] = others.length > 0 ? others : serving;
      if (key === undefined) {
        continue;
      }
      if (callee === undefined) {
        // No service of the run serves the contract: another repository, or left out.
        outside.set(key, {
          key,
          remote: remote.name,
          contract: remote.contract,
          isSet: setOf(key) !== undefined,
        });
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
        wanted.delete(key);
        outside.set(key, {
          ...outside.get(key),
          key,
          calls: target,
          isSet: setOf(key) !== undefined,
        });
        continue;
      }
      outside.delete(key);
      wanted.set(key, callee);
    }
    const given: Record<string, string> = {};
    const kept: string[] = [];
    const callees = new Set<string>();
    for (const [key, callee] of wanted) {
      const set = setOf(key);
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
      callees.add(callee.name);
    }
    return { given, kept, outside: [...outside.values()], callees: [...callees] };
  }
}

/** `leyyo dev` of several services. */
export const devServices: DevServices = new DevServicesImpl();
