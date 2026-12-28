import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeveloperError } from '@leyyo/core';
import { CliCommandError } from '../cli-command.error.ts';
import type { Shell } from '../shell.ts';
import { pickApp, type App } from './start.ts';

/** How long the application may take to start and answer: 5 minutes. */
const TASK_TIMEOUT_MS = 300_000;
/** The lines of the application's output a failed run shows. */
const OUTPUT_LINES = 30;

/** Which application a task of the CLI runs in. */
export interface AppTaskOptions {
  /** The application when the project has several (a folder or package name). */
  readonly workspace?: string;
  /** Builds the application first (its `build` script). */
  readonly isBuild?: boolean;
}

/** A task the CLI puts into the application (`explain-hook.ts`) and reads the answer of. */
export interface AppTaskSpec {
  /** The command the errors are named after: `leyyo.cli.<command>.no-script`, ... */
  readonly command: 'explain' | 'catalog';
  /** How the developer asked, after `leyyo `, for the fixes: `explain OrderService`. */
  readonly usage: string;
  /** The task of the application: `cli.explain`. */
  readonly task: string;
  /** The variable that names the file the task writes its answer to. */
  readonly outVar: string;
  /** The arguments of the task. */
  readonly args: readonly string[];
  /** What the command does with the built application, for the hint of a missing build. */
  readonly reads: string;
}

/**
 * Runs a task of the CLI inside the built application: its start script with `LEYYO_TASK` and
 * the hook that defines the task before the entry (`node --import`), so the application runs
 * its bootstrap stage and the lock, the task writes its answer as JSON, and nothing serves.
 */
export interface AppTask {
  /**
   * The application and the answer of the task.
   * @throws {DeveloperError} `leyyo.cli.<command>.no-script`, `leyyo.cli.<command>.not-built`,
   * `leyyo.cli.<command>.no-answer`, and those of `pickApp`.
   * @throws {CliCommandError} when the application fails to start, with the end of its output.
   */
  run(
    shell: Shell,
    root: string,
    options: AppTaskOptions,
    spec: AppTaskSpec,
  ): { readonly app: App; readonly answer: unknown };
}

class AppTaskImpl implements AppTask {
  run(
    shell: Shell,
    root: string,
    options: AppTaskOptions,
    spec: AppTaskSpec,
  ): { readonly app: App; readonly answer: unknown } {
    const { command } = spec;
    const app = pickApp(root, options.workspace, command);
    const name = app.json.name ?? app.dir;
    const scripts = options.isBuild === true ? ['build', 'start'] : ['start'];
    const missing = scripts.filter((s) => app.json.scripts?.[s] === undefined);
    if (missing.length > 0) {
      throw new DeveloperError(
        // eslint-disable-next-line leyyo/developer-error-key -- the key names the command that ran (start, run, explain, catalog)
        `leyyo.cli.${command}.no-script`,
        `${name} has no ${missing.join(', ')} script`,
        {
          app: app.json.name,
          scripts: missing,
          hint: `leyyo ${command} starts the built application with its start script (and builds it first with --build), as leyyo run does.`,
          fix: `Add the missing scripts to the package.json of ${name}: start runs the built entry (node dist/main.js), build builds it.`,
        },
      );
    }
    if (options.isBuild !== true && !fs.existsSync(path.join(app.dir, 'dist'))) {
      // eslint-disable-next-line leyyo/developer-error-key -- the key names the command that ran (start, run, explain, catalog)
      throw new DeveloperError(`leyyo.cli.${command}.not-built`, `${name} is not built`, {
        app: app.json.name,
        hint: `leyyo ${command} ${spec.reads}, so its dist folder must exist.`,
        fix: `Build it first: leyyo ${spec.usage} --build (or npm run build in ${path.relative(root, app.dir) || '.'}).`,
      });
    }
    if (options.isBuild === true) {
      shell.run('npm', ['run', 'build'], app.dir);
    }
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), `leyyo-${command}-`));
    const out = path.join(folder, `${command}.json`);
    try {
      try {
        // Captured: the log of the start stays out of the answer (and out of the JSON of --json).
        shell.capture('npm', ['run', 'start'], app.dir, TASK_TIMEOUT_MS, {
          ...process.env,
          LEYYO_TASK: spec.task,
          LEYYO_TASK_ARGS: JSON.stringify(spec.args),
          [spec.outVar]: out,
          NODE_OPTIONS: [process.env['NODE_OPTIONS'], `--import=${this._hookUrl()}`]
            .filter((o) => o !== undefined && o !== '')
            .join(' '),
        });
      } catch (e) {
        // A start that fails (a missing config key, a server that is down) gives no answer; its
        // output goes with the error, since the run was captured.
        // `from` would answer the shell's error as it is; this one names the task and its output.
        throw new CliCommandError({
          command: `npm run start (task ${[spec.task, ...spec.args].join(' ')})`,
          project: app.dir,
          output: this._outputOf(e),
        });
      }
      if (!fs.existsSync(out)) {
        throw new DeveloperError(
          // eslint-disable-next-line leyyo/developer-error-key -- the key names the command that ran (start, run, explain, catalog)
          `leyyo.cli.${command}.no-answer`,
          `${name} ran but wrote no ${command === 'explain' ? 'explanation' : 'answer'}`,
          {
            app: app.json.name,
            hint: `The task ${spec.task} runs once the lifecycle of the application starts (lifecycle.start() of @leyyo/core) after the lock; an entry that never starts it, or a core without tasks, runs no task.`,
            fix: 'Start the lifecycle in the entry of the application, update @leyyo/core, and check that the start script runs the entry with node (NODE_OPTIONS reaches it).',
          },
        );
      }
      return { app, answer: JSON.parse(fs.readFileSync(out, 'utf8')) as unknown };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  /** The module `node --import` loads before the entry: the built one beside this file. */
  private _hookUrl(): string {
    const ext = path.extname(fileURLToPath(import.meta.url));
    return new URL(`./explain-hook${ext}`, import.meta.url).href;
  }

  /**
   * The last lines the failed run wrote: the `stdout` and `stderr` of the error of the shell, read
   * also where a wrapping error keeps them (its `sensitive` fields, its causes).
   */
  private _outputOf(e: unknown, depth = 0): string | undefined {
    if (e === null || typeof e !== 'object' || depth > 4) {
      return undefined;
    }
    const record = e as {
      stdout?: unknown;
      stderr?: unknown;
      sensitive?: unknown;
      $causes?: unknown;
      cause?: unknown;
    };
    const text = [record.stdout, record.stderr]
      .map((v) => (typeof v === 'string' ? v : Buffer.isBuffer(v) ? v.toString('utf8') : ''))
      .join('\n')
      .trim();
    if (text !== '') {
      return text.split('\n').slice(-OUTPUT_LINES).join('\n');
    }
    const nested = [
      record.sensitive,
      ...(Array.isArray(record.$causes) ? (record.$causes as unknown[]) : []),
      record.cause,
    ];
    for (const next of nested) {
      const found = this._outputOf(next, depth + 1);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }
}

/** Runs a task of the CLI inside the built application. */
export const appTask: AppTask = new AppTaskImpl();
