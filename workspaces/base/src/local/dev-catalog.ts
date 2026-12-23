import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeveloperError } from '@leyyo/core';

/** The catalog of `leyyo dev` that the CLI ships: the servers and the drivers that need them. */
const CATALOG_FILE = fileURLToPath(new URL('../assets/dev/catalog.json', import.meta.url));

/** The user file of `leyyo dev`: `~/.leyyo/dev.json`, the same shape as `leyyo.dev`. */
export const DEV_USER_FILE = path.join('.leyyo', 'dev.json');

/** How `leyyo dev` waits for a server: its port, then this command (`docker exec`), if any. */
export interface DevReady {
  /** Runs in the container (`docker exec <name> ...`) until it succeeds. */
  readonly command?: readonly string[];
  /** How long to wait at most; 120 seconds by default. */
  readonly timeoutSec?: number;
}

/**
 * A server of the catalog: one container, `ly-{name}` by default. Texts may hold placeholders:
 * `{{name}}` (the container), `{{host}}` (`127.0.0.1`), `{{user}}`, `{{password}}`,
 * `{{passwordUrl}}` (percent-encoded for a URL), `{{database}}` and `{{port:<container port>}}`
 * (its host port).
 */
export interface DevServer {
  readonly description?: string;
  /** The container name; `ly-{name}` by default. */
  readonly container?: string;
  /** The image with a pinned tag, as in the docker catalog. */
  readonly image: string;
  /** `linux/amd64` for an image that has no arm64 build. */
  readonly platform?: string;
  /** The ports: container port -> host port. */
  readonly ports: Readonly<Record<string, number>>;
  readonly user?: string;
  readonly password?: string;
  readonly database?: string;
  /**
   * The data paths: a part -> its path in the container. Each is the named volume
   * `{container}-{part}` (`''` is `{container}-data`), or, with a `dataRoot`, the folder
   * `{dataRoot}/{container}/{part}`.
   */
  readonly volumes?: Readonly<Record<string, string>>;
  /** The environment of the container (`environment` of its compose service). */
  readonly containerEnv?: Readonly<Record<string, string>>;
  /** The command after the image. */
  readonly command?: readonly string[];
  /**
   * More keys of its compose service, as compose writes them (`hostname`, `entrypoint`,
   * `healthcheck`, `mem_limit`, `ulimits`); they win over the keys made from the fields above.
   * With a `healthcheck`, `leyyo dev` waits for the container to be healthy.
   */
  readonly compose?: Readonly<Record<string, unknown>>;
  readonly ready?: DevReady;
  /** Commands run once in a container that was just created (`docker exec`). */
  readonly setup?: readonly (readonly string[])[];
  /** Variables the service gets from this server, besides those of its drivers. */
  readonly serviceEnv?: Readonly<Record<string, string>>;
  /** The address of its web UI, printed when it is ready. */
  readonly ui?: string;
}

/** A driver package and the server it needs, with the variables it reads. */
export interface DevDriver {
  readonly server: string;
  readonly env: Readonly<Record<string, string>>;
}

/** What the user file and the project's `leyyo.dev` may set; each part is optional. */
export interface DevOverrides {
  /** A folder for the data of the containers, bound instead of their named volumes (`~/docker-data`). */
  readonly dataRoot?: string;
  /** The Docker network of the containers (`ly`), the default network of the compose project. */
  readonly network?: string;
  /** Servers to change (only the fields given) or to add (with an image and ports). */
  readonly servers?: Readonly<Record<string, Partial<DevServer>>>;
  /** Drivers to add or to change. */
  readonly drivers?: Readonly<Record<string, DevDriver>>;
  /** Servers the service needs besides those its drivers name. */
  readonly add?: readonly string[];
  /** Servers the service does not need, though its drivers name them. */
  readonly remove?: readonly string[];
  /** The ports the application listens on (8040, the default of `@leyyo/server`, without it). */
  readonly appPorts?: readonly number[];
  /**
   * The services this one calls that `leyyo dev` cannot read from its remotes: the variable that
   * holds the address of a service -> that service (its folder or package name). With several
   * services running together the variable gets the local URL of the service.
   */
  readonly calls?: Readonly<Record<string, string>>;
}

/** The catalog after the user file and the project's `leyyo.dev` were laid over it. */
export interface DevCatalog {
  /** The folder of the data folders, `~` expanded; `undefined` for named volumes. */
  readonly dataRoot: string | undefined;
  readonly network: string;
  /** The server of the trace dashboard. */
  readonly dashboard: string;
  readonly servers: Readonly<Record<string, DevServer>>;
  readonly drivers: Readonly<Record<string, DevDriver>>;
  readonly add: readonly string[];
  readonly remove: readonly string[];
  readonly appPorts: readonly number[];
  /** The variable of an address -> the service it is the address of (`calls` of the overrides). */
  readonly calls: Readonly<Record<string, string>>;
}

interface CatalogFile {
  readonly network: string;
  readonly dashboard: string;
  readonly servers: Readonly<Record<string, DevServer>>;
  readonly drivers: Readonly<Record<string, DevDriver>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads an override (the user file, `leyyo.dev`): an object of the known parts.
 * @throws {DeveloperError} `leyyo.cli.dev.bad-overrides`.
 */
function overridesOf(value: unknown, source: string): DevOverrides {
  const known = [
    'dataRoot',
    'network',
    'servers',
    'drivers',
    'add',
    'remove',
    'appPorts',
    'calls',
  ] as const;
  const bad = (reason: string): DeveloperError =>
    new DeveloperError('leyyo.cli.dev.bad-overrides', `${source}: ${reason}`, {
      source,
      hint: `leyyo dev lays ${source} over its catalog; it is an object of ${known.join(', ')}.`,
      fix: 'Correct it, e.g. { "servers": { "postgres": { "ports": { "5432": 5433 } } }, "add": ["redis"] }.',
    });
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw bad('not an object');
  }
  const unknown = Object.keys(value).filter((k) => !(known as readonly string[]).includes(k));
  if (unknown.length > 0) {
    throw bad(`unknown keys ${unknown.join(', ')}`);
  }
  for (const key of ['servers', 'drivers', 'calls'] as const) {
    if (value[key] !== undefined && !isRecord(value[key])) {
      throw bad(`${key} is not an object`);
    }
  }
  for (const key of ['add', 'remove', 'appPorts'] as const) {
    if (value[key] !== undefined && !Array.isArray(value[key])) {
      throw bad(`${key} is not a list`);
    }
  }
  return value;
}

/** Lays one server override over a server: the fields given replace, ports and maps merge (`compose` by its keys). */
function mergeServer(base: DevServer | undefined, over: Partial<DevServer>): Partial<DevServer> {
  if (base === undefined) {
    return over;
  }
  return {
    ...base,
    ...over,
    ports: { ...base.ports, ...over.ports },
    ...(base.containerEnv !== undefined || over.containerEnv !== undefined
      ? { containerEnv: { ...base.containerEnv, ...over.containerEnv } }
      : {}),
    ...(base.serviceEnv !== undefined || over.serviceEnv !== undefined
      ? { serviceEnv: { ...base.serviceEnv, ...over.serviceEnv } }
      : {}),
    ...(base.compose !== undefined || over.compose !== undefined
      ? { compose: { ...base.compose, ...over.compose } }
      : {}),
  };
}

/** `~` and `~/x` as the home folder. */
function expandHome(dir: string, home: string): string {
  return dir === '~' ? home : dir.startsWith('~/') ? path.join(home, dir.slice(2)) : dir;
}

/**
 * Reads a JSON file of `leyyo dev`; a missing file is `undefined`.
 * @throws {DeveloperError} `leyyo.cli.dev.bad-overrides` when it is not JSON.
 */
function readJsonFile(file: string): unknown {
  if (!fs.existsSync(file)) {
    return undefined;
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (e) {
    throw DeveloperError.from(e, `${file} is not JSON`, {
      $code: 'leyyo.cli.dev.bad-overrides',
      source: file,
      hint: 'leyyo dev reads its user file as JSON, the same shape as leyyo.dev of package.json.',
      fix: `Correct ${file}, or remove it to use the catalog as it is.`,
    });
  }
}

/**
 * The catalog of `leyyo dev`: the one the CLI ships, the user file `~/.leyyo/dev.json` laid over
 * it, then `leyyo.dev` of the application's package.json (`project`). Servers are checked
 * after the merge: each needs an image and ports.
 * @throws {DeveloperError} `leyyo.cli.dev.bad-overrides`.
 */
export function loadDevCatalog(project: unknown, home: string = os.homedir()): DevCatalog {
  const file = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8')) as CatalogFile;
  const userFile = path.join(home, DEV_USER_FILE);
  const layers = [
    overridesOf(readJsonFile(userFile), userFile),
    overridesOf(project, 'leyyo.dev of package.json'),
  ];
  const servers: Record<string, Partial<DevServer>> = { ...file.servers };
  const drivers: Record<string, DevDriver> = { ...file.drivers };
  let dataRoot: string | undefined;
  let network = file.network;
  const add: string[] = [];
  const remove: string[] = [];
  const appPorts: number[] = [];
  const calls: Record<string, string> = {};
  for (const layer of layers) {
    dataRoot = layer.dataRoot ?? dataRoot;
    network = layer.network ?? network;
    for (const [name, over] of Object.entries(layer.servers ?? {})) {
      servers[name] = mergeServer(servers[name] as DevServer | undefined, over);
    }
    Object.assign(drivers, layer.drivers);
    add.push(...(layer.add ?? []));
    remove.push(...(layer.remove ?? []));
    appPorts.push(...(layer.appPorts ?? []));
    Object.assign(calls, layer.calls);
  }
  for (const [name, server] of Object.entries(servers)) {
    if (typeof server.image !== 'string' || !isRecord(server.ports)) {
      throw new DeveloperError(
        'leyyo.cli.dev.bad-overrides',
        `The server ${name} has no image or ports`,
        {
          server: name,
          hint: 'A server that is not in the catalog of leyyo dev is added with all it needs: at least an image and its ports.',
          fix: `Give ${name} an image and its ports: { "servers": { "${name}": { "image": "${name}:1", "ports": { "1234": 1234 } } } }.`,
        },
      );
    }
  }
  return {
    dataRoot: dataRoot === undefined ? undefined : expandHome(dataRoot, home),
    network,
    dashboard: file.dashboard,
    servers: servers as Record<string, DevServer>,
    drivers,
    add,
    remove,
    appPorts,
    calls,
  };
}

/** The container name of a server: its own, or `ly-{name}`. */
export function containerOf(name: string, server: DevServer): string {
  return server.container ?? `ly-${name}`;
}

/** The value of a placeholder (`user`, `port` with its container port, ...) of a server. */
function placeholderOf(
  key: string,
  port: string | undefined,
  name: string,
  server: DevServer,
): string | undefined {
  switch (key) {
    case 'name':
      return containerOf(name, server);
    case 'host':
      return '127.0.0.1';
    case 'user':
      return server.user;
    case 'password':
      return server.password;
    case 'passwordUrl':
      return server.password === undefined ? undefined : encodeURIComponent(server.password);
    case 'database':
      return server.database;
    case 'port':
      return port === undefined ? undefined : server.ports[port]?.toString();
    default:
      return undefined;
  }
}

/**
 * Fills the placeholders of a text with the values of a server.
 * @throws {DeveloperError} `leyyo.cli.dev.bad-placeholder`.
 */
export function fillTemplate(text: string, name: string, server: DevServer): string {
  return text.replace(/\{\{([a-zA-Z]+)(?::(\d+))?\}\}/g, (whole, key: string, port?: string) => {
    const value = placeholderOf(key, port, name, server);
    if (value === undefined) {
      throw new DeveloperError(
        'leyyo.cli.dev.bad-placeholder',
        `${whole} of the server ${name} has no value`,
        {
          server: name,
          placeholder: whole,
          hint: 'A placeholder names a field of its server (user, password, database) or one of its container ports.',
          fix: `Give the server ${name} the field, or the port in its ports, in ~/.leyyo/dev.json or leyyo.dev of package.json.`,
        },
      );
    }
    return value;
  });
}
