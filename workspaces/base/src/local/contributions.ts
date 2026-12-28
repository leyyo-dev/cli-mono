import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { dependencyFile, installedDir, packageJson, readManifest } from '@leyyo/cli-manifest';
import { NO_TIMEOUT, type Shell } from '../shell.ts';

/**
 * A command a package of the project brings to the CLI (the leyyo rule `prd.4.2`), declared in
 * its package.json: `"leyyo": { "cli": { "entry": "./dist/cli.js", "commands": { "openapi": {
 * "description": "...", "covers": ["@leyyo/common-http"] } } } }`.
 */
export interface Contribution {
  readonly command: string;
  /** The package that brings it. */
  readonly pkg: string;
  /** The folder of that package in the project's `node_modules`. */
  readonly dir: string;
  /** Its entry, a file of that folder. */
  readonly entry: string;
  readonly description: string;
  /** The packages whose areas it reads. */
  readonly covers: readonly string[];
}

/**
 * The commands the leyyo packages bring, by the package that brings each: a project without it is
 * told what to add (`prd.4.3`, `prd.4.5`).
 */
const KNOWN_CONTRIBUTIONS: Readonly<Record<string, string>> = {
  openapi: '@leyyo/doc-openapi',
  asyncapi: '@leyyo/doc-asyncapi',
  schemas: '@leyyo/doc',
  template: '@leyyo/template',
};

/**
 * The commands the packages of the project bring: every dependency of `dirs` (and of the root
 * above them) whose package.json declares `leyyo.cli`, read without loading any code.
 */
export function contributionsOf(dirs: readonly string[], root: string): Contribution[] {
  // Each from the first package that declares it: npm may nest a copy in one workspace only.
  const names = new Map<string, string>();
  for (const from of new Set([...dirs, root])) {
    const json = packageJson.read(from);
    for (const deps of [json?.dependencies, json?.devDependencies, json?.peerDependencies]) {
      for (const name of Object.keys(deps ?? {})) {
        const dir = names.has(name) ? undefined : installedDir(from, name);
        if (dir !== undefined) {
          names.set(name, dir);
        }
      }
    }
  }
  const out: Contribution[] = [];
  for (const [pkg, dir] of [...names].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const json = dependencyFile.read(dir, 'package.json');
    const cli = (json?.['leyyo'] as { cli?: unknown } | undefined)?.cli as
      | { entry?: unknown; commands?: Record<string, { description?: unknown; covers?: unknown }> }
      | undefined;
    if (cli === undefined || typeof cli.entry !== 'string') {
      continue;
    }
    for (const [command, spec] of Object.entries(cli.commands ?? {})) {
      out.push({
        command,
        pkg,
        dir,
        entry: path.join(dir, cli.entry),
        description: typeof spec.description === 'string' ? spec.description : `(${pkg})`,
        covers: Array.isArray(spec.covers) ? spec.covers.map(String) : [],
      });
    }
  }
  return out;
}

/** The developer error for a command a known package brings, when the project lacks it. */
export function missingContribution(command: string): DeveloperError | undefined {
  const pkg = KNOWN_CONTRIBUTIONS[command];
  return pkg === undefined
    ? undefined
    : new DeveloperError(
        'leyyo.cli.contribution-missing',
        `leyyo ${command} comes with ${pkg}, which this project does not have`,
        {
          command,
          package: pkg,
          hint: 'A command that loads the code of the project comes with the package of its capability, from the project itself (the leyyo rule prd.4.2); the CLI keeps none of its own.',
          fix: `Add it as a development dependency: leyyo add ${pkg} --dev, then run leyyo ${command} again.`,
        },
      );
}

/** What `runContribution` takes. */
export interface ContributionRun {
  /** The words and flags that followed the command, as given. */
  readonly args: readonly string[];
  /** The package folders of the project whose sources are read. */
  readonly dirs: readonly string[];
  /** The folder the entry runs in, the project's root. */
  readonly root: string;
  /** Builds the project first (`npm run build`). */
  readonly isBuild: boolean;
}

/**
 * Runs the entry of a contribution in a process of its own in the project's folder, so the
 * project's own packages (one `@leyyo/core`) run it. It gets the command, its arguments, the
 * definitions read from the sources and the project's name, version and description in a JSON
 * file in the project's `node_modules/.cache/leyyo/`, named by its first argument
 * (`apiDocCli.request()` of `@leyyo/doc` reads it), so the entry reads no environment variable
 * (the leyyo rule env.1.2). `LEYYO_CLI_REQUEST` names it too, for entries of packages installed
 * before 2026-12-14.
 */
export function runContribution(
  shell: Shell,
  contribution: Contribution,
  run: ContributionRun,
): void {
  if (run.isBuild) {
    shell.run('npm', ['run', 'build'], run.root);
  }
  const definitions = run.dirs.flatMap((dir) =>
    readManifest(dir).entries.map((e) => ({ kind: e.kind, name: e.name, dir, file: e.file })),
  );
  const own = (packageJson.read(run.dirs.length === 1 ? (run.dirs[0] ?? run.root) : run.root) ??
    {}) as Readonly<Record<string, unknown>>;
  const project = Object.fromEntries(
    ['name', 'version', 'description']
      .filter((k) => typeof own[k] === 'string')
      .map((k) => [k, own[k]]),
  );
  const file = contributionFile(run.root);
  fs.writeFileSync(
    file,
    JSON.stringify({ command: contribution.command, args: run.args, definitions, project }),
  );
  try {
    // A contributed command (a doc server, a watcher) runs as long as it needs.
    shell.run(
      process.execPath,
      [contribution.entry, file],
      run.root,
      { ...process.env, LEYYO_CLI_REQUEST: file },
      NO_TIMEOUT,
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** How long a request file stays before the next run counts it as left behind: a day. */
const REQUEST_STALE_MS = 24 * 60 * 60 * 1000;

/**
 * A new file for a run (its request, a result it writes) in the project's `node_modules/.cache/leyyo/`, not in the temp folder of the
 * machine: when Ctrl-C kills the CLI while the entry runs, its `finally` never runs, and the file
 * it leaves stays in the project (`leyyo clean --modules` takes it). The files of runs a day ago or
 * earlier are removed first, so they never pile up.
 */
export function contributionFile(root: string): string {
  const folder = path.join(root, 'node_modules', '.cache', 'leyyo');
  fs.mkdirSync(folder, { recursive: true });
  const now = Date.now();
  for (const name of fs.readdirSync(folder)) {
    const old = path.join(folder, name);
    // A file another run removes at the same time has no stat; it is gone either way.
    const mtimeMs = fs.statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? now;
    if (name.startsWith('cli-request-') && now - mtimeMs >= REQUEST_STALE_MS) {
      fs.rmSync(old, { force: true });
    }
  }
  return path.join(folder, `cli-request-${String(process.pid)}-${randomUUID()}.json`);
}
