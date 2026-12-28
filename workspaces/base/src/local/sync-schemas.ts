import fs from 'node:fs';
import path from 'node:path';
import type { ManifestEntry } from '@leyyo/cli-manifest';
import type { Shell } from '../shell.ts';
import {
  contributionFile,
  contributionsOf,
  missingContribution,
  runContribution,
} from './contributions.ts';
import { syncDefaults } from './sync-default.ts';
import type { SyncPackage } from './sync-kinds.ts';
import type { SyncDefinition } from './sync-server.ts';

/** The command of `@leyyo/doc` that writes the schemas. */
const COMMAND = 'schemas';

/** Where and how the schemas are made. */
export interface SyncSchemaRun {
  readonly root: string;
  readonly shell: Shell;
  /** Every kind was asked for: a project without `@leyyo/doc` is told, not refused. */
  readonly isAll: boolean;
}

/**
 * The JSON Schemas of the DTOs and entities of a package for `leyyo sync schemas`. A manifest knows
 * the fields by their type names only; what a type, a validator or a pipe says of its values is
 * code, so the project's own `@leyyo/doc` makes them (the leyyo rule `prd.4.2`), as at run time.
 */
export interface SyncSchemas {
  /**
   * The definitions of a package; `undefined` when they cannot be made and `isAll` says to go on.
   * @throws {DeveloperError} `leyyo.cli.contribution-missing` without `@leyyo/doc`.
   */
  of(
    pkg: SyncPackage,
    warn: (line: string) => void,
    run: SyncSchemaRun,
  ): SyncDefinition[] | undefined;
}

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The keywords that hold schemas by a name, and those whose names are the ones of fields. */
const NAMED = ['properties', '$defs', 'patternProperties'];
/** The keywords that hold one schema or a list of them, of the same value or of its parts. */
const NESTED = [
  'items',
  'prefixItems',
  'additionalProperties',
  'propertyNames',
  'contains',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
];

class SyncSchemasImpl implements SyncSchemas {
  of(
    pkg: SyncPackage,
    warn: (line: string) => void,
    run: SyncSchemaRun,
  ): SyncDefinition[] | undefined {
    const entries = pkg.manifest.entries.filter(
      (e): e is ManifestEntry & { fqn: string } =>
        (e.kind === 'dto' || e.kind === 'entity') && e.isExported && e.fqn !== undefined,
    );
    if (entries.length === 0) {
      return [];
    }
    const schemas = this._read(pkg, run);
    if (schemas === undefined) {
      warn('its schemas are left out: they are made by @leyyo/doc (leyyo add @leyyo/doc --dev)');
      return undefined;
    }
    return entries.flatMap((e) => {
      const schema = schemas[e.fqn];
      if (!isObject(schema)) {
        warn(`${e.name}: @leyyo/doc wrote no schema of it, so it is left out`);
        return [];
      }
      const hidden = new Set<string>();
      const cleaned = this._clean(schema, '', hidden);
      for (const field of hidden) {
        warn(
          `${e.name}: ${field} looks like a credential: its default is not sent; mark the field @Secret()`,
        );
      }
      return [{ name: e.fqn, definition: { kind: e.kind, schema: cleaned } }];
    });
  }

  /** The schemas by FQN as the project's `@leyyo/doc` writes them; `undefined` without it. */
  private _read(pkg: SyncPackage, run: SyncSchemaRun): Json | undefined {
    const contribution = contributionsOf([pkg.dir], run.root).find((c) => c.command === COMMAND);
    if (contribution === undefined) {
      const missing = missingContribution(COMMAND);
      if (run.isAll || missing === undefined) {
        return undefined;
      }
      throw missing;
    }
    const file = contributionFile(run.root);
    try {
      runContribution(run.shell, contribution, {
        args: ['--out', path.resolve(file)],
        dirs: [pkg.dir],
        root: run.root,
        isBuild: false,
      });
      return JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  /**
   * A schema without the values that may be a credential: a field only read (`writeOnly`,
   * `@Secret()`) or named like one keeps neither default nor examples, any other no default that
   * looks like one. `hidden` takes the fields that are not marked.
   */
  private _clean(schema: Json, field: string, hidden: Set<string>): Json {
    const isMarked = schema['writeOnly'] === true;
    const isNamed = syncDefaults.isSecretName(field);
    const clean = (value: unknown, name: string): unknown =>
      Array.isArray(value)
        ? value.map((v) => clean(v, name))
        : isObject(value)
          ? this._clean(value, name, hidden)
          : value;
    const parts = Object.entries(schema).flatMap(([key, value]): [string, unknown][] => {
      if (key === 'default' && (isMarked || isNamed || syncDefaults.isSecret(value))) {
        if (!isMarked) {
          hidden.add(field);
        }
        return [];
      }
      if (key === 'examples' && (isMarked || isNamed)) {
        return [];
      }
      if (NAMED.includes(key) && isObject(value)) {
        return [
          [
            key,
            Object.fromEntries(
              Object.entries(value).map(([name, v]) => [
                name,
                clean(v, key === 'properties' ? name : ''),
              ]),
            ),
          ],
        ];
      }
      return [[key, NESTED.includes(key) ? clean(value, field) : value]];
    });
    return Object.fromEntries(parts);
  }
}

/** The JSON Schemas `leyyo sync schemas` registers. */
export const syncSchemas: SyncSchemas = new SyncSchemasImpl();
