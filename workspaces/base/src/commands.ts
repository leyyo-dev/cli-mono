import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeveloperError, logger } from '@leyyo/core';
import {
  dependencyFile,
  dependencyManifests,
  emptyNoteOf,
  generateTypes,
  LIST_WORDS,
  type ListingFormat,
  listOf,
  type Manifest,
  packageReading,
  readManifest,
  renderListing,
  type UnreadableFile,
  projectLayout,
} from '@leyyo/cli-manifest';
import { Cluster, CLUSTER_FILE } from './cluster.ts';
import { generate, generateKinds } from './generate/generate.ts';
import { Workspace } from './generate/workspace.ts';
import { addPackage } from './local/add.ts';
import { packageSearch } from './local/search.ts';
import { leyyoMcp } from './local/mcp.ts';
import { ENTRY_FILE } from './local/entry-imports.ts';
import { agentContext } from './local/agent-context.ts';
import { codemods, type Codemod } from './local/codemods.ts';
import { dependencyInfo, updateDependencies } from './local/deps.ts';
import { doctor } from './local/doctor.ts';
import { doctorLint } from './local/doctor-lint.ts';
import { editorFiles } from './local/editor.ts';
import { cacheTool } from './local/cache.ts';
import { idCounter } from './local/ids.ts';
import { hubSigner } from './local/hub-sign.ts';
import { copyAssets, packageDirs, writeBanners } from './local/files.ts';
import { fillPackages } from './local/fill.ts';
import { ownPackage } from './local/own-package.ts';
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
import { devCheck } from './local/dev-check.ts';
import { protoTool } from './local/proto.ts';
import { runTask } from './local/run-task.ts';
import { exportTexts, sendTexts, TEXT_SERVER_TOKEN } from './local/texts.ts';
import { CliCommandError } from './cli-command.error.ts';
import { checkConvert, clearConvert, renderConvertFinding } from './convert/convert-check.ts';
import { convertNest, renderConvertReport } from './convert/nest-convert.ts';
import {
  contributionsOf,
  missingContribution,
  runContribution,
  type Contribution,
} from './local/contributions.ts';
import { dev } from './local/dev.ts';
import { devServices } from './local/dev-services.ts';
import { explain } from './local/explain.ts';
import { explainRenderer } from './local/explain-renderer.ts';
import { appsOf, start } from './local/start.ts';
import { WatchedCommand } from './local/watched-command.ts';
import { commit, DEFAULT_REGISTRIES, publish, resetCommit } from './local/release.ts';
import { bump, readPackage, versionFiles } from './local/version.ts';
import type { Project } from './project.ts';
import { nodeShell, type Shell } from './shell.ts';
import { checkPlatform } from './local/platform-check.ts';
import { registryArgs } from './local/registry-args.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('Cli'));
const genLog = logger.named(FQN.of('Gen'));

/** The parts of a command line: the command, its words and its flags. */
interface Parsed {
  readonly command: string;
  /** The command line as it was given. */
  readonly args: readonly string[];
  readonly words: readonly string[];
  /** The words with one dash before `--` (`-dry-run`): no flag of the CLI is written so. */
  readonly dashed: readonly string[];
  readonly registry: string | undefined;
  readonly message: string | undefined;
  readonly isDryRun: boolean;
  readonly isMinified: boolean;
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
   * Runs a command of one project, the one `pwd` is in: `status` (default, needs a cluster),
   * `stage`, `unstage`, `version`, `assets`, `banner`, `bump`, `commit`, `reset`, `publish`, `minify`,
   * `guard`, `clean-check`, `clear-dist`, `clear-nm`, `caches`, `id`, `generate` (`g`), `new`, `info`, `update`,
   * `doctor`, `editor`, `fill`, `gen`, `codemod`, `hub`, `convert`, `start`, `dev`, `run`, `explain`, `migrate`, `seed`, `search`, `add`, `list`, `routes`, `config`, `openapi`.
   * @throws {DeveloperError} `leyyo.cli.unknown-command`.
   */
  one(args: readonly string[], pwd: string, shell?: Shell): Promise<void>;
  /**
   * Runs a command of every project of the cluster: `show` (default), `graph`, `pull`,
   * `install`, `check`, `lint`, `format`, `test`, `doctor`, `clear-dist`, `clear-nm`, `publish`.
   * @throws {DeveloperError} `leyyo.cli.unknown-command`.
   */
  all(args: readonly string[], pwd: string, shell?: Shell): Promise<void>;
  /** The commands of `one` or `all` with their descriptions. */
  help(kind: 'one' | 'all'): Readonly<Record<string, string>>;
  /**
   * The flags each command of `one` or `all` takes, without the dashes; `undefined` for a command
   * that reads its flags itself (`generate`, `run`).
   */
  flags(kind: 'one' | 'all'): Readonly<Record<string, readonly string[] | undefined>>;
}

const each = (description: string, command: string, ...args: string[]): Command => ({
  description,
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

const remove = (paths: readonly string[]): readonly string[] => ['rimraf', '--glob', ...paths];

const ONE: Readonly<Record<string, Command>> = {
  status: {
    description: 'Shows the version, git state, staged message and graph of this project',
    flags: [],
    run: (ctx) => {
      ctx.cluster.readState();
      const project = ctx.cluster.projectOf(ctx.pwd);
      log.info('status', rowOf(project, true));
    },
  },
  stage: {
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
    description: 'Drops the staged commit message of this project',
    flags: [],
    run: (ctx) => {
      const project = ctx.cluster.projectOf(ctx.pwd);
      project.stage(undefined);
      log.info('unstaged', { project: project.name });
    },
  },
  version: {
    description: 'Shows the local version of each package and the one in the registry',
    flags: [],
    run: (ctx, parsed) => {
      const project = ctx.cluster.projectOf(ctx.pwd);
      const url = ctx.cluster.registryUrl(parsed.registry);
      for (const pkg of project.packages) {
        let published: string | undefined;
        try {
          published = ctx.shell.capture(
            'npm',
            ['view', pkg.name, 'version', ...registryArgs(pkg.name, url)],
            project.pwd,
          );
        } catch {
          published = undefined;
        }
        log.info('version', { package: pkg.name, local: pkg.version, published });
      }
    },
  },
  assets: {
    description: 'Copies src/assets to dist/assets in every package folder',
    flags: [],
    run: (ctx) => {
      for (const dir of copyAssets(ctx.root)) {
        log.info('assets copied', { dir });
      }
    },
  },
  banner: {
    description: 'Writes the ASCII banner at the top of every README.md of the project',
    flags: [],
    run: (ctx) => {
      for (const file of writeBanners(ctx.root)) {
        log.info('banner written', { file });
      }
    },
  },
  bump: {
    description:
      'Raises the version of the packages that changed against HEAD (or of one: -w <workspace|package>): the build number, or minor | major | patch | beta | rc | <x.y.z>',
    flags: ['workspace'],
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
      );
      for (const r of result.raised) {
        log.info('version raised', { package: r.name ?? r.file, from: r.from, to: r.to });
      }
      for (const k of result.kept) {
        log.info('version kept, raised already', { package: k.name ?? k.file, version: k.to });
      }
    },
  },
  commit: {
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
    description:
      'Commits what is staged (with -m) and pushes, then tests, builds and publishes what the registry lacks: [--registry k] [-m "<message>"] [--minify] [--dry-run]',
    flags: ['minify', 'dry-run'],
    run: async (ctx, parsed) => {
      const root = ctx.root;
      const message = parsed.message ?? stagedMessage(root);
      const published = await publish(ctx.shell, root, {
        registries: ctx.registries,
        isMinified: parsed.isMinified,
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
    description: `Lists what the packages define, read from their sources: list <${LIST_WORDS.join('|')}> [--deps] [--json|--md] [-w <workspace>]; list asl [--expand] [--propagated]`,
    flags: ['deps', 'json', 'md', 'workspace', 'expand', 'propagated'],
    run: (ctx, parsed) => {
      printListing(ctx, parsed, parsed.words[0]);
    },
  },
  routes: {
    description:
      'The HTTP routes of the contracts and controllers (leyyo list routes) [--json|--md] [-w <workspace>]',
    flags: ['deps', 'json', 'md', 'workspace'],
    run: (ctx, parsed) => {
      printListing(ctx, parsed, 'routes');
    },
  },
  config: {
    description:
      'The config keys: environment name, type, default, secret (leyyo list config) [--json|--md] [-w <workspace>]',
    flags: ['deps', 'json', 'md', 'workspace'],
    run: (ctx, parsed) => {
      printListing(ctx, parsed, 'config');
    },
  },
  texts: {
    description: `The texts of the project as catalog files { version, name, type, data }: texts export --languages en,tr [--out texts] [-w <workspace>]; texts send <dir|file>... --url <text server> (adds only what the server lacks; token in ${TEXT_SERVER_TOKEN})`,
    flags: ['languages', 'out', 'workspace', 'url'],
    run: async (ctx, parsed) => {
      const [action, ...sources] = parsed.words;
      if (action === 'export') {
        const own = packageDirsOf(ctx, parsed);
        const out = path.resolve(ctx.pwd, parsed.flags['out'] ?? 'texts');
        const files = exportTexts(own, manifestsOf(own, false), {
          languages: (parsed.flags['languages'] ?? '')
            .split(',')
            .map((l) => l.trim())
            .filter((l) => l !== ''),
          out,
        });
        log.info('texts written', { out: path.relative(ctx.pwd, out) || '.', files: files.length });
        return;
      }
      const url = parsed.flags['url'];
      if (action === 'send' && sources.length > 0 && url !== undefined && url !== '') {
        const sent = await sendTexts(
          sources.map((s) => path.resolve(ctx.pwd, s)),
          url,
        );
        for (const s of sent) {
          log.info(s.isNew ? 'catalog added' : 'catalog merged', {
            name: s.name,
            added: s.added.length,
          });
        }
        return;
      }
      throw new DeveloperError('leyyo.cli.texts.usage', 'leyyo texts takes export or send', {
        action,
        hint: 'export writes the catalog files of the project; send adds what a text server lacks from them, never overwriting a text.',
        fix: 'Run leyyo texts export --languages en,tr, fill the empty texts, then leyyo texts send texts --url https://texts.example.com.',
      });
    },
  },
  start: {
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
    'Runs the migrations of the application, a shortcut of leyyo run <area>.migrate: migrate [<area>] [--<tech> [<connection>]] [--build] [-w <workspace>]; the area is sql without one (document for the document stores, widecolumn for the wide column databases, graphdb for the graph databases, columnar for the columnar databases, search for the search engines, vector for the vector stores, timeseries for the time series databases); --mysql runs the mysql connection main, --mysql reports the one named reports, none of them every connection',
  ),
  seed: areaTask(
    'seed',
    'Runs the seeds of the application (of DEPLOY_ENV), a shortcut of leyyo run <area>.seed: seed [<area>] [--<tech> [<connection>]] [--build] [-w <workspace>]; the area is sql without one (document for the document stores, widecolumn for the wide column databases, graphdb for the graph databases, columnar for the columnar databases, search for the search engines, vector for the vector stores, timeseries for the time series databases); --mysql runs the mysql connection main, --mysql reports the one named reports, none of them every connection',
  ),
  search: {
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
        process.stdout.write(`${JSON.stringify(hits, null, 2)}\n`);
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
          readPackage(fileURLToPath(new URL('../package.json', import.meta.url)))?.version ??
          '0.0.0',
      });
    },
  },
  add: {
    description:
      'Adds packages: a peer and dev dependency of a component, a dependency of an app, with their missing @leyyo peers, or a dev dependency only with --dev (a tool, a package for the tests): add <name[@range]>... [-w <workspace>] [--dev] [--no-install]',
    flags: ['workspace', 'dev', 'no-install'],
    run: (ctx, parsed) => {
      const workspace = parsed.flags['workspace'];
      const result = addPackage(ctx.shell, ctx.pwd, parsed.words, {
        isInstall: parsed.flags['no-install'] !== 'true',
        isDev: parsed.flags['dev'] === 'true',
        ...(workspace === undefined ? {} : { workspace }),
      });
      for (const dep of result.added) {
        log.info('added', {
          name: dep.name,
          range: dep.range,
          to: dep.kinds,
          package: result.workspace,
        });
      }
      for (const name of result.imported) {
        log.info('imported', { name, into: ENTRY_FILE, package: result.workspace });
      }
      for (const note of result.notes) {
        log.info('next', { step: note });
      }
      if (result.added.length > 0) {
        logAgentContext(ctx.root);
      }
    },
  },
  fill: {
    description:
      'Fills an empty @Field() from the TypeScript type of its field, an empty @Input() / @Output() from its method (names as their FQNs) and @Dto() of a generic DTO with its params; written types that do not fit are reported, and fail --check [--check] [--dry-run] [--update] [-w <workspace>]',
    flags: ['check', 'dry-run', 'update', 'workspace'],
    run: (ctx, parsed) => {
      const isCheck = parsed.flags['check'] === 'true';
      const isWrite = !isCheck && !parsed.isDryRun;
      const reports = fillPackages(
        packageDirsOf(ctx, parsed),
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
            hint: 'A @Field() without a type fails when its class is loaded, and leyyo-build manifest refuses to build it; a written type that does not fit the TypeScript type casts the values to another type.',
            fix: isCheck
              ? 'Run leyyo fill to write the empty ones and leyyo fill --update to replace the ones that do not fit; write the types it reports as problems by hand.'
              : "Write the types reported above by hand (@Field('...')), or give the named types an FQN, then run leyyo fill again.",
          },
        );
      }
    },
  },
  gen: {
    description:
      'Writes src/assets/leyyo/types.json, the records of the @Infer classes, the shapes and the handler signatures (names as their FQNs), src/leyyo/gen/lazy.ts, the records of the @Lazy() classes (src/leyyo/gen/lazy.<entry>.ts per entry when package.json names several: main, exports, bin), src/leyyo/gen/isolated.ts, the handles of the @Isolated() classes, and src/leyyo/gen/models.ts, the lookup and ref types of the entities, literals and enums; a package without a src/leyyo folder keeps src/leyyo.<name>.gen.ts; --check fails when a file is out of date, --watch writes it again on every change of src, --run runs a command next to the watch and starts it again after each write (the server of npm run dev) [--check] [--dry-run] [--watch [--run "<command>"]] [-w <workspace>]',
    flags: ['check', 'dry-run', 'watch', 'run', 'no-type-check', 'workspace'],
    run: (ctx, parsed): void | Promise<void> => {
      if (parsed.flags['watch'] === 'true') {
        return watchTypes(packageDirsOf(ctx, parsed), ctx.pwd, parsed.flags['run'], {
          isTypeCheck: parsed.flags['no-type-check'] !== 'true',
        });
      }
      const isCheck = parsed.flags['check'] === 'true';
      const isWrite = !isCheck && !parsed.isDryRun;
      let stale = 0;
      let problems = 0;
      for (const dir of packageDirsOf(ctx, parsed)) {
        const workspace = path.relative(ctx.pwd, dir) || '.';
        const result = generateTypes(dir, dependencyManifests(dir), { isWrite });
        for (const p of [...result.problems, ...result.warnings]) {
          log.warn(p.message, {
            workspace,
            file: `${p.file}:${String(p.line)}`,
            member: p.member === undefined ? p.class : `${p.class}.${p.member}`,
          });
        }
        // Types of other packages in a library: left out until those packages record them; never a
        // failure (in an application they are problems).
        for (const p of result.foreign) {
          log.warn(`${p.message} (another package's type; left out)`, {
            workspace,
            file: `${p.file}:${String(p.line)}`,
            member: p.member === undefined ? p.class : `${p.class}.${p.member}`,
          });
        }
        // The lazy records: one module, or one per entry of package.json (cli-651).
        for (const written of [result, ...result.lazy.modules, result.models]) {
          if (written.isWritten) {
            log.info('text' in written && written.text === undefined ? 'removed' : 'written', {
              workspace,
              file: path.relative(ctx.pwd, written.path),
            });
          } else if (written.isStale) {
            log.info(isCheck ? 'out of date' : 'would write', {
              workspace,
              file: path.relative(ctx.pwd, written.path),
            });
            stale++;
          }
        }
        problems += result.problems.length;
      }
      if ((isCheck && stale > 0) || (problems > 0 && !parsed.isDryRun)) {
        throw new DeveloperError(
          'leyyo.cli.gen.open',
          `${String(stale)} generated files are out of date, ${String(problems)} problems found`,
          {
            stale,
            problems,
            hint: 'The runtime reads the types of an @Infer class from types.json and starts the @Lazy() classes from the lazy module (src/leyyo/gen/lazy.ts), and the code types its lookups and refs from the models module (src/leyyo/gen/models.ts); an out-of-date file checks the input against old types, starts a lazy class by an old declaration or types a lookup or a ref wrong.',
            fix:
              problems === 0
                ? 'Run leyyo gen and commit what it writes: src/assets/leyyo/types.json and the modules in src/leyyo/gen/ (src/leyyo.<name>.gen.ts in a package without a src/leyyo folder).'
                : 'Fix the problems reported above (each line names its file and line: a class without an FQN, a type without a type expression, a decorator on a target it does not take, a misspelt type name, ...), then run leyyo gen again.',
          },
        );
      }
      return undefined;
    },
  },
  convert: {
    description:
      'Converts a NestJS project into a Leyyo one (ts-morph) and records every place in leyyo-convert.json (leyyo-convert.md for people), marked // leyyo-convert#N in the code: convert nest [<dir>] [--dry-run] [--fqn <prefix>] [--json] [--check]; convert clear [<dir>] [--dry-run] removes the notes (replaced, new, moved, redundant), and the record once nothing is open',
    flags: ['dry-run', 'fqn', 'json', 'check'],
    run: (ctx, parsed) => {
      const [from, target] = parsed.words;
      const dir = target === undefined ? nearestPackage(ctx.pwd) : path.resolve(ctx.pwd, target);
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
    description:
      'Rewrites the code of the packages; without a name it lists the codemods. codemod formats writes the built-ins text and integer of @Field / @Input / @Output as the formats leyyo.core.PlainText and leyyo.core.Integer; leyyo update runs the codemod of a breaking release it takes the project over [--dry-run] [-w <workspace>]',
    flags: ['dry-run', 'workspace'],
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
      runCodemod(codemod, packageDirsOf(ctx, parsed), ctx.pwd, !parsed.isDryRun);
    },
  },
  doctor: {
    description:
      'Checks the project against the mechanical rules (keywords, the stability of a published package, package.json, scripts, .gitignore, hook, .nvmrc, banners, assets, guard; README promises without a test id are warnings; lists the transport exceptions: *_INSECURE_REASON keys, insecure options, TRANSPORT_TRUSTED_HOSTS) and runs the rules of @leyyo/cli-eslint with the ESLint of the project; an application of leyyo new gets the rules that fit it (.gitignore, .nvmrc, its sources, types.json of leyyo gen, and, when it deploys to a platform with a preset in the catalog of @leyyo/platform, seen by a deployment file the catalog names for it (fly.toml, ...) or by the variable of the platform, warnings that name the start warning they stand for: a preset no source imports (leyyo.platform.preset.missing), a preset imported without @leyyo/caller-ip, its only reader (leyyo.platform.preset.unread), and CALLER_IP_TRUSTED_PROXIES not set (leyyo.platform.proxy.untrusted), without which the caller is the proxy) and keeps its own scripts; --fix fixes what it can',
    flags: ['fix'],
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
      if (exceptions.length > 0) {
        log.info('transport exceptions', {
          count: exceptions.length,
          exceptions: exceptions.map(
            (e) =>
              `${e.file} ${e.key}${e.hosts === undefined ? '' : `=${e.hosts}`}: ${e.reason === undefined ? '(no literal reason)' : `'${e.reason}'`}`,
          ),
        });
      }
      for (const problem of result.fixed) {
        log.info('fixed', { rule: problem.rule, file: problem.file, problem: problem.message });
      }
      for (const problem of result.problems) {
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
      log.info('healthy', { root: ctx.root });
    },
  },
  editor: {
    description:
      'Writes the editor files: VS Code tasks and IntelliJ run configurations for leyyo commit, bump, publish and leyyo-all, and the schema mappings of @leyyo/cli-schemas (texts, settings, cluster.yaml); merges, never drops your entries [--idea] [--vscode]',
    flags: ['idea', 'vscode'],
    run: (ctx, parsed) => {
      const result = editorFiles.write(ctx.root, {
        isIdea: parsed.flags['idea'] === 'true',
        isVscode: parsed.flags['vscode'] === 'true',
      });
      for (const file of result.written) {
        log.info('written', { file });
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
    description:
      'Shows every @leyyo dependency: its ranges, installed copies and the registry version; warns on ranges the registry version is outside of and on second copies [--scope @x] [--registry k]',
    flags: ['scope'],
    run: (ctx, parsed) => {
      const infos = dependencyInfo(ctx.shell, ctx.root, depOptions(ctx, parsed));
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
    description: `Creates a Leyyo application <name> here (with . in this folder, named after it) that answers GET /hello (npm run dev, npm test, npm start) and installs its packages (npm install, unless --no-install), with AGENTS.md for coding agents; --template starts it with a use case instead (crud: an entity on SQLite with its routes; scheduler: a timed job and a route that runs it; serverless: a function on AWS Lambda; events: an event published to NATS and its listener, which needs the container ly-nats running); --platform imports the preset of the container platform it deploys to (a platform of the catalog of @leyyo/platform with a preset: the header its proxy writes the client address into), adds @leyyo/caller-ip, the reader of that header, for every call (src/caller-ip.ts) and notes CALLER_IP_TRUSTED_PROXIES in the README, with any template but serverless; --mono creates a library monorepo <name>-mono with its base workspace instead: new <name> [--template crud|scheduler|serverless|events] [--platform ${platformPresets.ids().join('|')}] [--mono] [--scope @acme] [--github acme] [--doc "<text>"] [--fqn x.y] [--no-git] [--no-install] [--no-banner]`,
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
        shell: ctx.shell,
      });
      log.info('created', { dir: result.dir, files: result.files.length });
      for (const step of result.next) {
        log.info('next', { step });
      }
    },
  },
  generate: {
    description:
      'Writes a new file of a kind with its export, text and test: generate <kind> <Name> [--dry-run] [-w <workspace>]; leyyo generate help lists the kinds',
    run: (ctx, parsed) => {
      const [kind, name] = parsed.words;
      if (kind === undefined || kind === 'help') {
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
        // `leyyo gen` or a running `npm run dev` (nvl-t509).
        try {
          const dir = Workspace.find(ctx.pwd, parsed.flags['workspace']).dir;
          const typed = generateTypes(dir, dependencyManifests(dir), { isWrite: true });
          if (typed.problems.length > 0) {
            log.warn('some types cannot be written yet; run leyyo gen to see them', {
              problems: typed.problems.length,
            });
          }
        } catch (e) {
          log.warn('the type records were not written; run leyyo gen', {
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }
    },
  },
  minify: {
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
    description: 'The pre-commit check of the versions; `leyyo guard install` sets up the hook',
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
    description:
      'Generates the code and the API document of the .proto files of this workspace with buf, then lints them; proto init writes buf.yaml and buf.gen.yaml of a {name}-contracts package (leyyo rules mon.2.2.7, mon.2.2.10)',
    flags: [],
    run: (ctx, parsed) => {
      if (parsed.words[0] === 'init') {
        for (const file of protoTool.init(ctx.pwd)) {
          log.info('created', { file });
        }
        log.info('next', {
          step: 'npm i -D @bufbuild/buf @bufbuild/protoc-gen-es, then leyyo proto',
        });
        return;
      }
      protoTool.generate(ctx.pwd, ctx.shell);
    },
  },
  'clean-check': {
    description: 'Fails unless the working tree matches a pushed commit',
    flags: [],
    run: (ctx) => {
      cleanCheck(ctx.shell, ctx.root);
      log.info('clean', { root: ctx.root });
    },
  },
  'clear-dist': {
    description: 'Deletes dist/ of this project',
    flags: [],
    run: (ctx) => {
      ctx.shell.run('npx', remove(['dist', 'workspaces/*/dist']), ctx.root);
    },
  },
  'clear-nm': {
    description: 'Deletes node_modules/ of this project (the lock file stays)',
    flags: [],
    run: (ctx) => {
      ctx.shell.run('npx', remove(['node_modules', 'workspaces/*/node_modules']), ctx.root);
    },
  },
  id: {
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
    description:
      "Signs a hub message by hand and prints it as one line of JSON: hub sign <channel> '<json>' [--key-file <file>]; the key of HUB_SIGNING_KEY without --key-file",
    flags: ['key-file'],
    run: async (ctx, parsed) => {
      const [action = '', channel = '', json = ''] = parsed.words;
      if (action !== 'sign') {
        throw new DeveloperError(
          'leyyo.cli.hub.unknown-action',
          `leyyo hub has no ${action || 'empty'} action`,
          {
            action,
            hint: 'leyyo hub signs a downstream message of the hub for an operator who sends it by hand.',
            fix: "Use: leyyo hub sign <channel> '<json>' [--key-file <file>].",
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
  caches: {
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
        log.info('next', { step: 'leyyo caches --apply removes the stale ones' });
      }
      log.info('npm cache', {
        step: 'npm never trims ~/.npm/_cacache; npm cache verify removes what no package needs',
      });
    },
  },
};

/** Short names of commands: `leyyo g error X` is `leyyo generate error X`. */
const ALIASES: Readonly<Record<string, string>> = { g: 'generate' };

const ALL: Readonly<Record<string, Command>> = {
  show: {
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
  'clear-dist': each(
    'Deletes dist/ in every project',
    'npx',
    ...remove(['dist', 'workspaces/*/dist']),
  ),
  'clear-nm': each(
    'Deletes node_modules/ in every project (the lock files stay)',
    'npx',
    ...remove(['node_modules', 'workspaces/*/node_modules']),
  ),
  publish: {
    description:
      'Publishes every changed project and every project that uses one, in dependency order; --dry-run only lists them [--registry k] [--dry-run] [<project> ...]',
    flags: ['dry-run'],
    run: async (ctx, parsed) => {
      report(
        await ctx.cluster.publish({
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

  help(kind: 'one' | 'all'): Readonly<Record<string, string>> {
    const commands = kind === 'one' ? ONE : ALL;
    return Object.fromEntries(Object.entries(commands).map(([k, c]) => [k, c.description]));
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
    const parsed = this._parse(args, fallback);
    // One broken file of an installed package never ends a command (common-2069).
    const unreadable = dependencyFile.collect();
    try {
      await this._runParsed(commands, args, parsed, pwd, shell);
    } catch (e) {
      if (e instanceof SyntaxError) {
        // Said with its file and line when it is a package.json of the project.
        ownPackage.check(this._rootOf(new Context(pwd, shell)));
      }
      throw e;
    } finally {
      this._warnUnreadable(ALIASES[parsed.command] ?? parsed.command, unreadable.close());
    }
  }

  private async _runParsed(
    commands: Readonly<Record<string, Command>>,
    args: readonly string[],
    parsed: Parsed,
    pwd: string,
    shell: Shell,
  ): Promise<void> {
    const command = commands[ALIASES[parsed.command] ?? parsed.command];
    const ctx = new Context(pwd, shell);
    // The commands the packages of the project bring (prd.4.2); only for one project.
    const contributions = commands === ONE ? this._contributions(ctx, parsed) : [];
    const contributed =
      command === undefined ? contributions.find((c) => c.command === parsed.command) : undefined;
    // `--help` and `-h` only print; they never run the command (a publish once ran on `--help`).
    // After the task of `leyyo run` they belong to the task.
    const own = command === ONE['run'] ? cliPartOf(args, parsed.command, parsed.words[0]) : args;
    if (own.includes('--help') || own.includes('-h')) {
      const shown =
        command !== undefined
          ? [`${parsed.command}  ${command.description}`]
          : contributed !== undefined
            ? [`${parsed.command}  ${contributed.description} (${contributed.pkg})`]
            : [
                ...Object.entries(commands).map(([k, c]) => `${k}  ${c.description}`),
                ...contributions.map((c) => `${c.command}  ${c.description} (${c.pkg})`),
              ];
      process.stdout.write(`${shown.join('\n')}\n`);
      return;
    }
    if (contributed !== undefined) {
      const dirs = packageDirsOf(ctx, parsed);
      runContribution(shell, contributed, {
        args: this._rest(args, parsed.command),
        dirs,
        root: this._rootOf(ctx),
        isBuild: parsed.flags['build'] === 'true',
      });
      return;
    }
    const missing = command === undefined ? missingContribution(parsed.command) : undefined;
    if (missing !== undefined) {
      throw missing;
    }
    if (command === undefined) {
      throw new DeveloperError(
        'leyyo.cli.unknown-command',
        `Unknown command ${parsed.command}; one of: ${Object.keys(commands).join(', ')}`,
        {
          command: parsed.command,
          commands: Object.keys(commands),
          hint: 'Only the commands listed in the message exist; a mistyped one is never guessed.',
          fix: `Use one of the listed commands; leyyo --help (or leyyo-all --help) shows each with its description.`,
        },
      );
    }
    this._refuseUnknownFlags(command, parsed);
    // Before it commits, writes or starts anything.
    if (parsed.command === 'dev' || parsed.command === 'publish') {
      checkPlatform(`leyyo ${parsed.command}`);
    }
    await command.run(new Context(pwd, shell), parsed);
  }

  /**
   * Refuses a flag the command does not take, before it does anything: `publish --dryrun` and
   * `publish -dry-run` would publish, and `commit --dry-run` would commit.
   * @throws {DeveloperError} `leyyo.cli.unknown-flag`.
   */
  private _refuseUnknownFlags(command: Command, parsed: Parsed): void {
    const known = command.flags;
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
      return contributionsOf(packageDirsOf(ctx, parsed), this._rootOf(ctx));
    } catch {
      // Outside a project there is nothing that brings a command.
      return [];
    }
  }

  /** The root of the project of `pwd`: the monorepo's, else the package's own folder. */
  private _rootOf(ctx: Context): string {
    try {
      return Workspace.root(ctx.pwd).dir;
    } catch {
      return ctx.pwd;
    }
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

  private _parse(args: readonly string[], fallback: string): Parsed {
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
      if (VALUE_FLAGS.has(flag)) {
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
    const [command = fallback, ...rest] = words;
    return {
      command,
      args,
      words: rest,
      dashed,
      registry,
      message,
      // `--dry-run=true` is a dry run too, never a real publish (03b-01); only `=false` is not.
      isDryRun: [...flags].some(
        (f) => f === '--dry-run' || (f.startsWith('--dry-run=') && f !== '--dry-run=false'),
      ),
      isMinified: flags.has('--minify'),
      flags: values,
    };
  }
}

/**
 * The package folders of `pwd`: the one it is in, `-w`, or every workspace with sources at the
 * root of a monorepo.
 */
function packageDirsOf(ctx: Context, parsed: Parsed): string[] {
  const workspace = parsed.flags['workspace'];
  let dirs: string[];
  try {
    dirs = [Workspace.find(ctx.pwd, workspace).dir];
  } catch (e) {
    if (workspace !== undefined) {
      throw e;
    }
    const root = Workspace.root(ctx.pwd);
    dirs = root.workspaces.map((w) => path.join(root.dir, w));
  }
  return dirs.filter((d) => fs.existsSync(path.join(d, 'src')));
}

/** The manifests of package folders, one per package, with their dependencies' when asked. */
function manifestsOf(dirs: readonly string[], shouldIncludeDeps: boolean): Manifest[] {
  const byName = new Map<string, Manifest>();
  for (const manifest of dirs.map((d) => readManifest(d))) {
    byName.set(manifest.package.name, manifest);
  }
  if (shouldIncludeDeps) {
    for (const dep of dirs.flatMap((d) => dependencyManifests(d))) {
      if (!byName.has(dep.package.name)) {
        byName.set(dep.package.name, dep);
      }
    }
  }
  return [...byName.values()];
}

/**
 * Prints a listing of the packages of `pwd`: the one it is in, `-w`, or every workspace at the
 * root of a monorepo.
 */
function printListing(ctx: Context, parsed: Parsed, word: string | undefined): void {
  const { flags } = parsed;
  const format: ListingFormat =
    flags['json'] === 'true' ? 'json' : flags['md'] === 'true' ? 'md' : 'table';
  const dirs = packageDirsOf(ctx, parsed);
  const manifests = manifestsOf(dirs, flags['deps'] === 'true');
  const isExpanded = flags['expand'] === 'true';
  // `--expand` opens the types of the dependencies too, without listing what they define.
  const lookup = isExpanded ? dirs.flatMap((d) => dependencyManifests(d)) : [];
  const listing =
    word === undefined
      ? undefined
      : listOf(word, manifests, {
          isExpanded,
          isPropagatedOnly: flags['propagated'] === 'true',
          lookup,
        });
  if (listing === undefined) {
    throw new DeveloperError('leyyo.cli.list.unknown', `List one of: ${LIST_WORDS.join(', ')}`, {
      word,
      hint: 'leyyo list reads one kind of definition from the sources; the word names that kind.',
      fix: `Name one of them: leyyo list <${LIST_WORDS.join('|')}> [--deps] [--json|--md] [-w <workspace>].`,
    });
  }
  process.stdout.write(renderListing(listing, format));
  // Why it is empty goes to stderr, so the JSON of --json stays clean; it is no failure.
  const note =
    word === undefined
      ? undefined
      : emptyNoteOf(word, listing, installedOf(packageDirsOf(ctx, parsed)));
  if (note !== undefined) {
    process.stderr.write(`${note}\n`);
  }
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
 * converts when no folder is named.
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
          fix: 'Run it in the folder of the NestJS project, or name it: leyyo convert nest <dir>.',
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
    try {
      roots.add(Workspace.root(dir).dir);
    } catch {
      // A folder outside a monorepo has no root above it.
    }
  }
  for (const dir of roots) {
    const file = path.join(dir, 'package.json');
    if (!fs.existsSync(file)) {
      continue;
    }
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (typeof json['name'] === 'string') {
      installed.add(json['name']);
    }
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const deps = json[key];
      if (typeof deps === 'object' && deps !== null) {
        Object.keys(deps).forEach((name) => installed.add(name));
      }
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

/** Runs a codemod over package folders and logs each change, with its folder relative to `base`. */
function runCodemod(
  codemod: Codemod,
  dirs: readonly string[],
  base: string,
  isWrite: boolean,
): void {
  for (const dir of dirs) {
    const workspace = path.relative(base, dir) || '.';
    for (const c of codemod.run(dir, { isWrite }).changes) {
      log.info(isWrite ? 'rewritten' : 'would rewrite', {
        codemod: codemod.name,
        workspace,
        file: `${c.file}:${String(c.line)}`,
        before: c.before,
        after: c.after,
      });
    }
  }
}

/** Every package folder of the project with sources: the root and its workspaces. */
function allPackageDirs(root: string): string[] {
  return [...new Set([root, ...packageDirs(root)])].filter((d) =>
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
  return versionFiles(root).filter((file) => {
    const dir = path.posix.dirname(file);
    return (
      dir === `workspaces/${workspace}` ||
      dir === workspace ||
      dir.startsWith(`workspaces/${workspace}/projects/`) ||
      readPackage(path.join(root, file))?.name === workspace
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
function areaTask(kind: 'migrate' | 'seed', description: string): Command {
  return {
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

/**
 * `leyyo gen --watch`: writes `types.json` of each package now and again after every change of its
 * `src` (the asset folder excluded), a quarter of a second after the last change; until stopped.
 * With `run` (`--run "node --import tsx src/main.ts"`, the `dev` script of `leyyo new`) the watch
 * also runs the command, in the shell and with the terminal: it starts once the files are
 * written and starts again after every change, only after `types.json` was written, so a handler
 * added while the server runs is typed before the server sees it (a watcher of its own, such as
 * `tsx watch`, would restart first). A command that fails waits for the next change; one that
 * ends with 0 ends the watch.
 *
 * With `run`, a change that leaves a syntax error in a saved file restarts nothing: the error is
 * logged and the command of before keeps answering, so the port is never left empty. And the
 * package is type-checked after the command starts and after every restart (an incremental
 * TypeScript program, nothing emitted; the loop says when, so no second watcher of its own lags
 * behind on a busy machine): its type errors are logged as warnings while the code is served;
 * `--no-type-check` turns it off (nvl-1057).
 */
function watchTypes(
  dirs: readonly string[],
  pwd: string,
  run?: string,
  options: { readonly isTypeCheck?: boolean } = {},
): Promise<void> {
  const command = run === undefined || run.trim() === '' ? undefined : new WatchedCommand(run, pwd);
  const watchers: fs.FSWatcher[] = [];
  const timers: ReturnType<typeof setTimeout>[] = [];
  for (const dir of dirs) {
    const workspace = path.relative(pwd, dir) || '.';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = new Set<string>();
    const checker =
      command !== undefined && options.isTypeCheck !== false
        ? devCheck.typeChecker(dir)
        : undefined;
    let hadErrors = false;
    // After the command started, so its start never waits for the check.
    const typeCheck = (): void => {
      if (checker === undefined) {
        return;
      }
      let problems;
      try {
        problems = checker.check();
      } catch (e) {
        genLog.error('the type check failed', e, { workspace });
        return;
      }
      for (const p of problems) {
        genLog.warn('type error, served as it is', {
          workspace,
          file: p.file,
          ts: p.ts,
          message: p.message,
        });
      }
      if (problems.length === 0 && hadErrors) {
        genLog.info('no type errors', { workspace });
      }
      hadErrors = problems.length > 0;
    };
    timers.push(setTimeout(typeCheck, 0));
    // The parsed files stay from one save to the next; only what changed is parsed again.
    const reading = packageReading.lasting(dir);
    const write = (): void => {
      const result = reading.run(() =>
        generateTypes(dir, dependencyManifests(dir), { isWrite: true }),
      );
      for (const p of result.problems) {
        genLog.warn(p.message, {
          workspace,
          file: `${p.file}:${String(p.line)}`,
          member: p.member === undefined ? p.class : `${p.class}.${p.member}`,
        });
      }
      genLog.info(
        result.isWritten || result.lazy.isWritten || result.models.isWritten
          ? 'written'
          : 'up to date',
        {
          workspace,
          problems: result.problems.length,
        },
      );
    };
    write();
    // Later writes run in a timer: a file saved half-way (a package.json, a source being edited)
    // fails that write only; the next change tries again.
    const rewrite = (): void => {
      try {
        write();
      } catch (e) {
        genLog.error('types could not be written', e, { workspace });
      }
      const files = [...changed];
      changed.clear();
      if (command === undefined) {
        return;
      }
      const syntax = devCheck.syntaxErrors(dir, files);
      if (syntax.length > 0) {
        for (const p of syntax) {
          genLog.error('syntax error, the running command is kept', undefined, {
            workspace,
            file: p.file,
            ts: p.ts,
            message: p.message,
          });
        }
        return;
      }
      command.restart();
      setTimeout(typeCheck, 0);
    };
    const watcher = fs.watch(path.join(dir, 'src'), { recursive: true }, (_event, file) => {
      // The files it writes itself never start it again.
      if (
        file === null ||
        file.startsWith('assets') ||
        projectLayout.isGenerated(`src/${file.split(path.sep).join('/')}`)
      ) {
        return;
      }
      changed.add(path.join(dir, 'src', file));
      clearTimeout(timer);
      timer = setTimeout(rewrite, 250);
    });
    watcher.on('error', (e) => {
      // `src` removed or renamed, too many open files: the watch of this package ends.
      genLog.error('the watch failed', e, { workspace });
    });
    watchers.push(watcher);
  }
  if (command === undefined) {
    return new Promise<void>(() => undefined);
  }
  return command.start().then(() => {
    for (const watcher of watchers) {
      watcher.close();
    }
    for (const t of timers) {
      clearTimeout(t);
    }
  });
}
