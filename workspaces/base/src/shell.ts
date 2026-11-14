import { execFileSync } from 'node:child_process';
import { CliCommandError } from './cli-command.error.ts';

/** How long a captured command (`git status`, `npm view`) may take: 2 minutes. */
const CAPTURE_TIMEOUT_MS = 120_000;
/** How long a shown command (`npm install`, `npm run check`) may take: 30 minutes. */
const RUN_TIMEOUT_MS = 1_800_000;

/** Runs the commands of the CLI (`git`, `npm`); tests give a fake one. */
export interface Shell {
  /**
   * Runs a command and answers its output, trimmed; nothing is shown. It is killed after
   * `timeoutMs` (`CAPTURE_TIMEOUT_MS` by default).
   */
  capture(command: string, args: readonly string[], cwd: string, timeoutMs?: number): string;
  /**
   * Runs a command with its output shown to the developer; `env` replaces the environment of the
   * process when given. It is killed after `RUN_TIMEOUT_MS`.
   */
  run(command: string, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): void;
}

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
  ): string {
    try {
      return execFileSync(command, args, { cwd, stdio: 'pipe', timeout: timeoutMs })
        .toString()
        .trim();
    } catch (e) {
      throw CliCommandError.from(e, { command: [command, ...args].join(' '), project: cwd });
    }
  }

  run(command: string, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): void {
    try {
      execFileSync(command, args, {
        cwd,
        stdio: 'inherit',
        timeout: RUN_TIMEOUT_MS,
        ...(env === undefined ? {} : { env }),
      });
    } catch (e) {
      throw CliCommandError.from(e, { command: [command, ...args].join(' '), project: cwd });
    }
  }
}

/** The default shell. */
export const nodeShell: Shell = new NodeShell();
