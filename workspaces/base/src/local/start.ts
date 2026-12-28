import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { NO_TIMEOUT, type Shell } from '../shell.ts';
import { packageJson, packageTypes, projectWorkspaces } from '@leyyo/cli-manifest';

interface AppJson {
  readonly name?: string;
  readonly keywords?: readonly string[];
  readonly scripts?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
}

/** An application of a project: its folder and package.json. */
export interface App {
  readonly dir: string;
  readonly json: AppJson;
}

/** The applications of a project: its workspaces (or itself) of an application type. */
export function appsOf(root: string): App[] {
  return projectWorkspaces.dirsOf(root).flatMap((dir) => {
    const json = packageJson.read(dir) as AppJson | undefined;
    return json?.keywords?.some((k) => packageTypes.services.includes(k)) === true
      ? [{ dir, json }]
      : [];
  });
}

/** The package folders `-w` names (`projectWorkspaces.named`); a single package goes by its own. */
function namedDirs(root: string, workspace: string): string[] {
  if (projectWorkspaces.isRoot(root)) {
    return projectWorkspaces.named(root, workspace).map((f) => path.join(root, f));
  }
  return [packageJson.read(root)?.name, path.basename(root)].includes(workspace) ? [root] : [];
}

/**
 * The one application of a project that `leyyo start` or `leyyo run` works on; `workspace`
 * picks one when there are several (its folder, its path or its package name).
 * @throws {DeveloperError} `leyyo.cli.start.no-app`, `leyyo.cli.start.which-app`.
 */
export function pickApp(
  root: string,
  workspace: string | undefined,
  command: 'start' | 'run' | 'dev' | 'explain' | 'catalog',
): App {
  const apps = appsOf(root);
  const picked =
    workspace === undefined ? apps : apps.filter((a) => namedDirs(root, workspace).includes(a.dir));
  if (picked.length === 0) {
    throw new DeveloperError(
      'leyyo.cli.start.no-app',
      `No application (${packageTypes.services.join(', ')}) ${workspace === undefined ? 'in' : `named ${workspace} in`} ${root}`,
      {
        root,
        workspace,
        hint: `leyyo ${command} runs a workspace (or the project) whose package.json keywords hold ${packageTypes.services.join(' or ')}.`,
        fix: `Pass the folder or package name of an application with -w, or add x-bare-app or x-nest-app to the keywords of its package.json.`,
      },
    );
  }
  const [app] = picked;
  if (app === undefined || picked.length > 1) {
    // A folder name several of them share picks none of them: those go by their package name
    // (cli-712).
    const folders = picked.map((a) => path.basename(a.dir));
    const labels = picked.map((a, index) => {
      const folder = folders[index] ?? '';
      const isShared = folders.filter((f) => f === folder).length > 1;
      return isShared && a.json.name !== undefined ? a.json.name : folder;
    });
    throw new DeveloperError(
      'leyyo.cli.start.which-app',
      `Several applications; pick one with -w: ${labels.join(', ')}`,
      {
        apps: picked.map((a) => a.json.name),
        hint: `leyyo ${command} runs one application; with several it does not guess which. -w takes a folder name or a package name; a folder name several applications share picks none of them.`,
        fix: `Name one with -w: leyyo ${command} -w ${labels[0] ?? '<workspace>'}.`,
      },
    );
  }
  return app;
}

/**
 * Stops when the application lacks one of the scripts `leyyo start` runs.
 * @throws {DeveloperError} `leyyo.cli.start.no-script`.
 */
export function requireScripts(app: App, scripts: readonly string[]): void {
  const missing = scripts.filter((s) => app.json.scripts?.[s] === undefined);
  if (missing.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.start.no-script',
      `${app.json.name ?? app.dir} has no ${missing.join(', ')} script`,
      {
        app: app.json.name,
        scripts: missing,
        hint: 'leyyo start runs the dev script; with --prod it runs build and then start.',
        fix: `Add the missing scripts to the package.json of ${app.json.name ?? app.dir}, a dev script that runs the sources in watch mode, or build and start for --prod.`,
      },
    );
  }
}

/** The areas of `@leyyo/migrate` whose `*_MIGRATE_ON_START` and `*_SEED_ON_START` start sets. */
const MIGRATE_AREAS = [
  'SQL',
  'DOCUMENT',
  'WIDECOLUMN',
  'GRAPHDB',
  'COLUMNAR',
  'SEARCH',
  'VECTOR',
  'TIMESERIES',
] as const;

/** What `leyyo start` was given. */
export interface StartOptions {
  /** The application when the project has several (its folder, its path or its package name). */
  readonly workspace?: string;
  /** Builds the application and runs its `start` script instead of `dev`. */
  readonly isProd?: boolean;
  /**
   * Runs the migrations of every area at bootstrap: `SQL_MIGRATE_ON_START=true` and
   * `DOCUMENT_MIGRATE_ON_START=true`, `WIDECOLUMN_MIGRATE_ON_START=true`, `GRAPHDB_MIGRATE_ON_START=true`,
   * `COLUMNAR_MIGRATE_ON_START=true`, `SEARCH_MIGRATE_ON_START=true`,
   * `VECTOR_MIGRATE_ON_START=true`, `TIMESERIES_MIGRATE_ON_START=true` (`--migrate`).
   */
  readonly isMigrate?: boolean;
  /**
   * Runs the seeds of every area at bootstrap: `SQL_SEED_ON_START=true` and
   * `DOCUMENT_SEED_ON_START=true`, `WIDECOLUMN_SEED_ON_START=true`, `GRAPHDB_SEED_ON_START=true`,
   * `COLUMNAR_SEED_ON_START=true`, `SEARCH_SEED_ON_START=true`,
   * `VECTOR_SEED_ON_START=true`, `TIMESERIES_SEED_ON_START=true` (`--seed`).
   */
  readonly isSeed?: boolean;
  /** More variables for the application (not its build); `leyyo dev` gives the OTLP endpoint. */
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * The environment of the application `leyyo start` runs: the one of the process with `env` and
 * the `*_MIGRATE_ON_START` / `*_SEED_ON_START` of `isMigrate` / `isSeed`; `undefined` when
 * nothing is added to the environment of the process.
 */
export function startEnvOf(
  options: Pick<StartOptions, 'isMigrate' | 'isSeed' | 'env'>,
): NodeJS.ProcessEnv | undefined {
  return options.isMigrate === true || options.isSeed === true || options.env !== undefined
    ? {
        ...process.env,
        ...options.env,
        ...(options.isMigrate === true
          ? Object.fromEntries(MIGRATE_AREAS.map((a) => [`${a}_MIGRATE_ON_START`, 'true']))
          : {}),
        ...(options.isSeed === true
          ? Object.fromEntries(MIGRATE_AREAS.map((a) => [`${a}_SEED_ON_START`, 'true']))
          : {}),
      }
    : undefined;
}

/**
 * Starts the application of a project: its `dev` script (watching the sources), or with
 * `isProd` its `build` and then its `start` script. `workspace` picks one when there are
 * several (its folder, its path or its package name). `isMigrate` and `isSeed` set the `*_MIGRATE_ON_START` and
 * `*_SEED_ON_START` of every area of `@leyyo/migrate` (`SQL_`, `DOCUMENT_`, `WIDECOLUMN_`, `GRAPHDB_`, `COLUMNAR_`, `SEARCH_`, `VECTOR_`, `TIMESERIES_`) to `true` in the
 * environment of the application, the same as setting them by hand (an area the application does
 * not use reads nothing); `env` adds more variables to it.
 * @throws {DeveloperError} `leyyo.cli.start.no-app`, `leyyo.cli.start.which-app`,
 * `leyyo.cli.start.no-script`.
 */
export function start(shell: Shell, root: string, options: StartOptions = {}): string {
  const app = pickApp(root, options.workspace, 'start');
  const scripts = options.isProd === true ? ['build', 'start'] : ['dev'];
  requireScripts(app, scripts);
  const env = startEnvOf(options);
  for (const script of scripts) {
    // The application runs until the developer stops it; only the build has a time limit.
    shell.run(
      'npm',
      ['run', script],
      app.dir,
      script === 'build' ? undefined : env,
      script === 'build' ? undefined : NO_TIMEOUT,
    );
  }
  return app.json.name ?? app.dir;
}
