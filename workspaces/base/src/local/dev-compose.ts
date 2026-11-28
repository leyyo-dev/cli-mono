import path from 'node:path';
import yaml from 'js-yaml';
import { containerOf, type DevCatalog, type DevServer, fillTemplate } from './dev-catalog.ts';

/**
 * The compose project of `leyyo dev`: the project of leyyo's test containers
 * (`test-containers/compose.yaml` of leyyo/docker-compose), so a container either of them
 * started is the other's too.
 */
export const DEV_COMPOSE_PROJECT = 'leyyo-resources';

/** The compose file `leyyo dev` writes from its catalog, under the home folder. */
export const DEV_COMPOSE_FILE = path.join('.leyyo', 'dev', 'compose.yaml');

/** A compose file: its project, network, services and named volumes. */
export interface DevCompose {
  readonly name: string;
  readonly networks: { readonly default: { readonly name: string } };
  readonly services: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly volumes: Readonly<Record<string, { readonly name: string }>>;
}

/** Fills the placeholders of every text of a value (lists and objects too). */
function fillDeep(value: unknown, name: string, server: DevServer): unknown {
  if (typeof value === 'string') {
    return fillTemplate(value, name, server);
  }
  if (Array.isArray(value)) {
    return value.map((v: unknown) => fillDeep(v, name, server));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, fillDeep(v, name, server)]),
    );
  }
  return value;
}

/** `$` as `$$` in every text: compose reads `$` as a variable of its own. */
function escapeDeep(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$/g, '$$$$');
  }
  if (Array.isArray(value)) {
    return value.map((v: unknown) => escapeDeep(v));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeDeep(v)]));
  }
  return value;
}

/**
 * The compose file of a catalog: one service per server, named after its container, in a
 * profile of the server's name (`ly-postgres` in `postgres`), with its image, platform, command,
 * environment, ports, data (named volumes `{container}-{part}`, or folders under `dataRoot`) and
 * its own `compose` keys; the network of the catalog as the default network. Its services equal
 * those of leyyo's `test-containers/compose.yaml`, so compose takes a container of either as its
 * own.
 * @throws {DeveloperError} `leyyo.cli.dev.bad-placeholder`.
 */
export function devComposeOf(catalog: DevCatalog): DevCompose {
  const services: Record<string, Record<string, unknown>> = {};
  const volumes: Record<string, { name: string }> = {};
  for (const [name, server] of Object.entries(catalog.servers)) {
    const container = containerOf(name, server);
    const fill = (value: unknown): unknown => fillDeep(value, name, server);
    const service: Record<string, unknown> = { image: server.image };
    if (server.platform !== undefined) {
      service['platform'] = server.platform;
    }
    service['container_name'] = container;
    service['profiles'] = [name];
    if (server.command !== undefined) {
      service['command'] = fill(server.command);
    }
    if (server.containerEnv !== undefined) {
      service['environment'] = fill(server.containerEnv);
    }
    service['ports'] = Object.entries(server.ports).map(
      ([inner, outer]) => `${String(outer)}:${inner}`,
    );
    const mounts = Object.entries(server.volumes ?? {}).map(([part, inner]) => {
      if (catalog.dataRoot !== undefined) {
        return `${path.join(catalog.dataRoot, container, part)}:${inner}`;
      }
      const volume = `${container}-${part === '' ? 'data' : part}`;
      volumes[volume] = { name: volume };
      return `${volume}:${inner}`;
    });
    if (mounts.length > 0) {
      service['volumes'] = mounts;
    }
    Object.assign(service, fill(server.compose ?? {}));
    services[container] = escapeDeep(service) as Record<string, unknown>;
  }
  return {
    name: DEV_COMPOSE_PROJECT,
    networks: { default: { name: catalog.network } },
    services,
    volumes,
  };
}

/** The text of a compose file: YAML with every text quoted (`'yes'` stays a text). */
export function devComposeText(compose: DevCompose): string {
  return [
    '# Written by leyyo dev from its catalog and the overrides (~/.leyyo/dev.json, leyyo.dev of',
    '# the last application it ran for); rewritten on every run, so edits here are lost.',
    `# docker compose -p ${DEV_COMPOSE_PROJECT} -f <this file> ps`,
    yaml.dump(compose, { forceQuotes: true, lineWidth: -1, noRefs: true }),
  ].join('\n');
}
