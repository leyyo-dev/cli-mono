import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { Workspace } from '../generate/workspace.ts';
import type { Shell } from '../shell.ts';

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
  /** What the developer does next, e.g. attach a provider. */
  readonly notes: readonly string[];
}

/** Options of `addPackage`. */
export interface AddOptions {
  /** The workspace at the root of a monorepo (`-w`). */
  readonly workspace?: string;
  /** Runs `npm install`; `true` by default. */
  readonly isInstall?: boolean;
}

type Json = Record<string, unknown>;

const SPEC = /^(@[a-z0-9-]+\/[a-z0-9.-]+|[a-z0-9][a-z0-9.-]*)(?:@(.+))?$/;
/** How deep the peers of added packages are followed. */
const MAX_ROUNDS = 3;

function readJson(file: string): Json | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
  } catch {
    return undefined;
  }
}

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
 * Adds a package to the package of `pwd` (`-w` at a monorepo root): to a published component as
 * a peer and a dev dependency (`one`), to anything else as a dependency, with `^<latest>` of the
 * registry unless the name carries a range (`@leyyo/log-pino@^4.1.0`). The `@leyyo` peers it
 * needs and the package lacks are added the same way; then `npm install` at the root. A
 * provider is noted with the line that attaches it.
 * @throws {DeveloperError} `leyyo.cli.add.invalid-name`, `leyyo.cli.add.not-found` (not in the
 * registry), and the errors of finding the workspace.
 */
export function addPackage(
  shell: Shell,
  pwd: string,
  spec: string | undefined,
  options: AddOptions = {},
): AddResult {
  const match = SPEC.exec((spec ?? '').trim());
  const [, first = '', firstRange] = match ?? [];
  if (match === null) {
    throw new DeveloperError('leyyo.cli.add.invalid-name', `Not a package name: "${spec ?? ''}"`, {
      spec,
      hint: 'leyyo add takes an npm package name, optionally with a range: lowercase, an optional @scope/, then @<range>.',
      fix: 'Name the package: leyyo add @leyyo/log-pino or leyyo add @leyyo/log-pino@^4.1.0 [-w <workspace>].',
    });
  }
  const workspace = Workspace.find(pwd, options.workspace);
  const root = rootOf(workspace.dir);
  const file = path.join(workspace.dir, 'package.json');
  const kinds = workspace.isPublished ? ['peerDependencies', 'devDependencies'] : ['dependencies'];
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
  let wanted: (readonly [string, string | undefined])[] = [[first, firstRange]];
  for (let round = 0; round < MAX_ROUNDS && wanted.length > 0; round++) {
    const json = readJson(file) ?? {};
    const fresh = wanted.filter(([name]) => !uses(json, name) && name !== json['name']);
    for (const [name, given] of fresh) {
      const range = rangeOf(name, given);
      for (const kind of kinds) {
        json[kind] = Object.fromEntries(
          Object.entries({ ...(json[kind] as Json | undefined), [name]: range }).sort(([a], [b]) =>
            a.localeCompare(b),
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
        (readJson(path.join(installedDir(workspace.dir, root, name) ?? '', 'package.json'))?.[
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
  return { workspace: workspace.name, added, notes };
}
