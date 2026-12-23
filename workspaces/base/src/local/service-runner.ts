import { spawn } from 'node:child_process';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { logger } from '@leyyo/core';
import { cacheTool } from './cache.ts';

const log = logger.named('leyyo.cli.Dev');

/** The signals that stop the services: Ctrl-C, a stop, a closed terminal (as `leyyo gen --watch --run`). */
const STOP_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * How long a stop waits for the services before it kills them: longer than the 5 s their own dev
 * script (`leyyo gen --watch --run`) gives its server to drain.
 */
const STOP_WAIT_MS = 8000;

/** How long an ended service is given to hand over the last lines it wrote. */
const FLUSH_WAIT_MS = 300;

/** The colours of the service names, in turn (ANSI: cyan, magenta, green, yellow, blue, red). */
const COLORS: readonly number[] = [36, 35, 32, 33, 34, 31];

/** One service to run: its name in the lines, its command and where it runs. */
export interface ServiceSpec {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

/** A running service as the runner sees it; tests give a fake one. */
export interface ServiceChild {
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  /** Sends the signal to the service and everything it started. */
  kill(signal: NodeJS.Signals): void;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  once(event: 'error', listener: (e: Error) => void): this;
}

/** Where the stop signals come from: the process; tests give an emitter. */
export interface ServiceSignals {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  off(signal: NodeJS.Signals, listener: () => void): unknown;
}

/** How the services run; every part has the default of the process. */
export interface ServiceRunnerOptions {
  /** Starts a service; `spawn` in a process group of its own by default. */
  readonly spawn?: (spec: ServiceSpec) => ServiceChild;
  readonly signals?: ServiceSignals;
  /** Writes a line of a service's stdout (with its line break); `process.stdout` by default. */
  readonly out?: (text: string) => void;
  /** Writes a line of a service's stderr; `process.stderr` by default. */
  readonly err?: (text: string) => void;
  /** Colours the service names; by default only on a terminal without `NO_COLOR`. */
  readonly isColor?: boolean;
  /** How long a stop waits before `SIGKILL`; 8 s by default. */
  readonly stopWaitMs?: number;
}

/** How a service ended. */
export interface ServiceExit {
  readonly name: string;
  /** Its exit code; `null` when a signal ended it. */
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** It ended on its own with another code than 0; an end after a stop is never a failure. */
  readonly isFailed: boolean;
}

/** What a run of several services came to. */
export interface ServiceRunResult {
  /** The services in the order they ended. */
  readonly exits: readonly ServiceExit[];
  /** The signal that stopped the run; absent when every service ended on its own. */
  readonly stoppedBy?: NodeJS.Signals;
}

/** A service of the process: `spawn` leading a process group, killed as a group. */
function spawnService(spec: ServiceSpec): ServiceChild {
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: cacheTool.envOf(spec.env),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const kill = (signal: NodeJS.Signals): void => {
    if (child.pid === undefined) {
      return;
    }
    try {
      process.kill(-child.pid, signal);
    } catch {
      // The group ended already.
    }
  };
  // The last word, as the watch of one service has it: a group still there when the process
  // ends any other way is killed.
  const onExit = (): void => {
    kill('SIGKILL');
  };
  process.on('exit', onExit);
  child.once('exit', () => process.off('exit', onExit));
  return {
    stdout: child.stdout,
    stderr: child.stderr,
    kill,
    once(event: 'exit' | 'error', listener: (...args: never[]) => void): ServiceChild {
      child.once(event, listener as (...args: unknown[]) => void);
      return this;
    },
  };
}

/** Runs several services at once in one terminal, their lines merged. */
export interface ServiceRunner {
  /**
   * Starts every service and answers once all of them ended.
   */
  run(specs: readonly ServiceSpec[], options?: ServiceRunnerOptions): Promise<ServiceRunResult>;
}

/**
 * Runs several services at once in one terminal (`leyyo dev` of a monorepo, cli-22): each line a
 * service writes is shown with its name in front (`orders | ...`, the names padded to one
 * width, coloured only on a terminal), stdout to stdout and stderr to stderr. A service that ends
 * is reported with its exit code and the others keep running; the run ends when all ended. A stop
 * signal (Ctrl-C, `SIGTERM`, a closed terminal) sends `SIGTERM` to every service, waits
 * `stopWaitMs` for them to drain and sends `SIGKILL` to those still there; a second signal while
 * stopping kills at once.
 */
class ServiceRunnerImpl implements ServiceRunner {
  run(
    specs: readonly ServiceSpec[],
    options: ServiceRunnerOptions = {},
  ): Promise<ServiceRunResult> {
    const start = options.spawn ?? spawnService;
    const signals = options.signals ?? process;
    const out = options.out ?? ((text: string): void => void process.stdout.write(text));
    const err = options.err ?? ((text: string): void => void process.stderr.write(text));
    const isColor =
      options.isColor ?? (process.stdout.isTTY && process.env['NO_COLOR'] === undefined);
    const width = Math.max(0, ...specs.map((s) => s.name.length));
    const exits: ServiceExit[] = [];
    const live = new Map<string, ServiceChild>();
    let stoppedBy: NodeJS.Signals | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    return new Promise<ServiceRunResult>((resolve) => {
      const listeners = STOP_SIGNALS.map((signal) => {
        const listener = (): void => {
          if (stoppedBy !== undefined) {
            // A second signal: the developer does not want to wait.
            for (const child of live.values()) {
              child.kill('SIGKILL');
            }
            return;
          }
          stoppedBy = signal;
          log.info('stopping', { signal, services: [...live.keys()] });
          for (const child of live.values()) {
            child.kill('SIGTERM');
          }
          killTimer = setTimeout(() => {
            for (const [name, child] of live) {
              log.warn('still running, killed', { service: name });
              child.kill('SIGKILL');
            }
          }, options.stopWaitMs ?? STOP_WAIT_MS);
        };
        signals.on(signal, listener);
        return { signal, listener };
      });
      const finish = (): void => {
        if (live.size > 0) {
          return;
        }
        clearTimeout(killTimer);
        for (const { signal, listener } of listeners) {
          signals.off(signal, listener);
        }
        resolve({ exits, ...(stoppedBy === undefined ? {} : { stoppedBy }) });
      };
      if (specs.length === 0) {
        finish();
        return;
      }
      specs.forEach((spec, index) => {
        const label = `${spec.name.padEnd(width)} | `;
        const prefix = isColor
          ? `\u001b[${String(COLORS[index % COLORS.length] ?? 36)}m${label}\u001b[0m`
          : label;
        const child = start(spec);
        live.set(spec.name, child);
        const ends: Promise<void>[] = [];
        for (const [stream, write] of [
          [child.stdout, out],
          [child.stderr, err],
        ] as const) {
          if (stream === null) {
            continue;
          }
          const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
          lines.on('line', (line) => {
            write(`${prefix}${line}\n`);
          });
          ends.push(new Promise((done) => lines.once('close', done)));
        }
        let isEnded = false;
        const ended = (code: number | null, signal: NodeJS.Signals | null): void => {
          if (isEnded) {
            return;
          }
          isEnded = true;
          const isFailed = stoppedBy === undefined && code !== 0;
          // The lines it wrote last come first; a grandchild that holds the pipe is not waited for.
          const flush = new Promise<void>((done) => setTimeout(done, FLUSH_WAIT_MS).unref());
          void Promise.race([Promise.all(ends), flush]).then(() => {
            if (isFailed) {
              log.warn('service failed; the others keep running', {
                service: spec.name,
                code,
                signal,
              });
            } else {
              log.info('service ended', { service: spec.name, code, signal });
            }
            exits.push({ name: spec.name, code, signal, isFailed });
            live.delete(spec.name);
            finish();
          });
        };
        child.once('exit', ended);
        child.once('error', (e) => {
          log.error('the service could not start', e, { service: spec.name });
          ended(127, null);
        });
      });
    });
  }
}

/** The runner of the services of `leyyo dev`. */
export const serviceRunner: ServiceRunner = new ServiceRunnerImpl();
