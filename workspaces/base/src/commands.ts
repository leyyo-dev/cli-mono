import { DeveloperError, logger } from '@leyyo/core';
import { Cluster } from './cluster.ts';
import type { Project } from './project.ts';
import { nodeShell, type Shell } from './shell.ts';

const log = logger.named('leyyo.cli');

/** The parts of a command line: the command, its words and its flags. */
interface Parsed {
  readonly command: string;
  readonly words: readonly string[];
  readonly registry: string | undefined;
  readonly force: boolean;
}

/** One command: what it does and how it runs. */
interface Command {
  readonly description: string;
  run(cluster: Cluster, parsed: Parsed, pwd: string): void;
}

/** The leyyo command line: `leyyo <command>` in a project, `leyyo-all <command>` for all. */
export interface Cli {
  /**
   * Runs a command of one project, the one `pwd` is in: `status` (default), `stage <message>`,
   * `unstage`, `version`, `publish`, `clear-dist`, `clear-nm`.
   * @throws {DeveloperError} `leyyo.cli.unknown-command`.
   */
  one(args: readonly string[], pwd: string, shell?: Shell): void;
  /**
   * Runs a command of every project of the cluster: `show` (default), `graph`, `pull`,
   * `install`, `check`, `lint`, `format`, `test`, `clear-dist`, `clear-nm`, `publish`.
   * @throws {DeveloperError} `leyyo.cli.unknown-command`.
   */
  all(args: readonly string[], pwd: string, shell?: Shell): void;
  /** The commands of `one` or `all` with their descriptions. */
  help(kind: 'one' | 'all'): Readonly<Record<string, string>>;
}

const each = (description: string, command: string, ...args: string[]): Command => ({
  description,
  run: (cluster) => {
    const failed = cluster.runEach(command, args);
    if (failed.length > 0) {
      log.error('failed in some projects', undefined, { projects: failed });
    }
  },
});

const remove = (paths: readonly string[]): readonly string[] => ['rimraf', '--glob', ...paths];

const ONE: Readonly<Record<string, Command>> = {
  status: {
    description: 'Shows the version, git state, staged message and graph of this project',
    run: (cluster, _parsed, pwd) => {
      cluster.readState();
      const project = cluster.projectOf(pwd);
      log.info('status', rowOf(project, true));
    },
  },
  stage: {
    description: 'Stages the commit message of this project: leyyo stage "<message>"',
    run: (cluster, parsed, pwd) => {
      const message = parsed.words.join(' ').trim();
      if (message === '') {
        throw new DeveloperError('leyyo.cli.stage.no-message', 'leyyo stage needs a message');
      }
      const project = cluster.projectOf(pwd);
      project.stage(message);
      log.info('staged', { project: project.name, message });
    },
  },
  unstage: {
    description: 'Drops the staged commit message of this project',
    run: (cluster, _parsed, pwd) => {
      const project = cluster.projectOf(pwd);
      project.stage(undefined);
      log.info('unstaged', { project: project.name });
    },
  },
  version: {
    description: 'Shows the local version of each package and the one in the registry',
    run: (cluster, parsed, pwd) => {
      const project = cluster.projectOf(pwd);
      const url = cluster.registryUrl(parsed.registry);
      for (const pkg of project.packages) {
        let published: string | undefined;
        try {
          published = cluster.shell.capture(
            'npm',
            ['view', pkg.name, 'version', `--registry=${url}`],
            project.pwd,
          );
        } catch {
          published = undefined;
        }
        log.info('version', { package: pkg.name, local: pkg.version, published });
      }
    },
  },
  publish: {
    description: 'Publishes this project and every project that uses it (see leyyo-all publish)',
    run: (cluster, parsed, pwd) => {
      report(
        cluster.publish({
          only: [cluster.projectOf(pwd).name],
          force: parsed.force,
          ...(parsed.registry === undefined ? {} : { registry: parsed.registry }),
        }),
      );
    },
  },
  'clear-dist': {
    description: 'Deletes dist/ of this project',
    run: (cluster, _parsed, pwd) => {
      cluster.shell.run('npx', remove(['dist', 'workspaces/*/dist']), cluster.projectOf(pwd).pwd);
    },
  },
  'clear-nm': {
    description: 'Deletes node_modules/ of this project (the lock file stays)',
    run: (cluster, _parsed, pwd) => {
      cluster.shell.run(
        'npx',
        remove(['node_modules', 'workspaces/*/node_modules']),
        cluster.projectOf(pwd).pwd,
      );
    },
  },
};

const ALL: Readonly<Record<string, Command>> = {
  show: {
    description: 'Shows the version, git state and staged message of every project',
    run: (cluster) => {
      cluster.readState();
      for (const project of cluster.projects) {
        log.info('project', rowOf(project, false));
      }
    },
  },
  graph: {
    description: 'Shows which projects every project uses, in publish order',
    run: (cluster) => {
      for (const project of cluster.projects) {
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
      'Publishes every changed project and every project that uses one, in dependency order',
    run: (cluster, parsed) => {
      report(
        cluster.publish({
          force: parsed.force,
          ...(parsed.registry === undefined ? {} : { registry: parsed.registry }),
          ...(parsed.words.length === 0 ? {} : { only: parsed.words }),
        }),
      );
    },
  },
};

class CliImpl implements Cli {
  one(args: readonly string[], pwd: string, shell: Shell = nodeShell): void {
    this._run(ONE, 'status', args, pwd, shell);
  }

  all(args: readonly string[], pwd: string, shell: Shell = nodeShell): void {
    this._run(ALL, 'show', args, pwd, shell);
  }

  help(kind: 'one' | 'all'): Readonly<Record<string, string>> {
    const commands = kind === 'one' ? ONE : ALL;
    return Object.fromEntries(Object.entries(commands).map(([k, c]) => [k, c.description]));
  }

  private _run(
    commands: Readonly<Record<string, Command>>,
    fallback: string,
    args: readonly string[],
    pwd: string,
    shell: Shell,
  ): void {
    const parsed = this._parse(args, fallback);
    const command = commands[parsed.command];
    if (command === undefined) {
      throw new DeveloperError(
        'leyyo.cli.unknown-command',
        `Unknown command ${parsed.command}; one of: ${Object.keys(commands).join(', ')}`,
        { command: parsed.command, commands: Object.keys(commands) },
      );
    }
    command.run(Cluster.find(pwd, shell), parsed, pwd);
  }

  private _parse(args: readonly string[], fallback: string): Parsed {
    const words: string[] = [];
    let registry: string | undefined;
    let force = false;
    for (let index = 0; index < args.length; index++) {
      const arg = args[index] ?? '';
      if (arg === '--force') {
        force = true;
      } else if (arg === '--registry') {
        registry = args[++index];
      } else if (arg.startsWith('--registry=')) {
        registry = arg.slice('--registry='.length);
      } else {
        words.push(arg);
      }
    }
    const [command = fallback, ...rest] = words;
    return { command, words: rest, registry, force };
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

function report(summary: ReturnType<Cluster['publish']>): void {
  log.info('publish done', {
    published: summary.published.map((p) => `${p.project}@${p.version}`),
    failed: summary.failed.map((f) => f.project),
    skipped: summary.skipped,
  });
}

/** The leyyo command line. */
export const cli: Cli = new CliImpl();
