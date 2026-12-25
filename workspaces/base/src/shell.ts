import { execFileSync } from 'node:child_process';
import { CliCommandError } from './cli-command.error.ts';
import { cacheTool } from './local/cache.ts';
import { checkPlatform } from './local/platform-check.ts';

/** How long a captured command (`git status`, `npm view`) may take: 2 minutes. */
const CAPTURE_TIMEOUT_MS = 120_000;
/** How long a shown command (`npm install`, `npm run check`) may take by default: 30 minutes. */
const RUN_TIMEOUT_MS = 1_800_000;
/**
 * How much output a captured command may give: 64 MiB. The default of Node.js (1 MiB) is too
 * small for `buf build -o -#format=json` or `git ls-files` of a big repository.
 */
export const CAPTURE_MAX_BYTES = 64 * 1024 * 1024;
/** The timeout of `run` for commands that run as long as the developer wants (`leyyo start`). */
export const NO_TIMEOUT = 0;

/**
 * Runs the commands of the CLI (`git`, `npm`); tests give a fake one. Every command gets
 * `NODE_COMPILE_CACHE` (`cacheTool.envOf`), unless the developer set it: tsc, ESLint and Prettier
 * turn on Node's compile cache, which never removes anything; one folder for all the projects
 * keeps it in one place that `leyyo caches` shows and trims.
 */
export interface Shell {
  /**
   * Runs a command and answers its output, trimmed; nothing is shown. It is killed after
   * `timeoutMs` (`CAPTURE_TIMEOUT_MS` by default); an output above `CAPTURE_MAX_BYTES` fails.
   * `env` replaces the environment of the process when given, as in `run`.
   */
  capture(
    command: string,
    args: readonly string[],
    cwd: string,
    timeoutMs?: number,
    env?: NodeJS.ProcessEnv,
  ): string;
  /**
   * Runs a command with its output shown to the developer; `env` replaces the environment of the
   * process when given (`NODE_COMPILE_CACHE` is added to it as above). It is killed after `timeoutMs` (`RUN_TIMEOUT_MS` by default); with
   * `NO_TIMEOUT` it runs until it ends (an application, a task, a watcher).
   */
  run(
    command: string,
    args: readonly string[],
    cwd: string,
    env?: NodeJS.ProcessEnv,
    timeoutMs?: number,
  ): void;
}

/** Whether a failure of `execFileSync` is an output above its `maxBuffer`. */
function isOverflow(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'ENOBUFS';
}

/** The commands that are scripts (`npm.cmd`) on Windows, which cannot be started as programs. */
const SCRIPTS = new Set(['npm', 'npx', 'leyyo']);

/**
 * The shell of the process: `execFileSync` with a timeout, so a command that hangs (a prompt for
 * a password, a registry that does not answer) never holds the CLI forever; failures and
 * timeouts as `CliCommandError`.
 */
class NodeShell implements Shell {
  capture(
    command: string,
    args: readonly string[],
    cwd: string,
    timeoutMs: number = CAPTURE_TIMEOUT_MS,
    env?: NodeJS.ProcessEnv,
  ): string {
    const line = [command, ...args].join(' ');
    if (SCRIPTS.has(command)) {
      checkPlatform(line);
    }
    try {
      return execFileSync(command, args, {
        cwd,
        stdio: 'pipe',
        timeout: timeoutMs,
        maxBuffer: CAPTURE_MAX_BYTES,
        env: cacheTool.envOf(env ?? process.env),
      })
        .toString()
        .trim();
    } catch (e) {
      if (isOverflow(e)) {
        throw CliCommandError.from(
          e,
          `${line} gave more than ${String(CAPTURE_MAX_BYTES / 1024 / 1024)} MiB of output in ${cwd}`,
          { command: line, project: cwd, maxBytes: CAPTURE_MAX_BYTES },
        );
      }
      throw CliCommandError.from(e, { command: line, project: cwd });
    }
  }

  run(
    command: string,
    args: readonly string[],
    cwd: string,
    env?: NodeJS.ProcessEnv,
    timeoutMs: number = RUN_TIMEOUT_MS,
  ): void {
    if (SCRIPTS.has(command)) {
      checkPlatform([command, ...args].join(' '));
    }
    try {
      execFileSync(command, args, {
        cwd,
        stdio: 'inherit',
        ...(timeoutMs > 0 ? { timeout: timeoutMs } : {}),
        env: cacheTool.envOf(env ?? process.env),
      });
    } catch (e) {
      throw CliCommandError.from(e, { command: [command, ...args].join(' '), project: cwd });
    }
  }
}

/** The default shell. */
export const nodeShell: Shell = new NodeShell();
