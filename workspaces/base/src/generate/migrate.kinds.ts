import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import type { Kind, KindInput } from './kind.ts';
import { baseWordsOf } from './names.ts';

/** The environments (`DEPLOY_ENV`) a seed file may be for. */
const ENVIRONMENTS = ['development', 'test', 'staging', 'production'] as const;

/** The option a step file needs, or a developer error that says how to give it. */
function techOf(input: KindInput, kind: string): string {
  const tech = input.options['tech'];
  if (tech === undefined || !/^[a-z][a-z0-9-]*$/.test(tech)) {
    throw new DeveloperError(
      'leyyo.cli.generate.no-tech',
      `A ${kind} file needs the type of its connection: --tech postgres`,
      {
        tech,
        hint: `The ${kind} files of a connection live in a folder of its type and its name (src/assets/${kind}s/{tech}/{connection}), so the generator must know the type.`,
        fix: `Name it: leyyo generate ${kind} ${input.name} --tech postgres [--connection main]`,
      },
    );
  }
  return tech;
}

/**
 * Drafts the next step file of a folder: `{prefix}{version}__{name}.{ext}`, the version one above
 * the highest of the files there (three digits at least), the name in snake case.
 */
function draftStep(input: KindInput, kind: string, prefix: string, folder: string): void {
  const extension = input.options['ext'] ?? 'sql';
  const pattern = new RegExp(`^${prefix}(\\d+)__`);
  const versions = (fs.existsSync(folder) ? fs.readdirSync(folder) : []).map((name) =>
    Number(pattern.exec(name)?.[1] ?? 0),
  );
  const version = Math.max(0, ...versions) + 1;
  const name = baseWordsOf(input.name, kind).join('_');
  const file = path.join(
    folder,
    `${prefix}${String(version).padStart(3, '0')}__${name}.${extension}`,
  );
  const mark = extension === 'sql' || extension === 'cql' ? '--' : '//';
  input.draft.create(
    file,
    [
      `${mark} ${name.replaceAll('_', ' ')}: the ${kind} ${String(version)} of this connection.`,
      `${mark} It runs once and is never changed after it ran: a change is a new file with the next version.`,
      '',
    ].join('\n'),
  );
  input.notes.push(
    `a step in code (${kind}s.define) of the same connection must not have the version ${String(version)}; list what would run with --dry-run of the migrate task`,
  );
}

/**
 * The next migration file of a connection: `leyyo generate migration create-orders --tech
 * postgres` writes `src/assets/migrations/postgres/main/V001__create_orders.sql`.
 */
const migration: Kind = {
  description:
    'The next migration file of a connection (src/assets/migrations/{tech}/{connection}/V{n}__{name}.sql): --tech <type> [--connection main] [--ext sql]',
  /**
   *
   */
  run: (input) => {
    const tech = techOf(input, 'migration');
    const connection = input.options['connection'] ?? 'main';
    draftStep(
      input,
      'migration',
      'V',
      input.workspace.src('assets', 'migrations', tech, connection),
    );
  },
};

/**
 * The next seed file of a connection for an environment: `leyyo generate seed demo-customers
 * --tech postgres --environment development`.
 */
const seed: Kind = {
  description:
    'The next seed file of a connection for an environment (src/assets/seeds/{tech}/{connection}/{environment}/S{n}__{name}.sql): --tech <type> [--environment development] [--connection main] [--ext sql]',
  /**
   *
   */
  run: (input) => {
    const tech = techOf(input, 'seed');
    const connection = input.options['connection'] ?? 'main';
    const environment = input.options['environment'] ?? 'development';
    if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-environment',
        `A seed is for ${ENVIRONMENTS.join(', ')}, not for ${environment}`,
        {
          environment,
          environments: [...ENVIRONMENTS],
          hint: 'The seeds of a connection run by DEPLOY_ENV, each environment from a folder of its own.',
          fix: `Pick one: leyyo generate seed ${input.name} --tech ${tech} --environment development`,
        },
      );
    }
    draftStep(
      input,
      'seed',
      'S',
      input.workspace.src('assets', 'seeds', tech, connection, environment),
    );
  },
};

/** The kinds of the migrations and seeds of a data source: `migration`, `seed`. */
export const migrateKinds: Readonly<Record<string, Kind>> = {
  migration,
  seed,
};
