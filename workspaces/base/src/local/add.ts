import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { Workspace } from '../generate/workspace.ts';
import type { Shell } from '../shell.ts';
import { ENTRY_FILE, entryImports, HOST_PACKAGES } from './entry-imports.ts';
import { jsonFile } from './json-file.ts';
import {
  HEADER_READER,
  PLATFORM_PACKAGE,
  platformPresets,
  TRUSTED_PROXIES,
} from './platform-presets.ts';

/** A dependency `addPackage` wrote. */
export interface AddedDependency {
  readonly name: string;
  readonly range: string;
  /** The package.json fields it went into. */
  readonly kinds: readonly string[];
}

/** What `addPackage` did. */
export interface AddResult {
  /** The package it was added to. */
  readonly workspace: string;
  readonly added: readonly AddedDependency[];
  /**
   * The host packages whose `import '<name>';` it wrote into the entry of an application
   * (`src/main.ts`): `@leyyo/graphql-http`, `@leyyo/graphql-ws`, which only an import loads.
   */
  readonly imported: readonly string[];
  /** What the developer does next, e.g. attach a provider. */
  readonly notes: readonly string[];
}

/** Options of `addPackage`. */
export interface AddOptions {
  /** The workspace at the root of a monorepo (`-w`). */
  readonly workspace?: string;
  /** Runs `npm install`; `true` by default. */
  readonly isInstall?: boolean;
  /** A dev dependency only: a tool, a package for the tests (`--dev`). */
  readonly isDev?: boolean;
}

type Json = Record<string, unknown>;

const SPEC = /^(@[a-z0-9-]+\/[a-z0-9.-]+|[a-z0-9][a-z0-9.-]*)(?:@(.+))?$/;
/** How deep the peers of added packages are followed. */
const MAX_ROUNDS = 3;

/** The root of the monorepo of a package, or the package itself. */
function rootOf(dir: string): string {
  try {
    return Workspace.root(dir).dir;
  } catch {
    return dir;
  }
}

/** The folder of an installed package, looked up from `dir` up to the root. */
function installedDir(dir: string, root: string, name: string): string | undefined {
  for (let at = dir; ; at = path.dirname(at)) {
    const candidate = path.join(at, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
    if (at === root || path.dirname(at) === at) {
      return undefined;
    }
  }
}

/** The provider classes an installed package exports: `export declare class XProvider extends`. */
function providersOf(dir: string | undefined): string[] {
  const dist = dir === undefined ? undefined : path.join(dir, 'dist');
  if (dist === undefined || !fs.existsSync(dist)) {
    return [];
  }
  const found = new Set<string>();
  for (const file of fs.readdirSync(dist, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.d.ts')) {
      continue;
    }
    const text = fs.readFileSync(path.join(dist, file), 'utf8');
    if (!text.includes('static create(')) {
      continue;
    }
    for (const match of text.matchAll(/export declare class (\w+Provider) extends/g)) {
      found.add(match[1] ?? '');
    }
  }
  return [...found].filter((p) => p !== '').sort();
}

/**
 * What an application does once `@leyyo/platform` is added (cli-925): the package only holds the
 * catalog and the presets, so the note names the import of a preset and its reader,
 * `@leyyo/caller-ip`, with the install when the application lacks it.
 */
function platformNote(json: Json): string {
  const isRead = ['dependencies', 'devDependencies'].some(
    (kind) => (json[kind] as Json | undefined)?.[HEADER_READER] !== undefined,
  );
  const modules = platformPresets
    .ids()
    .map((id) => platformPresets.find(id)?.preset?.module ?? '')
    .join(', ');
  return `import the preset of the platform the application deploys to in its entry (one of ${modules}); only ${HEADER_READER} reads the header a preset names${isRead ? '' : ` (leyyo add ${HEADER_READER})`}: add its reader for every call (import { CallerIp } from '${HEADER_READER}'; pipeline.use(registry.get(CallerIp));) and set ${TRUSTED_PROXIES} in the deployment; leyyo doctor checks all three`;
}

/**
 * Adds packages to the package of `pwd` (`-w` at a monorepo root): to a published component as
 * a peer and a dev dependency (`one`), to anything else as a dependency, with `^<latest>` of the
 * registry unless the name carries a range (`@leyyo/log-pino@^4.1.0`). `specs` is one name or
 * several (`leyyo add a b c`); with `isDev` they are dev dependencies only. Every name is checked before anything is written. The `@leyyo`
 * peers they need and the package lacks are added the same way; then `npm install` at the root.
 * A provider is noted with the line that attaches it. A host package that only an import loads
 * (`@leyyo/graphql-http`, `@leyyo/graphql-ws`) gets `import '<name>';` in the entry of an
 * application (`src/main.ts`, after its last import), also when it was a dependency already; a
 * component gets none, the application that uses it imports the host. `@leyyo/platform` added to
 * an application is noted with what makes a preset work: its import, `@leyyo/caller-ip` and
 * `CALLER_IP_TRUSTED_PROXIES` (cli-925).
 * @throws {DeveloperError} `leyyo.cli.add.invalid-name` (also for no name at all),
 * `leyyo.cli.add.not-found` (not in the registry), and the errors of finding the workspace.
 */
export function addPackage(
  shell: Shell,
  pwd: string,
  specs: string | readonly string[] | undefined,
  options: AddOptions = {},
): AddResult {
  const list = typeof specs === 'string' ? [specs] : (specs ?? []);
  const parsed: (readonly [string, string | undefined])[] = [];
  for (const spec of list.length === 0 ? [undefined] : list) {
    const match = SPEC.exec((spec ?? '').trim());
    if (match === null) {
      throw new DeveloperError(
        'leyyo.cli.add.invalid-name',
        `Not a package name: "${spec ?? ''}"`,
        {
          spec,
          hint: 'leyyo add takes npm package names, each optionally with a range: lowercase, an optional @scope/, then @<range>.',
          fix: 'Name the packages: leyyo add @leyyo/log-pino or leyyo add @leyyo/log-pino@^4.1.0 @leyyo/sql [-w <workspace>].',
        },
      );
    }
    const [, name = '', range] = match;
    if (!parsed.some(([n]) => n === name)) {
      parsed.push([name, range]);
    }
  }
  const workspace = Workspace.find(pwd, options.workspace);
  const root = rootOf(workspace.dir);
  const file = path.join(workspace.dir, 'package.json');
  const kinds =
    options.isDev === true
      ? ['devDependencies']
      : workspace.isPublished
        ? ['peerDependencies', 'devDependencies']
        : ['dependencies'];
  const added: AddedDependency[] = [];
  const rangeOf = (name: string, given: string | undefined): string => {
    if (given !== undefined) {
      return given;
    }
    let version: string;
    try {
      version = shell.capture('npm', ['view', name, 'version', '--loglevel', 'error'], root);
    } catch {
      version = '';
    }
    if (!/^\d+\.\d+\.\d+/.test(version)) {
      throw new DeveloperError('leyyo.cli.add.not-found', `${name} is not in the registry`, {
        name,
        hint: 'Without a range, leyyo add takes the latest version from the registry npm is configured with (npm view <name> version).',
        fix: `Check the spelling of ${name} and the registry of the project's .npmrc (npm view ${name} version), or give a range: ${name}@^1.0.0.`,
      });
    }
    return `^${version}`;
  };
  const uses = (json: Json, name: string): boolean =>
    ['dependencies', 'peerDependencies', 'devDependencies'].some(
      (k) => (json[k] as Json | undefined)?.[name] !== undefined,
    );
  let wanted: (readonly [string, string | undefined])[] = parsed;
  for (let round = 0; round < MAX_ROUNDS && wanted.length > 0; round++) {
    const json = jsonFile.read(file) ?? {};
    const fresh = wanted.filter(([name]) => !uses(json, name) && name !== json['name']);
    for (const [name, given] of fresh) {
      const range = rangeOf(name, given);
      for (const kind of kinds) {
        json[kind] = Object.fromEntries(
          Object.entries({ ...(json[kind] as Json | undefined), [name]: range }).sort(([a], [b]) =>
            a.localeCompare(b, 'en'),
          ),
        );
      }
      added.push({ name, range, kinds });
    }
    if (fresh.length === 0) {
      break;
    }
    fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
    if (options.isInstall === false) {
      break;
    }
    shell.run('npm', ['install'], root);
    wanted = fresh.flatMap(([name]) =>
      Object.keys(
        (jsonFile.read(path.join(installedDir(workspace.dir, root, name) ?? '', 'package.json'))?.[
          'peerDependencies'
        ] ?? {}) as Json,
      )
        .filter((peer) => peer.startsWith('@leyyo/'))
        .map((peer) => [peer, undefined] as const),
    );
  }
  const notes = added.flatMap((a) =>
    providersOf(installedDir(workspace.dir, root, a.name)).map(
      (p) =>
        `set up the provider at start: import { ${p} } from '${a.name}'; ${p}.create(); (attached when the application starts)`,
    ),
  );
  const hosts = workspace.isPublished
    ? []
    : parsed.map(([name]) => name).filter((name) => HOST_PACKAGES.includes(name));
  const imported = hosts.filter((name) => entryImports.add(workspace.dir, name));
  if (!fs.existsSync(path.join(workspace.dir, ENTRY_FILE))) {
    notes.push(
      ...hosts.map(
        (name) =>
          `load the host at start: write import '${name}'; into the entry of the application`,
      ),
    );
  }
  if (!workspace.isPublished && parsed.some(([name]) => name === PLATFORM_PACKAGE)) {
    notes.push(platformNote(jsonFile.read(file) ?? {}));
  }
  return { workspace: workspace.name, added, imported, notes };
}
