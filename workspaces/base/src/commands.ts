import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeveloperError, logger } from '@leyyo/core';
import {
  dependencyFile,
  dependencyManifests,
  emptyNoteOf,
  kindCounts,
  CLI_SHARED_OPTIONS,
  LIST_WORDS,
  type CliOption,
  type ListingFormat,
  listOf,
  packageExtract,
  packageJson,
  projectWorkspaces,
  renderListing,
  type UnreadableFile,
} from '@leyyo/cli-manifest';
import { Cluster, CLUSTER_FILE } from './cluster.ts';
import { generate, generateKinds } from './generate/generate.ts';
import { Workspace } from './generate/workspace.ts';
import { addPackage } from './local/add.ts';
import { buildPackages } from './local/build.ts';
import { helpTool, type CommandHelp } from './local/command-help.ts';
import { extractPackages } from './local/extract.ts';
import { watchExtract } from './local/extract-watch.ts';
import { packageSearch } from './local/search.ts';
import { leyyoMcp } from './local/mcp.ts';
import { ENTRY_FILE } from './local/entry-imports.ts';
import { agentContext } from './local/agent-context.ts';
import { codemods, type Codemod } from './local/codemods.ts';
import { cleanFolders } from './local/clean.ts';
import { dependencyInfo, updateDependencies } from './local/deps.ts';
import { doctor } from './local/doctor.ts';
import { doctorLint } from './local/doctor-lint.ts';
import { editorFiles } from './local/editor.ts';
import { cacheTool } from './local/cache.ts';
import { idCounter } from './local/ids.ts';
import { hubSigner } from './local/hub-sign.ts';
import { copyAssets, writeBanners } from './local/files.ts';
import { fillPackages } from './local/fill.ts';
import { selectedPackages } from './local/selected-packages.ts';
import { platformPresets } from './local/platform-presets.ts';
import { newProject } from './new/new-project.ts';
import type { NewTemplate } from './new/new-template.ts';
import {
  changedVersionFiles,
  cleanCheck,
  gitRoot,
  guard,
  headVersions,
  stagedFileOf,
} from './local/git.ts';
import { installGuard } from './local/hook.ts';
import { minify } from './local/minify.ts';
import { protoTool } from './local/proto.ts';
import { runTask } from './local/run-task.ts';
import { syncCatalogs } from './local/sync-catalogs.ts';
import { MANIFEST_WORD } from './local/sync-manifest.ts';
import { syncKinds } from './local/sync-kinds.ts';
import { SYNC_TOKEN, SYNC_URL } from './local/sync-server.ts';
import { syncTask } from './local/sync.ts';
import { CliCommandError } from './cli-command.error.ts';
import { checkConvert, clearConvert, renderConvertFinding } from './convert/convert-check.ts';
import { convertNest, renderConvertReport } from './convert/nest-convert.ts';
import { contributions, type Contribution } from './local/contributions.ts';
import { dev } from './local/dev.ts';
import { devServices } from './local/dev-services.ts';
import { explain } from './local/explain.ts';
import { explainRenderer } from './local/explain-renderer.ts';
import { appsOf, start } from './local/start.ts';
import { commit, DEFAULT_REGISTRIES, publish, resetCommit } from './local/release.ts';
import { bump, versionFiles } from './local/version.ts';
import type { Project } from './project.ts';
import { nodeShell, type Shell } from './shell.ts';
import { checkPlatform } from './local/platform-check.ts';
import { registryView } from './local/registry-view.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('Cli'));

/** The parts of a command line: the command, its words and its flags. */
interface Parsed {
  readonly command: string;
  /** No command was given; `command` is the default one. */
  readonly isDefault: boolean;
  /** The command line as it was given. */
  readonly args: readonly string[];
  readonly words: readonly string[];
  /** The words with one dash before `--` (`-dry-run`): no flag of the CLI is written so. */
  readonly dashed: readonly string[];
  readonly registry: string | undefined;
  readonly message: string | undefined;
  readonly isDryRun: boolean;
  /** The flags with a value (`--parent conflict`, `-w base`) and the other flags of `generate`. */
  readonly flags: Readonly<Record<string, string | undefined>>;
}

/** The flags of `leyyo generate` that take a value. */
const VALUE_FLAGS = new Set([
  'workspace',
  'run',
  'dir',
  'doc',
  'parent',
  'params',
  'fields',
  'prefix',
  'secret',
  'url',
  'from',
  'pick',
  'omit',
  'generic',
  'routes',
  'path',
  'option',
  'timeout',
  'values',
  'reason',
  'set-once',
  'pii',
  'propagate',
  'cases',
  'keys',
  'targets',
  'repeat',
  'mode',
  'parts',
  'kind',
  'contexts',
  'failure',
  'hooks',
  'target',
  'package',
  'area',
  'type',
  'like',
  'out',
  'languages',
  'events',
  'channels',
  'pubsub',
  'topics',
  'qos',
  'group',
  'mqtt',
  'queues',
  'concurrency',
  'connection',
  'dto',
  'purpose',
  'broker',
  'pattern',
  'messages',
  'service',
  'methods',
  'contract',
  'from-proto',
  'service-from',
  'scope',
  'github',
  'fqn',
  'author',
  'core',
  'root',
  'key-file',
  'template',
  'platform',
]);

/** Where a command runs: the folder, the shell, and the cluster and project when it needs them. */
class Context {
  readonly pwd: string;
  readonly shell: Shell;
  private _cluster: Cluster | undefined;

  constructor(pwd: string, shell: Shell) {
    this.pwd = pwd;
    this.shell = shell;
  }

  /** The cluster of the nearest `cluster.yaml`. */
  get cluster(): Cluster {
    this._cluster ??= Cluster.find(this.pwd, this.shell);
    return this._cluster;
  }

  /** The root of the project: the git root, or the nearest folder with a package.json. */
  get root(): string {
    const top = gitRoot(this.shell, this.pwd);
    if (top !== undefined && fs.existsSync(path.join(top, 'package.json'))) {
      return top;
    }
    for (let dir = path.resolve(this.pwd); ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, 'package.json'))) {
        return dir;
      }
      if (path.dirname(dir) === dir) {
        throw new DeveloperError(
          'leyyo.cli.project.not-found',
          `No package.json in ${this.pwd} or above`,
          {
            pwd: this.pwd,
            hint: 'Project commands work on the project of the current folder: the git root or the nearest folder with a package.json.',
            fix: 'Run the command inside a project folder (cd into it), or create a project first: leyyo new <name>.',
          },
        );
      }
    }
  }

  /** The registries of the cluster when there is one, the defaults otherwise. */
  get registries(): Readonly<Record<string, string>> {
    for (let dir = path.resolve(this.pwd); ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, CLUSTER_FILE))) {
        return this.cluster.file.registry.available;
      }
      if (path.dirname(dir) === dir) {
        return DEFAULT_REGISTRIES;
      }
    }
  }
}

/** `leyyo dev` runs several services, not one. */
const SEVERAL = Symbol('several');

/**
 * Which application `leyyo dev` runs: the one of `-w`, the one named alone, the one whose folder
 * the command runs in, or the only one of the project (`undefined`: `dev` picks it and names the
 * error); `SEVERAL` for several names, and for none at the root of a project with several
 * applications.
 */
function devWorkspaceOf(ctx: Context, parsed: Parsed): string | undefined | typeof SEVERAL {
  const workspace = parsed.flags['workspace'];
  if (workspace !== undefined) {
    return workspace;
  }
  if (parsed.words.length > 0) {
    return parsed.words.length === 1 ? parsed.words[0] : SEVERAL;
  }
  const apps = appsOf(ctx.root);
  if (apps.length < 2) {
    return undefined;
  }
  const real = (dir: string): string => (fs.existsSync(dir) ? fs.realpathSync(dir) : dir);
  const pwd = real(ctx.pwd);
  const inside = apps.filter((a) => {
    const dir = real(a.dir);
    return pwd === dir || pwd.startsWith(`${dir}${path.sep}`);
  });
  const [app] = inside;
  if (app === undefined || inside.length > 1) {
    return SEVERAL;
  }
  // Its package name: a folder name several applications share picks none of them.
  return app.json.name ?? path.basename(app.dir);
}

/** One command: what it does and how it runs. */
interface Command {
  /** What it does, in one line of the help screen. */
  readonly summary: string;
  /** The words, the flags and the details, for `<command> --help`. */
  readonly description: string;
  /**
   * The flags it takes, without `--` (`workspace` is `-w` too); any other one is refused, so a
   * mistyped `--dry-run` never does the real thing. Left out: it reads its flags itself.
   */
  readonly flags?: readonly string[];
  run(ctx: Context, parsed: Parsed): void | Promise<void>;
}

/** The leyyo command line: `leyyo <command>` in a project, `leyyo-all <command>` for all. */
export interface Cli {
  /**
   * Runs a command of one project, the one `pwd` is in: `status` without a word (it needs a
   * cluster); `help` prints the commands (`help({ isInternal })` for the ones it leaves out).
   * @throws {DeveloperError} `leyyo.cli.unknown-command`.
   */
  one(args: readonly string[], pwd: string, shell?: Shell): Promise<void>;
  /**
   * Runs a command of every project of the cluster: `show` without a word, `graph`, `pull`,
   * `install`, `check`, `lint`, `format`, `test`, `doctor`, `clean`, `publish`, `help`.
   * @throws {DeveloperError} `leyyo.cli.unknown-command`.
   */
  all(args: readonly string[], pwd: string, shell?: Shell): Promise<void>;
  /** The commands of `one` or `all` as the help shows them; the internal ones alone when asked. */
  help(kind: 'one' | 'all', options?: { readonly isInternal?: boolean }): readonly CommandHelp[];
  /**
   * The flags each command of `one` or `all` takes, without the dashes; `undefined` for a command
   * that reads its flags itself (`generate`, `run`).
   */
  flags(kind: 'one' | 'all'): Readonly<Record<string, readonly string[] | undefined>>;
}

const each = (summary: string, command: string, ...args: string[]): Command => ({
  summary,
  description: `Runs ${[command, ...args].join(' ')} in every project of the cluster; one that fails does not stop the others.`,
  flags: [],
  run: (ctx) => {
    const failed = ctx.cluster.runEach(command, args);
    if (failed.length > 0) {
      // Thrown, so `leyyo-all` exits with an error; each failure was logged with its own error.
      throw new CliCommandError({
        command: [command, ...args].join(' '),
        project: failed.join(', '),
      });
    }
  },
});

/** `leyyo clean` of one project. */
function clean(root: string, parsed: Parsed): void {
  const name = parsed.flags['modules'] === 'true' ? 'node_modules' : 'dist';
  for (const dir of cleanFolders(root, name, parsed.isDryRun)) {
    log.info(parsed.isDryRun ? 'would delete' : 'deleted', { root, dir });
  }
}

const ONE: Readonly<Record<string, Command>> = {
  status: {
    summary: 'shows the version, the git state and the staged message',
    description:
      'Shows the version, git state, staged message and graph of this project [--json]; needs a cluster.yaml above it',
    flags: ['json'],
    run: (ctx, parsed) => {
      ctx.cluster.readState();
      const row = rowOf(ctx.cluster.projectOf(ctx.pwd), true);
      if (parsed.flags['json'] === 'true') {
        printJson(row);
        return;
      }
      log.info('status', row);
    },
  },
  stage: {
    summary: 'stages the commit message of the next publish',
    description: 'Stages the commit message of this project: leyyo stage "<message>"',
    flags: [],
    run: (ctx, parsed) => {
      const message = (parsed.message ?? parsed.words.join(' ')).trim();
      if (message === '') {
        throw new DeveloperError('leyyo.cli.stage.no-message', 'leyyo stage needs a message', {
          hint: 'A staged message becomes the commit message when leyyo-all publish commits this project.',
          fix: 'Give the message as words or with -m: leyyo stage "fix the retry delay" or leyyo stage -m "fix the retry delay".',
        });
      }
      const project = ctx.cluster.projectOf(ctx.pwd);
      project.stage(message);
      log.info('staged', { project: project.name, message });
    },
  },
  unstage: {
    summary: 'drops the staged commit message',
    description: 'Drops the staged commit message of this project',
    flags: [],
    run: (ctx) => {
      const project = ctx.cluster.projectOf(ctx.pwd);
      project.stage(undefined);
      log.info('unstaged', { project: project.name });
    },
  },
  version: {
    summary: 'compares the versions here with those in the registry',
    description:
      'Shows the local version of each package and the one in the registry [--registry k] [--json]',
    flags: ['json'],
    run: (ctx, parsed) => {
      const project = ctx.cluster.projectOf(ctx.pwd);
      const url = ctx.cluster.registryUrl(parsed.registry);
      const rows = project.packages.map((pkg) => {
        const published = registryView.latest(
          { shell: ctx.shell, root: project.pwd, url },
          pkg.name,
        );
        return { package: pkg.name, local: pkg.version, published };
      });
      if (parsed.flags['json'] === 'true') {
        printJson(rows);
        return;
      }
      for (const row of rows) {
        log.info('version', row);
      }
    },
  },
  assets: {
    summary: 'copies src/assets to dist/assets',
    description: 'Copies src/assets to dist/assets in every package folder',
    flags: [],
    run: (ctx) => {
      for (const dir of copyAssets(ctx.root)) {
        log.info('assets copied', { dir });
      }
    },
  },
  banner: {
    summary: 'writes the banner of every README.md',
    description: 'Writes the ASCII banner at the top of every README.md of the project',
    flags: [],
    run: (ctx) => {
      for (const file of writeBanners(ctx.root)) {
        log.info('banner written', { file });
      }
    },
  },
  bump: {
    summary: 'raises the versions of the packages that changed',
    description:
      'Raises the version of the packages that changed against HEAD (or of one: -w <workspace|package>): the build number, or minor | major | patch | beta | rc | <x.y.z> [--dry-run]',
    flags: ['dry-run', 'workspace'],
    run: (ctx, parsed) => {
      const workspace = parsed.flags['workspace'];
      const files =
        workspace === undefined
          ? changedVersionFiles(ctx.shell, ctx.root, false)
          : versionFilesOf(ctx.root, workspace);
      if (files.length === 0) {
        throw new DeveloperError(
          'leyyo.cli.version.unchanged',
          workspace === undefined
            ? `No package of ${ctx.root} changed against HEAD`
            : `No package ${workspace} in ${ctx.root}`,
          {
            root: ctx.root,
            workspace,
            hint: 'Packages version on their own: bump raises the packages that changed, or the one -w names (its folder under workspaces/ or its package name).',
            fix: 'Change a package first, or name one: leyyo bump minor -w base.',
          },
        );
      }
      const result = bump(
        ctx.root,
        parsed.words[0] ?? 'build',
        files,
        headVersions(ctx.shell, ctx.root),
        { isDryRun: parsed.isDryRun },
      );
      for (const r of result.raised) {
        log.info(parsed.isDryRun ? 'would raise' : 'version raised', {
          package: r.name ?? r.file,
          from: r.from,
          to: r.to,
        });
      }
      for (const k of result.kept) {
        log.info('version kept, raised already', { package: k.name ?? k.file, version: k.to });
      }
    },
  },
  commit: {
    summary: 'commits what is staged and raises the build numbers',
    description:
      'Commits what is staged with a message, raising the build number when needed and adding the section of each raised published package to its CHANGELOG.md: leyyo commit "<message>"',
    flags: [],
    run: (ctx, parsed) => {
      const root = ctx.root;
      const message = (parsed.message ?? parsed.words.join(' ')).trim() || stagedMessage(root);
      const result = commit(ctx.shell, root, message ?? '');
      clearStaged(root);
      log.info('committed', { message, raised: result.raised });
      if (result.left.length > 0) {
        log.info('not staged, left out', { files: result.left });
      }
    },
  },
  reset: {
    summary: 'sets every package to one version and commits it',
    description:
      'Sets every package of the project to one version and every range on the packages of its scope to ^<version>, and commits only that; the pre-commit hook takes this one commit: leyyo reset <x.y.z> [-m "<message>"]',
    flags: [],
    run: (ctx, parsed) => {
      const version = parsed.words[0] ?? '';
      const message = parsed.message?.trim();
      const result = resetCommit(
        ctx.shell,
        ctx.root,
        version,
        message === undefined || message === '' ? undefined : message,
        ctx.registries,
      );
      log.info('versions reset', {
        version,
        moved: result.moved.map((r) => `${r.name ?? r.file}@${r.from}`),
      });
    },
  },
  publish: {
    summary: 'tests, builds and publishes what the registry lacks',
    description:
      'Commits what is staged (with -m) and pushes, then tests, builds and publishes what the registry lacks: [--registry k] [-m "<message>"] [--dry-run]',
    flags: ['dry-run'],
    run: (ctx, parsed) => {
      const root = ctx.root;
      const message = parsed.message ?? stagedMessage(root);
      const published = publish(ctx.shell, root, {
        registries: ctx.registries,
        isDryRun: parsed.isDryRun,
        ...(parsed.registry === undefined ? {} : { registry: parsed.registry }),
        ...(message === undefined ? {} : { message }),
      });
      if (!parsed.isDryRun) {
        clearStaged(root);
      }
      log.info(parsed.isDryRun ? 'would publish' : 'publish done', {
        packages: published.map((p) => p.label),
      });
    },
  },
  list: {
    summary: 'lists what the project defines: route, config, error, ...',
    description: `Lists what the packages define, read from their sources: list [<kind>] [--deps] [--json|--md] [-w <workspace>]. Without a kind it shows the kinds with how many of each there are. The kinds: ${LIST_WORDS.join(', ')}. list topic takes --produced or --consumed, list asl --expand and --propagated.`,
    flags: ['deps', 'json', 'md', 'workspace', 'expand', 'propagated', 'produced', 'consumed'],
    run: (ctx, parsed) => {
      printListing(ctx, parsed);
    },
  },
  sync: {
    summary: 'registers what the built packages define with a server; lists the kinds without one',
    description: `Registers what the built packages define (dist) with a server, once per release after publish: sync <kind>... or sync --all, with the kinds ${syncKinds.words.join(', ')} and those the packages of the project bring. What was entered on the server stays, a secret's value is never read, a definition that is gone is marked unused and never deleted. --dry-run shows the difference, --check fails on one; both send nothing. The address comes from --url, ${SYNC_URL} or "leyyo": { "sync": "https://..." } of the root package.json, the token from ${SYNC_TOKEN}. sync i18n --out <dir> [--languages en,tr] writes the catalogs as files { version, name, type, data } instead, sync <kind> --out <file> the definitions of any other kind as one JSON object by name; both call no server. sync manifest publishes the manifests themselves, one call per package, for a catalog of what a project defines: a version once and for good, sent again without harm, another content under the same version is a conflict and fails the command; the dependencies of its lockfile go with it as a snapshot of their own. It names the commit, so neither the package nor a lockfile may have an open change. It is a word of its own, not part of --all.`,
    flags: ['all', 'dry-run', 'check', 'url', 'out', 'languages', 'workspace'],
    run: async (ctx, parsed) => {
      await sync(ctx, parsed);
    },
  },
  start: {
    summary: 'starts the application with its dev script, or built with --prod',
    description:
      'Starts the application of the project: its dev script (watching the sources); --prod builds and runs start; --migrate and --seed run the migrations and seeds of every area at bootstrap (SQL_MIGRATE_ON_START=true, DOCUMENT_MIGRATE_ON_START=true, WIDECOLUMN_MIGRATE_ON_START=true, GRAPHDB_MIGRATE_ON_START=true, COLUMNAR_MIGRATE_ON_START=true, SEARCH_MIGRATE_ON_START=true, VECTOR_MIGRATE_ON_START=true, TIMESERIES_MIGRATE_ON_START=true, and the same for seeds) [--prod] [--migrate] [--seed] [-w <workspace>]',
    flags: ['prod', 'migrate', 'seed', 'workspace'],
    run: (ctx, parsed) => {
      const workspace = parsed.flags['workspace'];
      const app = start(ctx.shell, ctx.root, {
        isProd: parsed.flags['prod'] === 'true',
        isMigrate: parsed.flags['migrate'] === 'true',
        isSeed: parsed.flags['seed'] === 'true',
        ...(workspace === undefined ? {} : { workspace }),
      });
      log.info('stopped', { app });
    },
  },
  dev: {
    summary: 'starts the application with the servers it needs',
    description:
      'Starts the service with its servers: gets the containers of its drivers ready with docker compose (the project leyyo-resources of the leyyo test containers, a compose file written from its catalog to ~/.leyyo/dev/compose.yaml; up -d --no-recreate, never removed), writes their missing variables into its .env, starts the Aspire trace dashboard and runs the dev script with OTEL_EXPORTER_OTLP_ENDPOINT at it; Ctrl-C stops the service, the containers keep running; --stop stops its containers (docker compose stop) and starts nothing. At the root of a monorepo with several applications it runs them all together, or those named (dev <name> <name>; one name or -w runs that one alone, as inside its folder): one container per server, each service on the port of its .env (two on one port is an error before anything starts), the address of a service given to those whose remotes call it (the variable of the config field @Remote reads its baseUrl from, or calls of leyyo.dev; in the environment of the process, never written to .env), the lines of all in one terminal with the service name in front; a service starts after the services it was given the address of answer on their ports (a cycle and a wait of over a minute are warnings, never a stop; --no-wait starts all at once), each process gets OTEL_SERVICE_NAME (its package name without the scope, unless its .env sets it), and an address no service of the run answers at is named with the variable to set; a service that ends is reported with its code and the others keep running (--restart starts one that failed again, after 1 s, 2 s, 4 s ... up to 30 s), Ctrl-C stops them all, and the command fails when one failed: dev [<name>...] [--no-dashboard] [--no-env] [--dry-run] [--stop] [--migrate] [--seed] [--restart] [--no-wait] [-w <workspace>]',
    flags: [
      'no-dashboard',
      'no-env',
      'dry-run',
      'stop',
      'migrate',
      'seed',
      'restart',
      'no-wait',
      'workspace',
    ],
    run: async (ctx, parsed) => {
      const options = {
        isDashboard: parsed.flags['no-dashboard'] !== 'true',
        isEnv: parsed.flags['no-env'] !== 'true',
        isDryRun: parsed.isDryRun,
        isStop: parsed.flags['stop'] === 'true',
        isMigrate: parsed.flags['migrate'] === 'true',
        isSeed: parsed.flags['seed'] === 'true',
      };
      const one = devWorkspaceOf(ctx, parsed);
      if (one !== SEVERAL) {
        const result = await dev(ctx.shell, ctx.root, {
          ...options,
          ...(one === undefined ? {} : { workspace: one }),
        });
        log.info(parsed.isDryRun ? 'dry run' : 'stopped', { app: result.app });
        return;
      }
      const result = await devServices.run(ctx.shell, ctx.root, {
        ...options,
        names: parsed.words,
        isRestart: parsed.flags['restart'] === 'true',
        isOrdered: parsed.flags['no-wait'] !== 'true',
      });
      const services = result.services.map((s) => s.name);
      if (result.failed.length > 0) {
        throw new CliCommandError({
          command: `npm run dev of ${result.failed.join(', ')}`,
          project: ctx.root,
          services: result.failed,
        });
      }
      log.info(parsed.isDryRun ? 'dry run' : 'stopped', { services });
    },
  },
  run: {
    summary: 'runs a task of the application, then exits',
    description:
      'Runs a task of the application (tasks of @leyyo/core) with its config and connections, then exits; without a task it lists them: run [<task> [args]] [--build] [-w <workspace>]; the args go to the task as given, all of them after --',
    run: (ctx, parsed) => {
      const workspace = parsed.flags['workspace'];
      const [task] = parsed.words;
      const app = runTask(
        ctx.shell,
        ctx.root,
        task,
        taskArgsOf(parsed.args, parsed.command, task),
        {
          isBuild: parsed.flags['build'] === 'true',
          ...(workspace === undefined ? {} : { workspace }),
        },
      );
      log.info('task run', { app, task: task ?? 'list' });
    },
  },
  explain: {
    summary: 'shows what applies to a handler, a class or a field',
    description:
      'What applies to a handler (Class.method: route, middleware in run order, security, input and output types with their rules, masks and PII, limits, @Throws, dependencies), a class (stereotype, FQN, scope, dependencies) or a field (Type.field: rules, pipes), read from the registry and the container of the built application after the lock (its start script runs as the task cli.explain: the bootstrap stage with its config and connections, nothing serves): explain <target> [--json] [--build] [-w <workspace>]',
    flags: ['json', 'build', 'workspace'],
    run: (ctx, parsed) => {
      const workspace = parsed.flags['workspace'];
      const explanation = explain(ctx.shell, ctx.root, parsed.words[0] ?? '', {
        isBuild: parsed.flags['build'] === 'true',
        ...(workspace === undefined ? {} : { workspace }),
      });
      process.stdout.write(
        parsed.flags['json'] === 'true'
          ? `${JSON.stringify(explanation, null, 2)}\n`
          : explainRenderer.text(explanation),
      );
    },
  },
  migrate: areaTask(
    'migrate',
    'runs the migrations of the application',
    'Runs the migrations of the application, a shortcut of leyyo run <area>.migrate: migrate [<area>] [--<tech> [<connection>]] [--build] [-w <workspace>]; the area is sql without one (document for the document stores, widecolumn for the wide column databases, graphdb for the graph databases, columnar for the columnar databases, search for the search engines, vector for the vector stores, timeseries for the time series databases); --mysql runs the mysql connection main, --mysql reports the one named reports, none of them every connection',
  ),
  seed: areaTask(
    'seed',
    'runs the seeds of the application',
    'Runs the seeds of the application (of DEPLOY_ENV), a shortcut of leyyo run <area>.seed: seed [<area>] [--<tech> [<connection>]] [--build] [-w <workspace>]; the area is sql without one (document for the document stores, widecolumn for the wide column databases, graphdb for the graph databases, columnar for the columnar databases, search for the search engines, vector for the vector stores, timeseries for the time series databases); --mysql runs the mysql connection main, --mysql reports the one named reports, none of them every connection',
  ),
  search: {
    summary: 'finds what the published packages define',
    description:
      'Finds what the published packages define (drivers, validators, pipes, literals, errors, config sections, ...), read from their manifests on the registry and cached per version: search <words>... [--kind driver|validator|pipe|literal|error|config] [--json] [--scope @x] [--registry k]; leyyo add <package> installs what it found',
    flags: ['kind', 'json', 'scope'],
    run: (ctx, parsed) => {
      const kind = parsed.flags['kind'];
      const hits = packageSearch.find(ctx.shell, ctx.pwd, parsed.words, {
        ...depOptions(ctx, parsed),
        ...(kind === undefined ? {} : { kind }),
      });
      if (parsed.flags['json'] === 'true') {
        printJson(hits);
        return;
      }
      for (const hit of hits) {
        process.stdout.write(
          `${[hit.kind, hit.name, hit.fqn ?? '-', `${hit.package}@${hit.version}`, hit.page ?? '']
            .join('  ')
            .trimEnd()}${hit.doc === undefined ? '' : `\n    ${hit.doc}`}\n`,
        );
      }
      if (hits.length === 0) {
        log.info('nothing found', { words: parsed.words.join(' '), kind });
      } else {
        log.info('next', { step: `leyyo add ${hits[0]?.package ?? ''} installs it` });
      }
    },
  },
  mcp: {
    summary: 'serves the project to a coding agent as an MCP server',
    description:
      'Serves the project to a coding agent as an MCP server on stdio (cli-417): the docs of the installed leyyo versions, list, manifest, search, doctor and generate as tools; add it to the agent: claude mcp add leyyo -- npx --no-install leyyo mcp',
    flags: [],
    run: async (ctx) => {
      await leyyoMcp.serve({
        pwd: ctx.pwd,
        root: ctx.root,
        shell: ctx.shell,
        registries: ctx.registries,
        version:
          packageJson.read(fileURLToPath(new URL('..', import.meta.url)))?.version ?? '0.0.0',
      });
    },
  },
  add: {
    summary: 'adds packages with the peers they need',
    description:
      'Adds packages: a peer and dev dependency of a component, a dependency of an app, with their missing @leyyo peers, or a dev dependency only with --dev (a tool, a package for the tests): add <name[@range]>... [-w <workspace>] [--dev] [--no-install] [--dry-run]; a dry run names the packages given, not the peers an install would show',
    flags: ['workspace', 'dev', 'no-install', 'dry-run'],
    run: (ctx, parsed) => {
      const workspace = parsed.flags['workspace'];
      const result = addPackage(ctx.shell, ctx.pwd, parsed.words, {
        isInstall: parsed.flags['no-install'] !== 'true',
        isDev: parsed.flags['dev'] === 'true',
        isDryRun: parsed.isDryRun,
        ...(workspace === undefined ? {} : { workspace }),
      });
      for (const dep of result.added) {
        log.info(parsed.isDryRun ? 'would add' : 'added', {
          name: dep.name,
          range: dep.range,
          to: dep.kinds,
          package: result.workspace,
        });
      }
      for (const name of result.imported) {
        log.info(parsed.isDryRun ? 'would import' : 'imported', {
          name,
          into: ENTRY_FILE,
          package: result.workspace,
        });
      }
      for (const note of result.notes) {
        log.info('next', { step: note });
      }
      if (result.added.length > 0 && !parsed.isDryRun) {
        logAgentContext(ctx.root);
      }
    },
  },
  fill: {
    summary: 'fills the empty @Field(), @Input() and @Output() from the TypeScript types',
    description:
      'Fills an empty @Field() from the TypeScript type of its field, an empty @Input() / @Output() from its method (names as their FQNs) and @Dto() of a generic DTO with its params; written types that do not fit are reported, and fail --check [--check] [--dry-run] [--update] [-w <workspace>]',
    flags: ['check', 'dry-run', 'update', 'workspace'],
    run: (ctx, parsed) => {
      const isCheck = parsed.flags['check'] === 'true';
      const isWrite = !isCheck && !parsed.isDryRun;
      const reports = fillPackages(
        selectedPackages.dirs(ctx.pwd, parsed.flags['workspace']),
        ctx.pwd,
        { isWrite, isUpdate: parsed.flags['update'] === 'true' },
        ctx.shell,
      );
      let open = 0;
      let mismatched = 0;
      for (const { workspace, result } of reports) {
        for (const c of result.changes) {
          log.info(isWrite ? 'filled' : 'would fill', {
            workspace,
            file: `${c.file}:${String(c.line)}`,
            member: c.member === undefined ? c.class : `${c.class}.${c.member}`,
            decorator: c.decorator,
            type: c.after,
          });
        }
        for (const m of result.mismatches) {
          const place = {
            workspace,
            file: `${m.file}:${String(m.line)}`,
            member: `${m.class}.${String(m.member)}`,
            decorator: m.decorator,
            written: m.before,
            typescript: m.after,
          };
          if (isWrite && parsed.flags['update'] === 'true') {
            log.info('replaced', place);
          } else {
            log.warn('the written type does not fit the TypeScript type', {
              ...place,
              fix: 'leyyo fill --update',
            });
          }
        }
        for (const p of [...result.problems, ...result.warnings]) {
          log.warn(p.message, {
            workspace,
            file: `${p.file}:${String(p.line)}`,
            member: `${p.class}.${String(p.member)}`,
          });
        }
        open += result.problems.length + (isWrite ? 0 : result.changes.length);
        // A check fails on a written type that does not fit, too; a run leaves it with a warning.
        mismatched += isCheck ? result.mismatches.length : 0;
      }
      if ((open > 0 || mismatched > 0) && !parsed.isDryRun) {
        throw new DeveloperError(
          'leyyo.cli.fill.open',
          `${String(open)} types are not filled, ${String(mismatched)} do not fit`,
          {
            count: open,
            mismatches: mismatched,
            hint: 'A @Field() without a type fails when its class is loaded, and leyyo build refuses it; a written type that does not fit the TypeScript type casts the values to another type.',
            fix: isCheck
              ? 'Run leyyo fill to write the empty ones and leyyo fill --update to replace the ones that do not fit; write the types it reports as problems by hand.'
              : "Write the types reported above by hand (@Field('...')), or give the named types an FQN, then run leyyo fill again.",
          },
        );
      }
    },
  },
  build: {
    summary: 'builds the packages into dist',
    description:
      'The build of a package, its whole build script: extracts (leyyo extract) and, at the same time, compiles src into an empty dist with the TypeScript of the project (tsconfig.build.json, and tsconfig.esm.json when there is one, with source maps), copies src/assets to dist/assets and writes the manifest: build [--minify] [--check] [-w <workspace>]. At the root of a monorepo it builds every workspace in the order of its package.json. --minify minifies dist after it (class and function names kept, source maps too). In CI (the variable CI) or with --check it changes no committed file and fails when one is out of date. A build that is refused or does not compile leaves the last dist as it was.',
    flags: ['minify', 'check', 'workspace'],
    run: async (ctx, parsed) => {
      const isCheck = parsed.flags['check'] === 'true' || isCi();
      const built = await buildPackages(
        selectedPackages.builtDirs(ctx.pwd, parsed.flags['workspace']),
        {
          isCheck,
          isMinified: parsed.flags['minify'] === 'true',
          out: (dir, line) => {
            log.info(line, { workspace: path.relative(ctx.pwd, dir) || '.' });
          },
        },
      );
      for (const { dir, minified } of built) {
        const workspace = path.relative(ctx.pwd, dir) || '.';
        const size = (key: 'before' | 'after'): number =>
          minified.reduce((sum, f) => sum + f[key], 0);
        log.info('built', {
          workspace,
          ...(minified.length === 0
            ? {}
            : { minified: minified.length, before: size('before'), after: size('after') }),
        });
      }
    },
  },
  extract: {
    summary: 'writes the types and modules derived from the sources',
    description:
      'Reads the sources and writes the code and the records derived from them: src/assets/leyyo/types.json, the records of the @Infer classes, the shapes and the handler signatures (names as their FQNs); src/leyyo/gen/lazy.ts, the records of the @Lazy() classes (src/leyyo/gen/lazy.<entry>.ts per entry when package.json names several: main, exports, bin); src/leyyo/gen/isolated.ts, the handles of the @Isolated() classes; and src/leyyo/gen/models.ts, the lookup and ref types of the entities, literals and enums. A package without a src/leyyo folder keeps src/leyyo.<name>.gen.ts. The first step of a build, and of the dev and test scripts: the sources import these modules, so the editor and the tests need them before a build: extract [--check] [--dry-run] [--watch [--run "<command>"]] [-w <workspace>]. --check writes nothing and fails when a file is out of date (a library that has none yet is passed over); an Angular workspace always is; --watch writes them again on every change of src; --run runs a command next to the watch and starts it again after each write (the server of npm run dev), and --no-type-check leaves out its type check.',
    flags: ['check', 'dry-run', 'watch', 'run', 'no-type-check', 'workspace'],
    run: (ctx, parsed): void | Promise<void> => {
      const dirs = selectedPackages.builtDirs(ctx.pwd, parsed.flags['workspace']);
      if (parsed.flags['watch'] === 'true') {
        return watchExtract(dirs, ctx.pwd, parsed.flags['run'], {
          isTypeCheck: parsed.flags['no-type-check'] !== 'true',
        });
      }
      const isCheck = parsed.flags['check'] === 'true';
      extractPackages(dirs, ctx.pwd, { isCheck, isDryRun: parsed.isDryRun });
      return undefined;
    },
  },

  convert: {
    summary: 'converts a NestJS project into a Leyyo one',
    description:
      'Converts a NestJS project into a Leyyo one (ts-morph) and records every place in leyyo-convert.json (leyyo-convert.md for people), marked // leyyo-convert#N in the code: convert nest [--dry-run] [--fqn <prefix>] [--json] [--check] [-w <workspace>]; convert clear [--dry-run] [-w <workspace>] removes the notes (replaced, new, moved, redundant), and the record once nothing is open',
    flags: ['dry-run', 'fqn', 'json', 'check', 'workspace'],
    run: (ctx, parsed) => {
      const [from] = parsed.words;
      const workspace = parsed.flags['workspace'];
      const dir =
        workspace === undefined ? nearestPackage(ctx.pwd) : Workspace.find(ctx.pwd, workspace).dir;
      if (from === 'clear') {
        const result = clearConvert(dir, { isWrite: !parsed.isDryRun });
        for (const r of result.removed) {
          log.info(parsed.isDryRun ? 'would remove' : 'removed', {
            file: `${r.file}:${String(r.line)}`,
            id: r.id,
          });
        }
        log.info(
          result.open > 0
            ? 'open items left'
            : parsed.isDryRun
              ? 'done: no open item, the record would be removed'
              : 'done: no open item, record removed',
          {
            open: result.open,
            closed: result.closed.length,
          },
        );
        return;
      }
      if (from !== 'nest') {
        throw new DeveloperError(
          'leyyo.cli.convert.unknown',
          `Cannot convert from ${String(from)}`,
          {
            from,
            hint: 'leyyo convert names the framework a project comes from; NestJS is the one there is.',
            fix: 'Run leyyo convert nest --dry-run in the NestJS project first, then leyyo convert nest.',
          },
        );
      }
      if (parsed.flags['check'] === 'true') {
        runConvertCheck(dir);
        return;
      }
      const fqn = parsed.flags['fqn'];
      const report = convertNest(dir, {
        isWrite: !parsed.isDryRun,
        shell: ctx.shell,
        ...(fqn === undefined ? {} : { fqn }),
      });
      process.stdout.write(
        parsed.flags['json'] === 'true'
          ? `${JSON.stringify(report.record, undefined, 2)}\n`
          : renderConvertReport(report),
      );
    },
  },
  codemod: {
    summary: 'rewrites the code for a changed API; lists the codemods without a name',
    description:
      'Rewrites the code of the packages; without a name it lists the codemods. codemod formats writes the built-ins text and integer of @Field / @Input / @Output as the formats leyyo.core.PlainText and leyyo.core.Integer; leyyo update runs the codemod of a breaking release it takes the project over; --check writes nothing and fails when there is something to rewrite [--check] [--dry-run] [-w <workspace>]',
    flags: ['check', 'dry-run', 'workspace'],
    run: (ctx, parsed) => {
      // The words after the command (cli-33: `args` starts with the command name).
      const [name] = parsed.words;
      if (name === undefined) {
        for (const c of codemods.list()) {
          log.info('codemod', {
            name: c.name,
            does: c.description,
            ...(c.release === undefined
              ? {}
              : { release: `${c.release.package} ${c.release.version}` }),
          });
        }
        return;
      }
      const codemod = codemods.find(name);
      if (codemod === undefined) {
        const known = codemods.list().map((c) => c.name);
        throw new DeveloperError('leyyo.cli.codemod.unknown', `There is no codemod ${name}`, {
          codemod: name,
          known,
          hint: 'A codemod is named after what it rewrites; leyyo codemod without a name lists them.',
          fix: `Run one of them: leyyo codemod ${known[0] ?? 'formats'}.`,
        });
      }
      const isCheck = parsed.flags['check'] === 'true';
      const changes = runCodemod(
        codemod,
        selectedPackages.dirs(ctx.pwd, parsed.flags['workspace']),
        ctx.pwd,
        !parsed.isDryRun && !isCheck,
      );
      if (isCheck && changes > 0) {
        throw new DeveloperError(
          'leyyo.cli.codemod.open',
          `${String(changes)} places the codemod ${name} rewrites`,
          {
            codemod: name,
            count: changes,
            hint: 'Each place is listed above with the code before and after.',
            fix: `Run leyyo codemod ${name} and commit what it rewrites.`,
          },
        );
      }
    },
  },
  doctor: {
    summary: 'checks the project against the rules; --fix fixes what it can',
    description:
      'Checks the project against the mechanical rules (keywords, the stability of a published package, package.json, scripts, .gitignore, hook, .nvmrc, banners, assets, guard; README promises without a test id are warnings; lists the transport exceptions: *_INSECURE_REASON keys, insecure options, TRANSPORT_TRUSTED_HOSTS) and runs the rules of @leyyo/cli-eslint with the ESLint of the project; an application of leyyo new gets the rules that fit it (.gitignore, .nvmrc, its sources, types.json of leyyo extract, and, when it deploys to a platform with a preset in the catalog of @leyyo/platform, seen by a deployment file the catalog names for it (fly.toml, ...) or by the variable of the platform, warnings that name the start warning they stand for: a preset no source imports (leyyo.platform.preset.missing), a preset imported without @leyyo/caller-ip, its only reader (leyyo.platform.preset.unread), and CALLER_IP_TRUSTED_PROXIES not set (leyyo.platform.proxy.untrusted), without which the caller is the proxy) and keeps its own scripts; --fix fixes what it can; --json writes the findings for tools (it fails on the same ones) [--fix] [--json]',
    flags: ['fix', 'json'],
    run: async (ctx, parsed) => {
      const isFix = parsed.flags['fix'] === 'true';
      // Only reading, the ESLint run (a process of its own) goes on beside the other checks; a
      // fixing one waits, so the two never write the same file at once (common-2069).
      const linting = isFix ? undefined : doctorLint.find(ctx.root);
      const checked = doctor(ctx.root, { isFix });
      // The rules of single files and the size of classes come from the project's ESLint
      // (@leyyo/cli-eslint), so the editor, CI and doctor say the same.
      const linted = await (linting ?? doctorLint.find(ctx.root, { isFix }));
      const result = {
        problems: [...checked.problems, ...linted.problems],
        fixed: [...checked.fixed, ...linted.fixed],
      };
      // The transport exceptions of the project, as the health check lists them at runtime.
      const exceptions = checked.transportExceptions ?? [];
      const isJson = parsed.flags['json'] === 'true';
      if (isJson) {
        printJson({ ...result, transportExceptions: exceptions });
      }
      if (!isJson && exceptions.length > 0) {
        log.info('transport exceptions', {
          count: exceptions.length,
          exceptions: exceptions.map(
            (e) =>
              `${e.file} ${e.key}${e.hosts === undefined ? '' : `=${e.hosts}`}: ${e.reason === undefined ? '(no literal reason)' : `'${e.reason}'`}`,
          ),
        });
      }
      for (const problem of isJson ? [] : result.fixed) {
        log.info('fixed', { rule: problem.rule, file: problem.file, problem: problem.message });
      }
      for (const problem of isJson ? [] : result.problems) {
        log.warn(problem.message, {
          rule: problem.rule,
          file: problem.file,
          ...(problem.isWarning === true ? { recommendation: true } : {}),
          ...(problem.isFixable ? { fix: 'leyyo doctor --fix' } : {}),
        });
      }
      // Recommendations (the size of classes, ESLint findings at warn) never fail the command.
      const failing = result.problems.filter((p) => p.isWarning !== true);
      if (failing.length > 0) {
        throw new DeveloperError(
          'leyyo.cli.doctor.problems',
          `${String(failing.length)} problem${failing.length === 1 ? '' : 's'} in ${ctx.root}`,
          {
            count: failing.length,
            hint: 'leyyo doctor checks the mechanical rules of the project; each problem above names its rule and file.',
            fix: 'Run leyyo doctor --fix to fix what it can, then correct the rest by hand as the warnings above say, and run leyyo doctor again.',
          },
        );
      }
      if (!isJson) {
        log.info('healthy', { root: ctx.root });
      }
    },
  },
  editor: {
    summary: 'writes the tasks and schemas of VS Code and IntelliJ',
    description:
      'Writes the editor files: VS Code tasks and IntelliJ run configurations for leyyo commit, bump, publish and leyyo-all, and the schema mappings of @leyyo/cli-schemas (texts, settings, cluster.yaml); merges, never drops your entries [--idea] [--vscode] [--dry-run]',
    flags: ['idea', 'vscode', 'dry-run'],
    run: (ctx, parsed) => {
      const result = editorFiles.write(ctx.root, {
        isIdea: parsed.flags['idea'] === 'true',
        isVscode: parsed.flags['vscode'] === 'true',
        isDryRun: parsed.isDryRun,
      });
      for (const file of result.written) {
        log.info(parsed.isDryRun ? 'would write' : 'written', { file });
      }
      for (const note of result.notes) {
        log.warn(note, {});
      }
      if (result.written.length === 0) {
        log.info('up to date', { root: ctx.root });
      }
    },
  },
  info: {
    summary: 'shows the leyyo packages: ranges, installed copies, registry',
    description:
      'Shows every @leyyo dependency: its ranges, installed copies and the registry version; warns on ranges the registry version is outside of and on second copies [--scope @x] [--registry k] [--json]',
    flags: ['scope', 'json'],
    run: (ctx, parsed) => {
      const infos = dependencyInfo(ctx.shell, ctx.root, depOptions(ctx, parsed));
      if (parsed.flags['json'] === 'true') {
        printJson(infos);
        return;
      }
      for (const info of infos) {
        log.info(info.name, {
          ranges: [...new Set(info.uses.map((u) => u.range))],
          installed: info.copies.map((c) => c.version),
          latest: info.latest,
          ...(info.isOwn ? { own: true } : {}),
        });
      }
      for (const info of infos.filter((i) => i.isOutdated)) {
        log.warn('the registry version is outside a range; leyyo update raises it', {
          name: info.name,
          latest: info.latest,
          ranges: info.uses.map((u) => `${u.file} ${u.kind}: ${u.range}`),
        });
      }
      for (const info of infos.filter((i) => i.isDuplicate)) {
        log.warn('more than one copy is installed (one); align the versions or use overrides', {
          name: info.name,
          copies: info.copies.map((c) => `${c.version} ${c.dir}`),
        });
      }
    },
  },
  update: {
    summary: 'raises the ranges of the leyyo packages',
    description:
      'Raises every @leyyo range the registry version is outside of to ^<version>, together: a package whose new version needs peers the project would not get is held back; then npm install, then the codemods of the breaking releases the raises crossed [--dry-run] [--no-install] [--no-codemods] [--scope @x] [--registry k]',
    flags: ['dry-run', 'no-install', 'no-codemods', 'scope'],
    run: (ctx, parsed) => {
      const changes = updateDependencies(ctx.shell, ctx.root, {
        ...depOptions(ctx, parsed),
        isDryRun: parsed.isDryRun,
        isInstall: parsed.flags['no-install'] !== 'true',
      });
      for (const change of changes.filter((c) => c.misfits !== undefined)) {
        log.warn('held back: the new version needs peers the project would not get', {
          name: change.name,
          file: change.file,
          to: change.next,
          misfits: change.misfits,
        });
      }
      for (const change of changes.filter((c) => c.misfits === undefined)) {
        log.info(parsed.isDryRun ? 'would raise' : 'raised', {
          name: change.name,
          file: change.file,
          kind: change.kind,
          from: change.range,
          to: change.next,
        });
      }
      if (changes.length === 0) {
        log.info('every range is current');
      }
      // The rewrites of the breaking releases the raises crossed (cli-419), after the install, so
      // the code already meets the new versions when the developer builds it.
      if (parsed.flags['no-codemods'] !== 'true') {
        for (const codemod of codemods.due(changes)) {
          log.info(parsed.isDryRun ? 'would run codemod' : 'codemod', {
            name: codemod.name,
            release: `${codemod.release?.package ?? ''} ${codemod.release?.version ?? ''}`,
            does: codemod.description,
          });
          runCodemod(codemod, allPackageDirs(ctx.root), ctx.root, !parsed.isDryRun);
        }
      }
      if (!parsed.isDryRun) {
        logAgentContext(ctx.root);
      }
    },
  },
  new: {
    summary: 'creates an application, or a library monorepo with --mono',
    description: `Creates a Leyyo application <name> here (with . in this folder, named after it) that answers GET /hello (npm run dev, npm test, npm start) and installs its packages (npm install, unless --no-install), with AGENTS.md for coding agents; --template starts it with a use case instead (crud: an entity on SQLite with its routes; scheduler: a timed job and a route that runs it; serverless: a function on AWS Lambda; events: an event published to NATS and its listener, which needs the container ly-nats running); --platform imports the preset of the container platform it deploys to (a platform of the catalog of @leyyo/platform with a preset: the header its proxy writes the client address into), adds @leyyo/caller-ip, the reader of that header, for every call (src/caller-ip.ts) and notes CALLER_IP_TRUSTED_PROXIES in the README, with any template but serverless; --mono creates a library monorepo <name>-mono with its base workspace instead: new <name> [--template crud|scheduler|serverless|events] [--platform ${platformPresets.ids().join('|')}] [--mono] [--scope @acme] [--github acme] [--doc "<text>"] [--fqn x.y] [--no-git] [--no-install] [--no-banner] [--dry-run]`,
    flags: [
      'template',
      'platform',
      'mono',
      'scope',
      'github',
      'doc',
      'fqn',
      'author',
      'core',
      'no-git',
      'no-install',
      'no-banner',
      'dry-run',
    ],
    run: (ctx, parsed) => {
      const { flags } = parsed;
      const pick = (key: string): Record<string, string> => {
        const value = flags[key];
        return value === undefined ? {} : { [key]: value };
      };
      const result = newProject(ctx.pwd, parsed.words[0], {
        ...pick('scope'),
        ...pick('github'),
        ...pick('fqn'),
        ...pick('author'),
        ...pick('core'),
        ...(flags['doc'] === undefined ? {} : { description: flags['doc'] }),
        // Checked by newProject, which names the templates when the value is none of them.
        ...(flags['template'] === undefined ? {} : { template: flags['template'] as NewTemplate }),
        // Checked by newProject too, which names the platforms of the catalog that have a preset.
        ...pick('platform'),
        isMono: flags['mono'] === 'true',
        isGitInit: flags['no-git'] !== 'true',
        isInstall: flags['no-install'] !== 'true',
        isBanner: flags['no-banner'] !== 'true',
        isDryRun: parsed.isDryRun,
        shell: ctx.shell,
      });
      if (parsed.isDryRun) {
        for (const file of result.files) {
          log.info('would write', { file: path.relative(ctx.pwd, path.join(result.dir, file)) });
        }
        return;
      }
      log.info('created', { dir: result.dir, files: result.files.length });
      for (const step of result.next) {
        log.info('next', { step });
      }
    },
  },
  generate: {
    summary: 'writes a new file of a kind; lists the kinds without one',
    description:
      'Writes a new file of a kind with its export, text and test: generate <kind> <Name> [--dry-run] [-w <workspace>]; without a kind it lists the kinds',
    run: (ctx, parsed) => {
      const [kind, name] = parsed.words;
      if (kind === undefined) {
        for (const [k, description] of Object.entries(generateKinds())) {
          log.info(k, { description });
        }
        return;
      }
      const flags = {
        ...parsed.flags,
        ...(parsed.message === undefined ? {} : { message: parsed.message }),
      };
      const result = generate(ctx.pwd, kind, name, {
        flags,
        isDryRun: parsed.isDryRun,
        shell: ctx.shell,
      });
      for (const file of result.files) {
        log.info(parsed.isDryRun ? 'would write' : file.isNew ? 'created' : 'changed', {
          file: path.relative(ctx.pwd, file.file),
        });
      }
      for (const note of result.notes) {
        log.warn(note);
      }
      if (!parsed.isDryRun && result.files.length > 0) {
        // The type records follow the new classes at once, so `npm run check` passes without a
        // `leyyo extract` or a running `npm run dev` (nvl-t509).
        try {
          const dir = Workspace.find(ctx.pwd, parsed.flags['workspace']).dir;
          const typed = packageExtract.run(dir, { isWrite: true });
          if (typed.problems.length > 0) {
            log.warn('some types cannot be written yet; run leyyo extract to see them', {
              problems: typed.problems.length,
            });
          }
        } catch (e) {
          log.warn('the type records were not written; run leyyo extract', {
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }
    },
  },
  minify: {
    summary: 'minifies dist',
    description:
      'Minifies dist/**/*.js with terser and source maps (class and function names kept)',
    flags: [],
    run: async (ctx) => {
      for (const file of await minify(ctx.root)) {
        log.info('minified', { file: file.file, before: file.before, after: file.after });
      }
    },
  },
  guard: {
    summary: 'checks the versions of a commit',
    description: 'The pre-commit check of the versions; the word install sets up the hook',
    flags: [],
    run: (ctx, parsed) => {
      if (parsed.words[0] === 'install') {
        installGuard(ctx.shell, ctx.root);
        log.info('commit guard installed', { root: ctx.root });
      } else {
        guard(ctx.shell, ctx.root);
      }
    },
  },
  proto: {
    summary: 'generates the code and the document of the .proto files',
    description:
      'Generates the code and the API document of the .proto files of a {name}-contracts package with buf, then lints them; proto init writes buf.yaml and buf.gen.yaml: proto [init] [--check] [--dry-run] [-w <workspace>]. --check writes nothing and fails when a generated file is out of date; --dry-run lists what it would write.',
    flags: ['check', 'dry-run', 'workspace'],
    run: (ctx, parsed) => {
      const { dir } = Workspace.find(ctx.pwd, parsed.flags['workspace']);
      if (parsed.words[0] === 'init') {
        for (const file of protoTool.init(dir, { isDryRun: parsed.isDryRun })) {
          log.info(parsed.isDryRun ? 'would create' : 'created', { file });
        }
        log.info('next', {
          step: 'npm i -D @bufbuild/buf @bufbuild/protoc-gen-es, then leyyo proto',
        });
        return;
      }
      const isCheck = parsed.flags['check'] === 'true';
      if (!isCheck && !parsed.isDryRun) {
        protoTool.generate(dir, ctx.shell);
        return;
      }
      const stale = protoTool.stale(dir, ctx.shell);
      for (const file of stale) {
        log.info(isCheck ? 'out of date' : 'would write', { file });
      }
      if (isCheck && stale.length > 0) {
        throw new DeveloperError(
          'leyyo.cli.proto.open',
          `${String(stale.length)} files generated from proto/ are out of date`,
          {
            dir,
            files: stale,
            hint: 'The code and the document of the .proto files are committed; an old one serves a contract the .proto files no longer say.',
            fix: 'Run leyyo proto and commit what it writes.',
          },
        );
      }
    },
  },
  'clean-check': {
    summary: 'fails unless the working tree is a pushed commit',
    description: 'Fails unless the working tree matches a pushed commit',
    flags: [],
    run: (ctx) => {
      cleanCheck(ctx.shell, ctx.root);
      log.info('clean', { root: ctx.root });
    },
  },
  clean: {
    summary: 'deletes dist, or node_modules with --modules',
    description:
      'Deletes dist/ of the project and of its workspaces, with --modules node_modules/ instead (the lock file stays) [--modules] [--dry-run]',
    flags: ['modules', 'dry-run'],
    run: (ctx, parsed) => {
      clean(ctx.root, parsed);
    },
  },
  id: {
    summary: 'takes the next ids of a project',
    description:
      "Takes the next ids of a project from the org's docs/ids.json (found upwards, or --root <folder>): id <project> [count] [--kind t|u|e|d]; --check checks every id of the org",
    flags: ['root', 'kind', 'check'],
    run: (ctx, parsed) => {
      const root = parsed.flags['root'];
      const file =
        root === undefined
          ? idCounter.find(ctx.pwd)
          : path.join(path.resolve(ctx.pwd, root), 'docs', 'ids.json');
      if (parsed.flags['check'] === 'true') {
        const result = idCounter.check(file);
        for (const problem of result.problems) {
          log.error('id problem', undefined, { problem });
        }
        if (result.problems.length > 0) {
          throw new CliCommandError({ command: 'id --check', project: path.dirname(file) });
        }
        log.info('ids ok', { ids: result.ids, tests: result.tests });
        return;
      }
      const [project = '', count = '1'] = parsed.words;
      const ids = idCounter.take(file, project, Number(count), parsed.flags['kind'] ?? '');
      process.stdout.write(`${ids.join('\n')}\n`);
    },
  },
  hub: {
    summary: 'signs a hub message by hand',
    description:
      "Signs a hub message by hand and prints it as one line of JSON: hub sign <channel> '<json>' [--key-file <file>]; the key of HUB_SIGNING_KEY without --key-file",
    flags: ['key-file'],
    run: async (ctx, parsed) => {
      const [action = '', channel = '', json = ''] = parsed.words;
      if (action !== 'sign') {
        throw new DeveloperError(
          'leyyo.cli.hub.unknown-action',
          `Not an action on a hub message: ${action || '(none)'}`,
          {
            action,
            hint: 'The one action is sign: it signs a downstream message of the hub for an operator who sends it by hand.',
            fix: "Write: sign <channel> '<json>' [--key-file <file>].",
          },
        );
      }
      const line = await hubSigner.sign({
        channel,
        json,
        keyFile: parsed.flags['key-file'],
        env: process.env,
        pwd: ctx.pwd,
      });
      process.stdout.write(`${line}\n`);
    },
  },
  cache: {
    summary: 'shows the caches on this machine; --apply removes the stale ones',
    description:
      "Shows the caches the tools grow on this machine (Node's compile cache, leyyo-* temp folders); --apply removes the stale ones (another Node.js version, or a day untouched); never npm's cache",
    flags: ['apply'],
    run: (_ctx, parsed) => {
      const entries = cacheTool.scan();
      for (const entry of entries.filter((e) => e.kind === 'compile-cache')) {
        log.info('compile cache', {
          path: entry.path,
          size: cacheTool.formatSize(entry.bytes),
          stale: entry.isStale,
        });
      }
      const temps = entries.filter((e) => e.kind === 'temp');
      const staleTemps = temps.filter((e) => e.isStale);
      log.info('leyyo temp folders', {
        count: temps.length,
        size: cacheTool.formatSize(temps.reduce((sum, e) => sum + e.bytes, 0)),
        stale: staleTemps.length,
        staleSize: cacheTool.formatSize(staleTemps.reduce((sum, e) => sum + e.bytes, 0)),
      });
      if (parsed.flags['apply'] === 'true') {
        const removed = cacheTool.clear(entries);
        log.info('removed', {
          count: removed.length,
          size: cacheTool.formatSize(removed.reduce((sum, e) => sum + e.bytes, 0)),
        });
      } else {
        log.info('next', { step: 'leyyo cache --apply removes the stale ones' });
      }
      log.info('npm cache', {
        step: 'npm never trims ~/.npm/_cacache; npm cache verify removes what no package needs',
      });
    },
  },
};

const ALL: Readonly<Record<string, Command>> = {
  show: {
    summary: 'shows the version, git state and staged message of every project',
    description: 'Shows the version, git state and staged message of every project',
    flags: [],
    run: (ctx) => {
      ctx.cluster.readState();
      for (const project of ctx.cluster.projects) {
        log.info('project', rowOf(project, false));
      }
    },
  },
  graph: {
    summary: 'shows which projects every project uses, in publish order',
    description: 'Shows which projects every project uses, in publish order',
    flags: [],
    run: (ctx) => {
      for (const project of ctx.cluster.projects) {
        log.info('uses', { project: project.name, uses: project.ancestors.map((p) => p.name) });
      }
    },
  },
  pull: each('git pull in every project', 'git', 'pull'),
  install: each('npm install in every project', 'npm', 'install'),
  check: each('npm run check in every project', 'npm', 'run', 'check'),
  lint: each('npm run lint in every project', 'npm', 'run', 'lint'),
  format: each('npm run format in every project', 'npm', 'run', 'format'),
  test: each('npm test in every project', 'npm', 'test'),
  doctor: each('leyyo doctor in every project', 'leyyo', 'doctor'),
  clean: {
    summary: 'deletes dist of every project, or node_modules with --modules',
    description:
      'Deletes dist/ in every project, with --modules node_modules/ instead (the lock files stay) [--modules] [--dry-run]',
    flags: ['modules', 'dry-run'],
    run: (ctx, parsed) => {
      for (const project of ctx.cluster.projects) {
        clean(project.pwd, parsed);
      }
    },
  },
  publish: {
    summary: 'publishes every changed project and those that use one, in order',
    description:
      'Publishes every changed project and every project that uses one, in dependency order; --dry-run only lists them [--registry k] [--dry-run] [<project> ...]',
    flags: ['dry-run'],
    run: (ctx, parsed) => {
      report(
        ctx.cluster.publish({
          ...(parsed.registry === undefined ? {} : { registry: parsed.registry }),
          ...(parsed.words.length === 0 ? {} : { only: parsed.words }),
          isDryRun: parsed.isDryRun,
        }),
        parsed.isDryRun,
      );
    },
  },
};

class CliImpl implements Cli {
  async one(args: readonly string[], pwd: string, shell: Shell = nodeShell): Promise<void> {
    await this._run(ONE, 'status', args, pwd, shell);
  }

  async all(args: readonly string[], pwd: string, shell: Shell = nodeShell): Promise<void> {
    await this._run(ALL, 'show', args, pwd, shell);
  }

  help(kind: 'one' | 'all', options: { readonly isInternal?: boolean } = {}): CommandHelp[] {
    const isInternal = options.isInternal === true;
    return kind === 'one'
      ? helpTool.of(ONE, { isGrouped: true, isInternal })
      : helpTool.of(ALL, { isGrouped: false, isInternal });
  }

  flags(kind: 'one' | 'all'): Readonly<Record<string, readonly string[] | undefined>> {
    const commands = kind === 'one' ? ONE : ALL;
    return Object.fromEntries(Object.entries(commands).map(([k, c]) => [k, c.flags]));
  }

  private async _run(
    commands: Readonly<Record<string, Command>>,
    fallback: string,
    args: readonly string[],
    pwd: string,
    shell: Shell,
  ): Promise<void> {
    const parsed = this._parse(args, fallback, commands === ONE);
    // One broken file of an installed package never ends a command (common-2069).
    const unreadable = dependencyFile.collect();
    try {
      await this._runParsed(commands, args, parsed, pwd, shell);
    } finally {
      this._warnUnreadable(parsed.command, unreadable.close());
    }
  }

  private async _runParsed(
    commands: Readonly<Record<string, Command>>,
    args: readonly string[],
    parsed: Parsed,
    pwd: string,
    shell: Shell,
  ): Promise<void> {
    const command = commands[parsed.command];
    const ctx = new Context(pwd, shell);
    // The commands the packages of the project bring (prd.4.2); only for one project.
    const brought = commands === ONE ? this._contributions(ctx, parsed) : [];
    const contributed =
      command === undefined ? contributions.find(brought, parsed.command) : undefined;
    // `--help` and `-h` only print; they never run the command (a publish once ran on `--help`).
    // After the task of `leyyo run` they belong to the task.
    const own = command === ONE['run'] ? cliPartOf(args, parsed.command, parsed.words[0]) : args;
    if (parsed.command === 'help' || own.includes('--help') || own.includes('-h')) {
      this._help(commands, brought, parsed);
      return;
    }
    if (contributed !== undefined) {
      const dirs = selectedPackages.dirs(ctx.pwd, parsed.flags['workspace']);
      contributions.run(shell, contributed, {
        ...contributions.parse(contributed, this._rest(args, parsed.command)),
        dirs,
        root: this._rootOf(ctx),
        isBuild: parsed.flags['build'] === 'true',
      });
      return;
    }
    const missing = command === undefined ? contributions.missing(parsed.command) : undefined;
    if (missing !== undefined) {
      throw missing;
    }
    if (command === undefined) {
      throw this._unknown(commands, parsed.command);
    }
    const claiming = brought.find((c) => c.kind === undefined && c.command === parsed.command);
    if (claiming !== undefined) {
      log.warn('a package brings a command the CLI has; the one of the CLI runs', {
        command: parsed.command,
        package: claiming.pkg,
      });
    }
    // The kinds named, or every one with --all, may have options of their own.
    const options = Object.assign(
      {},
      ...brought
        .filter(
          (c) =>
            c.command === parsed.command &&
            c.kind !== undefined &&
            (parsed.flags['all'] === 'true' || parsed.words.includes(c.kind)),
        )
        .map((c) => c.options),
    ) as Readonly<Record<string, CliOption>>;
    const names = Object.keys(options);
    const full =
      names.length === 0
        ? parsed
        : this._parse(
            args,
            parsed.command,
            true,
            names.filter((n) => options[n]?.value !== undefined),
          );
    this._refuseUnknownFlags(command, full, names);
    // Before it commits, writes or starts anything.
    if (parsed.command === 'dev' || parsed.command === 'publish') {
      checkPlatform(`leyyo ${parsed.command}`);
    }
    await command.run(new Context(pwd, shell), full);
  }

  /**
   * Prints the help: the screen, the page of the command named (`help build`, `build --help`), or
   * with `--json` the same for tools; `--internal` shows the commands the screen leaves out.
   */
  private _help(
    commands: Readonly<Record<string, Command>>,
    brought: readonly Contribution[],
    parsed: Parsed,
  ): void {
    const kind = commands === ONE ? 'one' : 'all';
    const program = kind === 'one' ? 'leyyo' : 'leyyo-all';
    const isJson = parsed.flags['json'] === 'true';
    const print = (value: CommandHelp | readonly CommandHelp[], text: () => string): void => {
      process.stdout.write(isJson ? `${JSON.stringify(value, null, 2)}\n` : text());
    };
    const internal = this.help(kind, { isInternal: true });
    if (parsed.command === 'help' && parsed.flags['internal'] === 'true') {
      print(internal, () => helpTool.screen(program, internal));
      return;
    }
    const shown: readonly CommandHelp[] = [
      ...this.help(kind).map((c) => this._withParts(c, brought)),
      ...brought
        // A kind for no command of this CLI has nothing to show; a command of the CLI stays its own.
        .filter((c) =>
          c.kind === undefined ? !Object.hasOwn(commands, c.command) : c.command !== '',
        )
        .map((c) => this._helpOf(c)),
    ];
    // `leyyo --help` parses as the default command with the flag.
    const [asked, part]: readonly (string | undefined)[] = parsed.isDefault
      ? []
      : parsed.command === 'help'
        ? parsed.words
        : [parsed.command, ...parsed.words];
    if (asked === undefined || asked === '-h') {
      print(shown, () => helpTool.screen(program, shown));
      return;
    }
    const name = kind === 'one' ? helpTool.longOf(asked) : asked;
    const all = [...shown, ...internal];
    const one =
      all.find((c) => c.name === `${name} ${part ?? ''}`) ?? all.find((c) => c.name === name);
    if (one === undefined) {
      throw this._unknown(commands, name);
    }
    print(one, () => helpTool.page(program, one));
  }

  /** A command of the CLI with the parts packages bring to it, also those the project lacks. */
  private _withParts(command: CommandHelp, brought: readonly Contribution[]): CommandHelp {
    const own = brought.flatMap(({ command: name, kind, summary, pkg }) =>
      name === command.name && kind !== undefined ? [{ name: kind, summary, package: pkg }] : [],
    );
    const lacking = contributions.known.flatMap(({ command: name, kind, summary, pkg }) =>
      name === command.name && kind !== undefined && !own.some((p) => p.name === kind)
        ? [{ name: kind, summary: summary ?? '', package: pkg, add: `leyyo add ${pkg} --dev` }]
        : [],
    );
    const parts = [...own, ...lacking];
    return parts.length === 0 ? command : { ...command, parts };
  }

  /** What a package brings, as the help shows it. */
  private _helpOf(c: Contribution): CommandHelp {
    const shared = c.shared.flatMap((name) => {
      const option = (CLI_SHARED_OPTIONS as Readonly<Record<string, CliOption | undefined>>)[name];
      return option === undefined ? [] : [{ name, ...option }];
    });
    const options = [
      ...Object.entries(c.options).map(([name, option]) => ({ name, ...option })),
      ...shared,
    ];
    const usage = c.usage === undefined ? '' : `leyyo ${c.command} ${c.usage}\n`;
    return {
      name: c.kind === undefined ? c.command : `${c.command} ${c.kind}`,
      group: 'From the packages of this project',
      summary: c.summary,
      details: `${usage}${c.description}`,
      // A kind takes the flags of its command, which its page shows.
      ...(c.kind === undefined
        ? { flags: [...options.map((o) => o.name), 'workspace', 'build'] }
        : {}),
      ...(options.length === 0 ? {} : { options }),
      package: c.pkg,
    };
  }

  private _unknown(commands: Readonly<Record<string, Command>>, name: string): DeveloperError {
    const known = Object.keys(commands).filter((c) => !helpTool.isInternal(c));
    return new DeveloperError(
      'leyyo.cli.unknown-command',
      `Unknown command ${name}; one of: ${known.join(', ')}`,
      {
        command: name,
        commands: known,
        hint: 'Only the commands listed in the message exist; a mistyped one is never guessed.',
        fix: `Use one of the listed commands; ${commands === ONE ? 'leyyo' : 'leyyo-all'} help shows each with what it does.`,
      },
    );
  }

  /**
   * Refuses a flag the command does not take, before it does anything: `publish --dryrun` and
   * `publish -dry-run` would publish, and `commit --dry-run` would commit.
   * @throws {DeveloperError} `leyyo.cli.unknown-flag`.
   */
  private _refuseUnknownFlags(command: Command, parsed: Parsed, more: readonly string[]): void {
    const known = command.flags === undefined ? undefined : [...command.flags, ...more];
    // Only `--dry-run` takes a value among the flags without one.
    const names = Object.keys(parsed.flags).map((f) => (f.startsWith('dry-run=') ? 'dry-run' : f));
    const mistyped = (f: string): boolean => f !== '--dry-run' && /^--?dry/i.test(f);
    // A command that reads its flags itself still never takes a mistyped `--dry-run`.
    const unknown =
      known !== undefined
        ? (parsed.dashed[0] ?? names.filter((f) => !known.includes(f)).map((f) => `--${f}`)[0])
        : command === ONE['generate']
          ? [...parsed.dashed, ...names.map((f) => `--${f}`)].find(mistyped)
          : undefined;
    if (unknown === undefined) {
      return;
    }
    throw new DeveloperError(
      'leyyo.cli.unknown-flag',
      `leyyo ${parsed.command} takes no ${unknown}`,
      {
        command: parsed.command,
        flag: unknown,
        ...(known === undefined ? {} : { flags: known.map((f) => `--${f}`) }),
        hint: 'A flag the command does not know is refused before it does anything: ignored, a mistyped --dry-run would publish, commit or write for real.',
        fix:
          unknown === '--dry-run'
            ? `leyyo ${parsed.command} has no dry run; leave the flag out to run it for real.`
            : `Correct the flag or leave it out; leyyo ${parsed.command} --help shows the ones it takes. A word that starts with a dash goes after --.`,
      },
    );
  }

  /** Warns of the files of dependencies a command skipped; `doctor` reports them as findings. */
  private _warnUnreadable(command: string, files: readonly UnreadableFile[]): void {
    for (const f of command === 'doctor' ? [] : files) {
      log.warn('a file of a dependency cannot be read; the command went on without it', {
        package: f.package,
        file: f.file,
        ...(f.line === undefined ? {} : { line: f.line, column: f.column }),
        reason: f.reason,
        fix: 'Install the package again: delete its folder in node_modules and run npm install; build a linked one again (npm run build).',
      });
    }
  }

  /** The commands the packages of the project bring; none outside a project. */
  private _contributions(ctx: Context, parsed: Parsed): Contribution[] {
    try {
      return contributions.of(
        selectedPackages.dirs(ctx.pwd, parsed.flags['workspace']),
        this._rootOf(ctx),
      );
    } catch {
      // Outside a project there is nothing that brings a command.
      return [];
    }
  }

  /** The root of the project of `pwd`: the monorepo's, else the package's own folder. */
  private _rootOf(ctx: Context): string {
    return projectWorkspaces.rootOf(ctx.pwd) ?? ctx.pwd;
  }

  /** What followed the command, without the flags of the CLI itself (`-w`, `--build`). */
  private _rest(args: readonly string[], command: string): string[] {
    const rest: string[] = [];
    let isAfter = false;
    for (let at = 0; at < args.length; at++) {
      const arg = args[at] ?? '';
      if (!isAfter) {
        isAfter = arg === command;
        continue;
      }
      if (arg === '-w' || arg === '--workspace') {
        at++;
      } else if (arg !== '--build' && !arg.startsWith('--workspace=')) {
        rest.push(arg);
      }
    }
    return rest;
  }

  private _parse(
    args: readonly string[],
    fallback: string,
    hasShort: boolean,
    valued: readonly string[] = [],
  ): Parsed {
    const words: string[] = [];
    const dashed: string[] = [];
    let registry: string | undefined;
    let message: string | undefined;
    const flags = new Set<string>();
    const values: Record<string, string | undefined> = {};
    for (let index = 0; index < args.length; index++) {
      const arg = args[index] ?? '';
      if (arg === '--') {
        // What follows `--` is no flag of the CLI (`leyyo run <task> -- -w x`).
        words.push(...args.slice(index + 1));
        break;
      }
      const flag =
        arg === '-w' ? 'workspace' : arg.startsWith('--') ? (arg.slice(2).split('=')[0] ?? '') : '';
      if (VALUE_FLAGS.has(flag) || valued.includes(flag)) {
        const at = arg.indexOf('=');
        values[flag] = at === -1 ? args[++index] : arg.slice(at + 1);
      } else if (arg === '--registry' || arg === '-m' || arg === '--message') {
        const value = args[++index];
        if (arg === '--registry') {
          registry = value;
        } else {
          message = value;
        }
      } else if (arg.startsWith('--registry=')) {
        registry = arg.slice('--registry='.length);
      } else if (arg.startsWith('--message=')) {
        message = arg.slice('--message='.length);
      } else if (arg.startsWith('--')) {
        flags.add(arg);
        values[arg.slice(2)] = 'true';
      } else {
        words.push(arg);
        if (arg.startsWith('-') && arg !== '-') {
          dashed.push(arg);
        }
      }
    }
    const [typed, ...rest] = words;
    return {
      // The long name from here on: errors and logs write it, also for `leyyo x`.
      command: typed === undefined ? fallback : hasShort ? helpTool.longOf(typed) : typed,
      isDefault: typed === undefined,
      args,
      words: rest,
      dashed,
      registry,
      message,
      // `--dry-run=true` is a dry run too, never a real publish (03b-01); only `=false` is not.
      isDryRun: [...flags].some(
        (f) => f === '--dry-run' || (f.startsWith('--dry-run=') && f !== '--dry-run=false'),
      ),
      flags: values,
    };
  }
}

/** `leyyo sync`: the kinds alone, the catalog files with `--out`, else the server. */
async function sync(ctx: Context, parsed: Parsed): Promise<void> {
  const { flags, words } = parsed;
  const isAll = flags['all'] === 'true';
  const dirs = (): readonly string[] => selectedPackages.builtDirs(ctx.pwd, flags['workspace']);
  if (words.length === 0 && !isAll) {
    for (const k of syncKinds.of(dirs(), ctx.root)) {
      log.info('kind', {
        name: k.word,
        registers: k.summary,
        ...(k.pkg === undefined ? {} : { package: k.pkg }),
        ...(k.isMissing && k.pkg !== undefined ? { add: `leyyo add ${k.pkg} --dev` } : {}),
      });
    }
    log.info('kind', {
      name: MANIFEST_WORD,
      registers: 'the manifests themselves, a version once; alone, not part of --all',
    });
    return;
  }
  const packages = (): ReturnType<typeof syncTask.packages> => syncTask.packages(dirs());
  if (words.includes(MANIFEST_WORD)) {
    await publishManifests(ctx, parsed, packages);
    return;
  }
  const out = flags['out'];
  if (out !== undefined || flags['languages'] !== undefined) {
    const [kind = '', ...others] = words;
    const isTexts = kind === 'i18n';
    if (
      out === undefined ||
      out === '' ||
      isAll ||
      others.length > 0 ||
      flags['check'] === 'true' ||
      (!isTexts && flags['languages'] !== undefined)
    ) {
      throw new DeveloperError(
        'leyyo.cli.sync.files-usage',
        '--out <path> writes one kind to files, without --check; --languages belongs to leyyo sync i18n --out',
        {
          words,
          hint: 'i18n writes a folder of catalogs for translators, any other kind one JSON file of its definitions; neither calls the server.',
          fix: 'Run leyyo sync i18n --out texts --languages en,tr, or leyyo sync schema --out schemas.json.',
        },
      );
    }
    const target = path.resolve(ctx.pwd, out);
    const shown = path.relative(ctx.pwd, target) || '.';
    if (!isTexts) {
      const definitions = syncTask.definitions(kind, packages(), {
        root: ctx.root,
        shell: ctx.shell,
        flags,
        warn: (line) => {
          log.warn(line);
        },
      });
      if (!parsed.isDryRun) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `${JSON.stringify(definitions, null, 2)}\n`);
      }
      log.info(parsed.isDryRun ? 'would write definitions' : 'definitions written', {
        kind,
        out: shown,
        definitions: Object.keys(definitions).length,
      });
      return;
    }
    const languages = flags['languages']
      ?.split(',')
      .map((l) => l.trim())
      .filter((l) => l !== '');
    const files = parsed.isDryRun
      ? syncCatalogs.of(packages()).map((c) => `${c.name}.json`)
      : syncCatalogs.write(packages(), target, languages);
    log.info(parsed.isDryRun ? 'would write texts' : 'texts written', {
      out: shown,
      files: files.length,
    });
    return;
  }
  const isCheck = flags['check'] === 'true';
  const isWrite = !parsed.isDryRun && !isCheck;
  const kinds = isAll ? syncKinds.of(dirs(), ctx.root).map((k) => k.word) : words;
  const results = await syncTask.run([...new Set(kinds)], packages(), {
    flags,
    url: flags['url'],
    root: ctx.root,
    shell: ctx.shell,
    env: process.env,
    isWrite,
    isAll,
    out: (line) => process.stdout.write(`${line}\n`),
    warn: (line) => {
      log.warn(line);
    },
  });
  for (const r of results) {
    log.info(isWrite ? 'synced' : 'compared', {
      kind: r.kind,
      package: r.package,
      differences: r.differences.length,
      ...(r.isOlder ? { note: 'the server has a newer version; only what it lacks is added' } : {}),
    });
  }
  const open = results.reduce((sum, r) => sum + r.differences.length, 0);
  if (isCheck && open > 0) {
    throw new DeveloperError(
      'leyyo.cli.sync.open',
      `The server differs in ${String(open)} definitions`,
      {
        differences: open,
        hint: 'Each line above is one: + is missing on the server, ~ is another there, - is no longer defined.',
        fix: 'Run leyyo sync with the same kinds in the release pipeline, after the publish.',
      },
    );
  }
}

/** `leyyo sync manifest`: a line per package, and an error when one was not kept. */
async function publishManifests(
  ctx: Context,
  parsed: Parsed,
  packages: () => ReturnType<typeof syncTask.packages>,
): Promise<void> {
  const { flags, words } = parsed;
  if (
    words.length > 1 ||
    ['all', 'check', 'out', 'languages'].some((f) => flags[f] !== undefined)
  ) {
    throw new DeveloperError(
      'leyyo.cli.sync.manifest-usage',
      'sync manifest is run alone, with --url, --dry-run and -w only',
      {
        words,
        hint: 'It publishes whole manifests, each version once; the other kinds register single definitions, which a server may keep elsewhere.',
        fix: 'Run leyyo sync manifest, and the other kinds in a command of their own.',
      },
    );
  }
  const results = await syncTask.manifests(packages(), {
    url: flags['url'],
    root: ctx.root,
    shell: ctx.shell,
    env: process.env,
    isWrite: !parsed.isDryRun,
    warn: (line) => {
      log.warn(line);
    },
  });
  const open: string[] = [];
  for (const r of results) {
    const line = { package: r.package, version: r.version, digest: r.digest };
    if (!('outcome' in r)) {
      log.info('would publish manifest', {
        ...line,
        commit: r.source.commit,
        dependencies: r.dependencies?.digest ?? 'unknown',
      });
    } else if (r.outcome === 'created' || r.outcome === 'same') {
      log.info('manifest', { ...line, outcome: r.outcome, dependencies: r.dependencies });
    } else {
      open.push(`${r.package}@${r.version}`);
      log.warn('manifest', {
        ...line,
        outcome: r.outcome,
        ...(r.reason === undefined ? {} : { reason: r.reason }),
      });
    }
  }
  if (open.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.sync.manifest-open',
      `${String(open.length)} of ${String(results.length)} manifests are not kept: ${open.join(', ')}`,
      {
        packages: open,
        hint: 'conflict: the server has another manifest for the version, as the sources changed without a new version, or a newer Leyyo reads them differently. failed: the token may not publish the package, or the server refused the body.',
        fix: 'Raise the version of a package in conflict, build it and run the command again; what was kept is answered with same.',
      },
    );
  }
}

/**
 * Prints a listing of the packages of `pwd`: the one it is in, `-w`, or every workspace at the
 * root of a monorepo; without a kind, the kinds with their counts.
 */
function printListing(ctx: Context, parsed: Parsed): void {
  const { flags } = parsed;
  const [word] = parsed.words;
  const format: ListingFormat =
    flags['json'] === 'true' ? 'json' : flags['md'] === 'true' ? 'md' : 'table';
  const dirs = selectedPackages.dirs(ctx.pwd, flags['workspace']);
  const manifests = selectedPackages.manifests(dirs, flags['deps'] === 'true');
  if (word === undefined) {
    process.stdout.write(renderListing(kindCounts(manifests), format));
    return;
  }
  const isExpanded = flags['expand'] === 'true';
  // `--expand` opens the types of the dependencies too, without listing what they define.
  const lookup = isExpanded ? dirs.flatMap((d) => dependencyManifests(d)) : [];
  const direction =
    flags['produced'] === flags['consumed']
      ? undefined
      : flags['produced'] === 'true'
        ? 'produced'
        : 'consumed';
  const listing = listOf(word, manifests, {
    isExpanded,
    isPropagatedOnly: flags['propagated'] === 'true',
    lookup,
    ...(direction === undefined ? {} : { direction }),
  });
  if (listing === undefined) {
    throw new DeveloperError(
      'leyyo.cli.list.unknown',
      `There is no kind ${word}; list one of: ${LIST_WORDS.join(', ')}`,
      {
        word,
        hint: 'leyyo list reads one kind of definition from the sources; the word names that kind.',
        fix: 'Name one of them (leyyo list route), or run leyyo list to see the kinds with their counts.',
      },
    );
  }
  process.stdout.write(renderListing(listing, format));
  // Why it is empty goes to stderr, so the JSON of --json stays clean; it is no failure.
  const note = emptyNoteOf(word, listing, installedOf(dirs));
  if (note !== undefined) {
    process.stderr.write(`${note}\n`);
  }
}

/** Whether the command runs in CI: `CI` as every CI service sets it; empty, `0` and `false` are none. */
function isCi(): boolean {
  return !['', '0', 'false'].includes(process.env['CI'] ?? '');
}

/**
 * `leyyo convert nest --check`: the check `leyyo doctor` runs on a converted project, alone.
 * @throws {DeveloperError} `leyyo.cli.convert.open` while manual, unsupported or unknown items
 * are open or the markers are broken.
 */
function runConvertCheck(dir: string): void {
  const check = checkConvert(dir);
  if (check === undefined) {
    log.info('no conversion here', { dir });
    return;
  }
  for (const id of check.closed) {
    log.info('closed: its marker is gone', { id });
  }
  for (const f of check.findings) {
    log.warn(renderConvertFinding(f), f.isWarning ? { recommendation: true } : {});
  }
  const errors = check.findings.filter((f) => !f.isWarning).length;
  if (errors > 0) {
    throw new DeveloperError(
      'leyyo.cli.convert.open',
      `${String(errors)} open items of the conversion in ${dir}`,
      {
        count: errors,
        hint: 'manual, unsupported and unknown items do not compile; review, contract and config are warnings.',
        fix: 'Finish each place marked leyyo-convert#N (grep -rn "leyyo-convert" .), remove its marker, and run the check again.',
      },
    );
  }
}

/**
 * The nearest folder with a package.json from `pwd` upwards: the project `leyyo convert nest`
 * converts without `-w`.
 * @throws {DeveloperError} `leyyo.cli.convert.no-project` when there is none.
 */
function nearestPackage(pwd: string): string {
  for (let dir = path.resolve(pwd); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
    if (path.dirname(dir) === dir) {
      throw new DeveloperError(
        'leyyo.cli.convert.no-project',
        `No package.json in ${pwd} or above`,
        {
          pwd,
          hint: 'leyyo convert nest converts one NestJS project: the folder of its package.json.',
          fix: 'Run it in the folder of the NestJS project, or name the workspace: leyyo convert nest -w <workspace>.',
        },
      );
    }
  }
}

/**
 * The packages a project has: the dependencies of every kind and the names of its package
 * folders and of the root above them.
 */
function installedOf(dirs: readonly string[]): ReadonlySet<string> {
  const installed = new Set<string>();
  const roots = new Set(dirs);
  for (const dir of dirs) {
    const root = projectWorkspaces.rootOf(dir);
    if (root !== undefined) {
      roots.add(root);
    }
  }
  for (const dir of roots) {
    const json = packageJson.read(dir);
    if (json === undefined) {
      continue;
    }
    if (json.name !== undefined) {
      installed.add(json.name);
    }
    for (const deps of [json.dependencies, json.devDependencies, json.peerDependencies]) {
      Object.keys(deps ?? {}).forEach((name) => installed.add(name));
    }
  }
  return installed;
}

/**
 * Lists the docs of the installed `@leyyo/*` packages in `AGENTS.md` after `add` and `update`
 * (cli-437) and logs the file when it changed.
 */
function logAgentContext(root: string): void {
  const result = agentContext.refresh(root);
  if (result?.isChanged === true) {
    log.info('agent context written', {
      file: path.relative(root, result.file),
      packages: result.docs.length,
    });
  }
}

/** Runs a codemod over package folders and logs each change, with its folder relative to `base`; answers how many. */
function runCodemod(
  codemod: Codemod,
  dirs: readonly string[],
  base: string,
  isWrite: boolean,
): number {
  let count = 0;
  for (const dir of dirs) {
    const workspace = path.relative(base, dir) || '.';
    for (const c of codemod.run(dir, { isWrite }).changes) {
      count++;
      log.info(isWrite ? 'rewritten' : 'would rewrite', {
        codemod: codemod.name,
        workspace,
        file: `${c.file}:${String(c.line)}`,
        before: c.before,
        after: c.after,
      });
    }
  }
  return count;
}

/** Every package folder of the project with sources: the root and its workspaces. */
function allPackageDirs(root: string): string[] {
  return [...new Set([root, ...projectWorkspaces.dirsOf(root)])].filter((d) =>
    fs.existsSync(path.join(d, 'src')),
  );
}

/** The scope and the registry URL of `info` and `update`. */
function depOptions(ctx: Context, parsed: Parsed): { scope?: string; registry?: string } {
  const scope = parsed.flags['scope'];
  const registry = parsed.registry === undefined ? undefined : ctx.registries[parsed.registry];
  if (parsed.registry !== undefined && registry === undefined) {
    throw new DeveloperError('leyyo.cli.unknown-registry', `No registry ${parsed.registry}`, {
      registry: parsed.registry,
      known: Object.keys(ctx.registries),
      hint: '--registry takes a registry key, not a URL: one of registry.available in cluster.yaml, or verdaccio without a cluster.',
      fix: `Use one of the known keys (--registry ${Object.keys(ctx.registries)[0] ?? 'verdaccio'}), or add the key and its URL under registry.available in cluster.yaml.`,
    });
  }
  return {
    ...(scope === undefined ? {} : { scope }),
    ...(registry === undefined ? {} : { registry }),
  };
}

/** The version files of a workspace (its folder under `workspaces/`, or its package name). */
function versionFilesOf(root: string, workspace: string): string[] {
  const folders = projectWorkspaces.named(root, workspace);
  return versionFiles(root).filter((file) => {
    const dir = path.posix.dirname(file);
    return (
      folders.some((f) => dir === f || dir.startsWith(`${f}/projects/`)) ||
      packageJson.read(path.dirname(path.join(root, file)))?.name === workspace
    );
  });
}

/**
 * A shortcut of `leyyo run <task>` (`leyyo migrate`, `leyyo seed`): everything after the command
 * goes to the task unchanged (`--mysql reports`), except the flags of `leyyo run` itself
 * (`--build`, `-w <workspace>`); the parser of the CLI never rejects the `--<tech>` flags.
 */
/** An area of `@leyyo/migrate`: a kebab-case word (`sql`, `document`). */
const AREA_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * `leyyo migrate` and `leyyo seed`: the task `<area>.migrate` / `<area>.seed` of the application,
 * the area its first word when it is no flag (`leyyo migrate document --mongodb`), `sql` without
 * one (the user, 2026-11-18); the rest goes to the task as it was given.
 * @throws {DeveloperError} `leyyo.cli.migrate.invalid-area` for an area that is no kebab-case word.
 */
function areaTask(kind: 'migrate' | 'seed', summary: string, description: string): Command {
  return {
    summary,
    description,
    run: (ctx, parsed) => {
      const workspace = parsed.flags['workspace'];
      const args = taskArgsOf(parsed.args, parsed.command, parsed.command);
      const [first] = args;
      const hasArea = first !== undefined && !first.startsWith('-');
      if (hasArea && !AREA_PATTERN.test(first)) {
        throw new DeveloperError(
          'leyyo.cli.migrate.invalid-area',
          `${first} is no area of the migrations`,
          {
            area: first,
            hint: 'The first word after the command names the area (sql, document); the connections follow as --<tech> [name].',
            fix: `leyyo ${kind} document --mongodb, or leyyo ${kind} --postgres for the SQL area.`,
          },
        );
      }
      const task = `${hasArea ? first : 'sql'}.${kind}`;
      const app = runTask(ctx.shell, ctx.root, task, hasArea ? args.slice(1) : args, {
        isBuild: parsed.flags['build'] === 'true',
        ...(workspace === undefined ? {} : { workspace }),
      });
      log.info('task run', { app, task });
    },
  };
}

/** The part of a command line up to the task of `leyyo run` (all of it without a task). */
function cliPartOf(args: readonly string[], command: string, task: string | undefined): string[] {
  const at = args.indexOf(command);
  const taskAt = task === undefined || at === -1 ? -1 : args.indexOf(task, at + 1);
  return taskAt === -1 ? [...args] : args.slice(0, taskAt);
}

/**
 * The arguments of the task of `leyyo run`: everything after the task, as it was given (`--count
 * 5`, `-m x`, `--registry y` are the task's). Only the flags of `leyyo run` itself are taken out
 * (`--build`, `-w <workspace>`, `--workspace[=<workspace>]`); after `--` nothing is. A shortcut
 * of `leyyo run` passes its own command as `task`.
 */
function taskArgsOf(args: readonly string[], command: string, task: string | undefined): string[] {
  // A shortcut (`leyyo migrate`) is its own task: what follows the command is the task's.
  const before =
    task === command ? args.slice(0, args.indexOf(command)) : cliPartOf(args, command, task);
  if (task === undefined || before.length === args.length) {
    return [];
  }
  const out: string[] = [];
  const after = args.slice(before.length + 1);
  for (let at = 0; at < after.length; at++) {
    const arg = after[at] ?? '';
    if (arg === '--') {
      out.push(...after.slice(at + 1));
      break;
    }
    if (arg === '-w' || arg === '--workspace') {
      at++;
    } else if (arg !== '--build' && !arg.startsWith('--workspace=')) {
      out.push(arg);
    }
  }
  return out;
}

/** The message staged in the git folder (`leyyo stage`), if any; also in a linked worktree. */
function stagedMessage(root: string): string | undefined {
  const file = stagedFileOf(root);
  return file !== undefined && fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').trim() || undefined
    : undefined;
}

function clearStaged(root: string): void {
  const file = stagedFileOf(root);
  if (file !== undefined) {
    fs.rmSync(file, { force: true });
  }
}

/** The answer of an inspecting command with `--json`: plain JSON on stdout, no log line. */
function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function rowOf(project: Project, isFull: boolean): Record<string, unknown> {
  return {
    project: project.name,
    version: project.version,
    dirty: project.git?.dirty,
    ahead: project.git?.ahead,
    behind: project.git?.behind,
    staged: project.staged,
    ...(project.isAffected ? { affectedBy: project.affectedBy.map((p) => p.name) } : {}),
    ...(isFull
      ? {
          uses: project.ancestors.map((p) => p.name),
          usedBy: project.descendants.map((p) => p.name),
        }
      : {}),
  };
}

/**
 * Logs what a publish did; a project that failed or was skipped fails the command, so
 * `leyyo-all publish` exits with an error.
 * @throws {CliCommandError} when a project failed or was skipped.
 */
function report(summary: Awaited<ReturnType<Cluster['publish']>>, isDryRun: boolean): void {
  log.info(isDryRun ? 'would publish' : 'publish done', {
    [isDryRun ? 'wouldPublish' : 'published']: summary.published.map(
      (p) => `${p.project}@${p.version}`,
    ),
    failed: summary.failed.map((f) => f.project),
    skipped: summary.skipped,
    current: summary.current,
    upToDate: summary.upToDate,
  });
  const notDone = [...summary.failed.map((f) => f.project), ...summary.skipped];
  if (notDone.length > 0) {
    throw new CliCommandError({ command: 'publish', project: notDone.join(', ') });
  }
}

/** The leyyo command line. */
export const cli: Cli = new CliImpl();
