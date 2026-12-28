import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

const genLog = logger.named(FQN.of('Gen'));

/** The signals that stop `leyyo extract --watch --run`: Ctrl-C, a stop, a closed terminal. */
const STOP_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/** How long a stop waits for the command to end before it kills it. */
const STOP_WAIT_MS = 5000;

/** How often the watch looks whether its parent (`npm run dev`) is still there. */
const PARENT_POLL_MS = 1000;

/**
 * The guard that leads the process group of the command (`node -e`, CommonJS): it runs the command
 * in a shell of its own group and ends with it, with its exit code. The signals of a stop reach
 * the whole group, so the guard ignores them and waits for the command. When the watch is gone
 * without a stop (killed with `SIGKILL`, which no handler sees), its end of the pipe on fd 3
 * closes and the guard kills the group, so the server never outlives the watch (cli-460).
 */
const GUARD = `'use strict';
const { spawn } = require('node:child_process');
const net = require('node:net');
const command = spawn(process.argv[1], { shell: true, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => undefined);
command.on('error', () => process.exit(127));
command.on('exit', (code) => process.exit(code ?? 1));
const watch = new net.Socket({ fd: 3, readable: true, writable: false });
watch.on('error', () => undefined);
watch.on('close', () => {
  try {
    process.kill(-process.pid, 'SIGKILL');
  } catch {
    process.exit(1);
  }
});
watch.resume();
`;

/**
 * Starts `run` in a shell under the guard (`GUARD`), in a process group of its own led by the
 * guard; closing the returned process's fd 3 (`stdio[3]`) kills the group.
 */
export function spawnGuarded(run: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, ['-e', GUARD, run], {
    cwd,
    stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
    detached: true,
    env,
  });
}

/**
 * The command of `leyyo extract --watch --run`: started in a process group of its own, so a restart
 * stops the whole command (a shell and the server it started); Ctrl-C, a stop of the watch and a
 * closed terminal stop it too. A stop sends `SIGTERM` to the group, waits for it to end (a server
 * drains), and sends `SIGKILL` after `STOP_WAIT_MS`, so the server never outlives the watch; the
 * group is killed again when the process exits by any other way. A watch killed with `SIGKILL`
 * takes the group with it through the guard of `spawnGuarded`, and a watch whose parent was killed
 * (`npm run dev` killed alone) stops as on a signal. `start` answers once it ended with 0.
 */
export class WatchedCommand {
  private _child: ChildProcess | undefined;
  private _isRestarting = false;
  private _isStopping = false;
  private _done: (() => void) | undefined;
  /** Those that wait for the next start of the command. */
  private _onSpawn: (() => void)[] = [];

  constructor(
    private readonly _run: string,
    private readonly _pwd: string,
  ) {}

  /**
   *
   */
  start(): Promise<void> {
    const stop = (): void => {
      this._stop();
    };
    // The last word: a group still there when the process ends any other way is killed.
    const onExit = (): void => {
      this._kill('SIGKILL');
    };
    for (const signal of STOP_SIGNALS) {
      process.on(signal, stop);
    }
    process.on('exit', onExit);
    // A parent killed with SIGKILL (`npm run dev` stopped by a tool) sends nothing: the watch
    // finds out by its new parent.
    const parent = process.ppid;
    const poll = setInterval(() => {
      if (process.ppid !== parent) {
        this._stop();
      }
    }, PARENT_POLL_MS);
    poll.unref();
    return new Promise<void>((resolve) => {
      this._done = () => {
        for (const signal of STOP_SIGNALS) {
          process.off(signal, stop);
        }
        process.off('exit', onExit);
        clearInterval(poll);
        resolve();
      };
      this._spawn();
    });
  }

  /** Stops the command (`SIGTERM`, then `SIGKILL` after `STOP_WAIT_MS`) and ends the process. */
  private _stop(): void {
    if (this._isStopping) {
      return;
    }
    this._isStopping = true;
    const child = this._child;
    if (child === undefined) {
      process.exit(130);
    }
    const timer = setTimeout(() => {
      this._kill('SIGKILL');
      process.exit(130);
    }, STOP_WAIT_MS);
    child.once('exit', () => {
      clearTimeout(timer);
      // The rest of the group (a server the shell started) goes with it.
      this._kill('SIGKILL');
      process.exit(130);
    });
    this._kill('SIGTERM');
  }

  /** Stops the running command and starts it again; resolves once the new one was started. */
  restart(): Promise<void> {
    if (this._child === undefined) {
      this._spawn();
      return Promise.resolve();
    }
    this._isRestarting = true;
    const started = new Promise<void>((resolve) => {
      this._onSpawn.push(resolve);
    });
    this._kill('SIGTERM');
    return started;
  }

  /**
   * The environment of the dev server: `DEPLOY_ENV=development` when neither the shell nor the
   * project's `.env` states `DEPLOY_ENV` or `NODE_ENV`. An unstated environment is production for
   * the security checks of leyyo/core (`deployment.environment`), which would close the routes
   * without security, the metrics, the API document and GraphQL introspection on the developer's
   * own machine.
   */
  private _env(): NodeJS.ProcessEnv {
    if (process.env['DEPLOY_ENV'] !== undefined || process.env['NODE_ENV'] !== undefined) {
      return process.env;
    }
    const file = path.join(this._pwd, '.env');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    return /^\s*(?:export\s+)?(?:DEPLOY_ENV|NODE_ENV)\s*=/m.test(text)
      ? process.env
      : { ...process.env, DEPLOY_ENV: 'development' };
  }

  private _spawn(): void {
    // The command line of the developer's own script, run as the script runs it.
    const child = spawnGuarded(this._run, this._pwd, this._env());
    this._child = child;
    for (const started of this._onSpawn.splice(0)) {
      started();
    }
    child.on('error', (e) => {
      genLog.error('the command could not start', e, { run: this._run });
    });
    child.on('exit', (code) => {
      if (this._isStopping) {
        return;
      }
      this._child = undefined;
      if (this._isRestarting) {
        this._isRestarting = false;
        this._spawn();
        return;
      }
      if (code === 0) {
        this._done?.();
        return;
      }
      genLog.warn('the command ended; it starts again on the next change', {
        run: this._run,
        code,
      });
    });
  }

  /** Sends the signal to the command's process group; a group that ended already is skipped. */
  private _kill(signal: NodeJS.Signals): void {
    const pid = this._child?.pid;
    if (pid === undefined) {
      return;
    }
    try {
      process.kill(-pid, signal);
    } catch {
      // The group ended already.
    }
  }
}
