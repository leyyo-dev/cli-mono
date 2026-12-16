import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import type { Shell } from '../shell.ts';
import { basicKinds } from './basic.kinds.ts';
import { defineKinds } from './define.kinds.ts';
import { Draft, type GeneratedFile } from './draft.ts';
import { graphqlKinds } from './graphql.kinds.ts';
import { httpKinds } from './http.kinds.ts';
import { projectKinds } from './project.kinds.ts';
import { migrateKinds } from './migrate.kinds.ts';
import { securityKinds } from './security.kinds.ts';
import { transportKinds } from './transport.kinds.ts';
import type { Kind } from './kind.ts';
import { valueKinds } from './value.kinds.ts';
import { Workspace } from './workspace.ts';

const KINDS: Readonly<Record<string, Kind>> = {
  ...basicKinds,
  ...valueKinds,
  ...defineKinds,
  ...httpKinds,
  ...transportKinds,
  ...graphqlKinds,
  ...securityKinds,
  ...migrateKinds,
  ...projectKinds,
};

/** What `leyyo generate` did, or would do with `isDryRun`. */
export interface GenerateResult {
  /** The package it wrote into. */
  readonly workspace: string;
  readonly files: readonly GeneratedFile[];
  /** Notes for the developer, e.g. a dependency the new code needs. */
  readonly notes: readonly string[];
}

/** Options of `generate`. */
export interface GenerateOptions {
  /** The flags of the kind: `--parent conflict` → `parent: 'conflict'`. */
  readonly flags?: Readonly<Record<string, string | undefined>>;
  /** Only answers the files, writes nothing. */
  readonly isDryRun?: boolean;
  /** Formats the written files with the project's Prettier when it has one. */
  readonly shell?: Shell;
}

/** The kinds of `leyyo generate` with their descriptions. */
export function generateKinds(): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(KINDS).map(([k, c]) => [k, c.description]));
}

/**
 * Writes the files of a kind (`fqn`, `error`, `dto`, `config`, `validator`, `literal`, `asl`,
 * `contract`, `controller`, `remote`) into the package of `pwd` (`-w` picks the workspace at a monorepo root): the
 * file, its export in `src/index.ts` (published packages), its English text and a test. Nothing
 * is overwritten: when a new file exists already, nothing is written at all.
 * @throws {DeveloperError} `leyyo.cli.generate.unknown-kind`, `leyyo.cli.generate.no-name`,
 * `leyyo.cli.generate.exists` and the errors of the kinds.
 */
export function generate(
  pwd: string,
  kind: string | undefined,
  name: string | undefined,
  options: GenerateOptions = {},
): GenerateResult {
  const generator = kind === undefined ? undefined : KINDS[kind];
  if (generator === undefined) {
    throw new DeveloperError(
      'leyyo.cli.generate.unknown-kind',
      `Unknown kind ${kind ?? '(none)'}; one of: ${Object.keys(KINDS).join(', ')}`,
      {
        kind,
        kinds: Object.keys(KINDS),
        hint: 'leyyo generate writes only the kinds it knows; the first word after generate names one.',
        fix: 'Use one of the listed kinds: leyyo generate <kind> <Name>; leyyo generate help describes each.',
      },
    );
  }
  if (name === undefined || name.trim() === '') {
    throw new DeveloperError(
      'leyyo.cli.generate.no-name',
      `leyyo generate ${kind ?? ''} needs a name`,
      {
        kind,
        hint: 'The name gives the class, file and export names of the generated code.',
        fix: `Add the name after the kind: leyyo generate ${kind ?? '<kind>'} <Name>, e.g. leyyo generate ${kind ?? '<kind>'} Order.`,
      },
    );
  }
  const flags = options.flags ?? {};
  const workspace =
    generator.isRoot === true ? Workspace.root(pwd) : Workspace.find(pwd, flags['workspace']);
  const draft = new Draft();
  const notes: string[] = [];
  generator.run({
    workspace,
    draft,
    name: name.trim(),
    options: flags,
    notes,
    ...(options.isDryRun === true ? { isDryRun: true } : {}),
    ...(options.shell === undefined ? {} : { shell: options.shell }),
  });
  if (options.isDryRun !== true) {
    draft.write();
    try {
      format(workspace.dir, draft.files, options.shell);
    } catch {
      notes.push('Prettier failed on the new files; run npm run fix');
    }
  }
  return { workspace: workspace.name, files: draft.files, notes };
}

/** Formats the files with the Prettier of the project; skipped when it has none. */
function format(dir: string, files: readonly GeneratedFile[], shell: Shell | undefined): void {
  if (shell === undefined) {
    return;
  }
  for (let at = dir; ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, 'node_modules', '.bin', 'prettier'))) {
      shell.run(
        'npx',
        // A step file (`.sql`) has no parser of Prettier: it is left as it was written.
        [
          'prettier',
          '--write',
          '--ignore-unknown',
          '--log-level=warn',
          ...files.map((f) => f.file),
        ],
        at,
      );
      return;
    }
    if (path.dirname(at) === at) {
      return;
    }
  }
}
