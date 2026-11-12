import { execFileSync } from 'node:child_process';
import { CliCommandError } from './cli-command.error.ts';

/** Runs the commands of the CLI (`git`, `npm`); tests give a fake one. */
export interface Shell {
  /** Runs a command and answers its output, trimmed; nothing is shown. */
  capture(command: string, args: readonly string[], cwd: string): string;
  /**
   * Runs a command with its output shown to the developer; `env` replaces the environment of the
   * process when given.
   */
  run(command: string, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): void;
}

/** The shell of the process: `execFileSync`, failures as `CliCommandError`. */
class NodeShell implements Shell {
  capture(command: string, args: readonly string[], cwd: string): string {
    try {
      return execFileSync(command, args, { cwd, stdio: 'pipe' }).toString().trim();
    } catch (e) {
      throw CliCommandError.from(e, { command: [command, ...args].join(' '), project: cwd });
    }
  }

  run(command: string, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): void {
    try {
      execFileSync(command, args, { cwd, stdio: 'inherit', ...(env === undefined ? {} : { env }) });
    } catch (e) {
      throw CliCommandError.from(e, { command: [command, ...args].join(' '), project: cwd });
    }
  }
}

/** The default shell. */
export const nodeShell: Shell = new NodeShell();
