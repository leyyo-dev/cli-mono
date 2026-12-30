import fs from 'node:fs';
import { fieldDefaults } from '@leyyo/cli-manifest';
import { DeveloperError } from '@leyyo/core';
import type { Shell } from '../shell.ts';
import { contributions, type Contribution } from './contributions.ts';
import type { SyncPackage } from './sync-kinds.ts';
import type { SyncDefinition } from './sync-server.ts';

/** The command of the CLI the kinds belong to. */
const COMMAND = 'sync';

/** Where and how the definitions of a bound kind are made. */
export interface SyncBoundRun {
  readonly root: string;
  readonly shell: Shell;
  /** Every kind was asked for: a project without the package of one is told, not refused. */
  readonly isAll: boolean;
  /** The options given, by name; each kind gets its own. */
  readonly options: Readonly<Record<string, string | undefined>>;
}

/** A kind that comes with a package, for the listing of `leyyo sync` and its help. */
export interface SyncBoundKind {
  readonly word: string;
  readonly summary: string;
  readonly pkg: string;
  /** A leyyo package brings it that this project does not have. */
  readonly isMissing: boolean;
}

/**
 * The kinds of `leyyo sync` that packages bring (the leyyo rule `cli.4`): `schema` of `@leyyo/doc`. A
 * manifest knows the fields by their type names only; what a type, a validator or a pipe says of its
 * values is code, so the project's own package makes the definitions, as at run time.
 */
export interface SyncBoundKinds {
  /**
   * The kinds the packages in `dirs` bring, and those of leyyo packages they lack.
   * @throws {DeveloperError} `leyyo.cli.contribution-clash` when two packages bring one word.
   */
  of(dirs: readonly string[], root: string): SyncBoundKind[];
  /**
   * The definitions of a kind in a package, without what looks like a credential; `undefined` when
   * they cannot be made and `isAll` says to go on.
   * @throws {DeveloperError} `leyyo.cli.contribution-missing` without the package of the kind,
   * `leyyo.cli.sync.no-result` when its entry wrote no definitions.
   */
  definitions(
    word: string,
    pkg: SyncPackage,
    warn: (line: string) => void,
    run: SyncBoundRun,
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

class SyncBoundKindsImpl implements SyncBoundKinds {
  of(dirs: readonly string[], root: string): SyncBoundKind[] {
    const all = contributions.of(dirs, root);
    const words = all.flatMap((c) =>
      c.command === COMMAND && c.kind !== undefined ? [c.kind] : [],
    );
    const bound = [...new Set(words)].flatMap((word) => {
      const kind = contributions.find(all, COMMAND, word);
      return kind === undefined
        ? []
        : [{ word, summary: kind.summary, pkg: kind.pkg, isMissing: false }];
    });
    const missing = contributions.known.flatMap(({ command, kind, summary, pkg }) =>
      command === COMMAND && kind !== undefined && !bound.some((b) => b.word === kind)
        ? [{ word: kind, summary: summary ?? '', pkg, isMissing: true }]
        : [],
    );
    return [...bound, ...missing];
  }

  definitions(
    word: string,
    pkg: SyncPackage,
    warn: (line: string) => void,
    run: SyncBoundRun,
  ): SyncDefinition[] | undefined {
    const kind = contributions.find(contributions.of([pkg.dir], run.root), COMMAND, word);
    const known = contributions.known.find((k) => k.command === COMMAND && k.kind === word);
    const reads = (kind ?? known)?.reads;
    const hasAny = (e: { readonly kind: string; readonly isExported?: boolean }): boolean =>
      e.isExported === true && reads?.includes(e.kind) === true;
    if (reads !== undefined && !pkg.manifest.entries.some(hasAny)) {
      return [];
    }
    if (kind === undefined) {
      const missing = contributions.missing(COMMAND, word);
      if (missing !== undefined && !run.isAll) {
        throw missing;
      }
      warn(
        known === undefined
          ? `its ${word} definitions are left out: it does not have the package that makes them`
          : `its ${word} definitions are left out: they are made by ${known.pkg} (leyyo add ${known.pkg} --dev)`,
      );
      return undefined;
    }
    return Object.entries(this._read(kind, pkg, run)).map(([name, definition]) => {
      const hidden = new Set<string>();
      const cleaned = this._cleanDefinition(definition, hidden);
      for (const field of hidden) {
        warn(
          `${name}: ${field} looks like a credential: its value is not sent; mark the field @Secret()`,
        );
      }
      return { name, definition: cleaned };
    });
  }

  /** The definitions as the entry of the package writes them. */
  private _read(
    kind: Contribution,
    pkg: SyncPackage,
    run: SyncBoundRun,
  ): Readonly<Record<string, Json>> {
    const options = Object.entries(kind.options).flatMap(
      ([name, { value }]): [string, string | true][] => {
        const given = run.options[name];
        return given === undefined ? [] : [[name, value === undefined ? true : given]];
      },
    );
    const file = contributions.file(run.root);
    try {
      contributions.run(run.shell, kind, {
        words: [],
        options: Object.fromEntries(options),
        dirs: [pkg.dir],
        root: run.root,
        isBuild: false,
        result: file,
      });
      const result: unknown = fs.existsSync(file)
        ? JSON.parse(fs.readFileSync(file, 'utf8'))
        : undefined;
      if (!isObject(result) || !Object.values(result).every(isObject)) {
        throw new DeveloperError(
          'leyyo.cli.sync.no-result',
          `${kind.pkg} wrote no definitions for leyyo sync ${kind.kind ?? ''}`,
          {
            package: kind.pkg,
            kind: kind.kind,
            hint: 'The entry of a kind writes { <name>: <definition> } as JSON to the file "result" of its request, also when there are none ({}): no file never means none, which would mark everything on the server unused.',
            fix: `Correct the entry of ${kind.pkg}, or update the package: leyyo update.`,
          },
        );
      }
      return result as Readonly<Record<string, Json>>;
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  /** A definition without credentials: `schema` as a JSON Schema, any other part by its value. */
  private _cleanDefinition(definition: Json, hidden: Set<string>): Json {
    return Object.fromEntries(
      Object.entries(definition).flatMap(([key, value]): [string, unknown][] => {
        if (key === 'schema' && isObject(value)) {
          return [[key, this._clean(value, '', hidden)]];
        }
        if (isObject(value)) {
          return [[key, this._cleanDefinition(value, hidden)]];
        }
        if (
          fieldDefaults.isSecret(value) ||
          (typeof value === 'string' && fieldDefaults.isSecretName(key))
        ) {
          hidden.add(key);
          return [];
        }
        return [[key, value]];
      }),
    );
  }

  /**
   * A schema without the values that may be a credential: a field only read (`writeOnly`,
   * `@Secret()`) or named like one keeps neither default nor examples, any other no default that
   * looks like one. `hidden` takes the fields that are not marked.
   */
  private _clean(schema: Json, field: string, hidden: Set<string>): Json {
    const isMarked = schema['writeOnly'] === true;
    const isNamed = fieldDefaults.isSecretName(field);
    const clean = (value: unknown, name: string): unknown =>
      Array.isArray(value)
        ? value.map((v) => clean(v, name))
        : isObject(value)
          ? this._clean(value, name, hidden)
          : value;
    const parts = Object.entries(schema).flatMap(([key, value]): [string, unknown][] => {
      if (key === 'default' && (isMarked || isNamed || fieldDefaults.isSecret(value))) {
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

/** The kinds of `leyyo sync` that packages bring. */
export const syncBoundKinds: SyncBoundKinds = new SyncBoundKindsImpl();
