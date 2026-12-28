import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { logger } from '@leyyo/core';
import { cacheTool } from './cache.ts';
import { type DevProbe, nodeProbe } from './dev.ts';
import { serviceOrder } from './service-order.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('Dev'));

/** The signals that stop the services: Ctrl-C, a stop, a closed terminal (as `leyyo extract --watch --run`). */
const STOP_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * How long a stop waits for the services before it kills them: longer than the 5 s their own dev
 * script (`leyyo extract --watch --run`) gives its server to drain.
 */
const STOP_WAIT_MS = 8000;

/** How often a group whose leader ended is asked whether a process of it is left. */
const GROUP_STEP_MS = 50;

/** How long an ended service is given to hand over the last lines it wrote. */
const FLUSH_WAIT_MS = 300;

/** How long a service is waited for before those that call it start anyway: 1 minute. */
const READY_TIMEOUT_MS = 60_000;

/** How often the port of a service that is not ready yet is asked again. */
const READY_STEP_MS = 250;

/** The first wait before a crashed service is started again (`isRestart`); doubled per crash. */
const RESTART_BASE_MS = 1000;

/** The longest wait before a crashed service is started again. */
const RESTART_MAX_MS = 30_000;

/** A service that stayed up this long starts again from the first wait when it crashes. */
const RESTART_RESET_MS = 60_000;

/** The colours of the service names, in turn (ANSI: cyan, magenta, green, yellow, blue, red). */
const COLORS: readonly number[] = [36, 35, 32, 33, 34, 31];

/** One service to run: its name in the lines, its command and where it runs. */
export interface ServiceSpec {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /**
   * The services of the run that must be ready before this one starts (those it calls). A name
   * that is not in the run is left out; services that wait for each other in a cycle are
   * reported and start together.
   */
  readonly after?: readonly string[];
  /**
   * The port the service listens on: it is ready for those that wait for it once the port
   * accepts connections. Without it the service counts as ready as soon as it was started. A
   * port that accepts connections before the service was started is held by something else: it
   * is reported (`portHeld` of the result) and nothing is waited for.
   */
  readonly port?: number;
  /**
   * Where the startup probe of the service answers, when it has one: an open port is ready only
   * once none of the paths answers 503 (`DevProbe.hasStarted`), so a server that listens before
   * its connections are up is waited for.
   */
  readonly startup?: { readonly port: number; readonly paths: readonly string[] };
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
  /** How the port of a service is asked; TCP connections and timers by default. */
  readonly probe?: DevProbe;
  /**
   * How long a service is waited for before those that start after it start anyway, with a
   * warning; 1 minute by default.
   */
  readonly readyTimeoutMs?: number;
  /** How often the port of a service that is not ready yet is asked again; 250 ms by default. */
  readonly readyStepMs?: number;
  /**
   * Starts a service again when it ended on its own with another code than 0: after 1 s, then
   * 2 s, 4 s, ... up to 30 s; a service that stayed up for a minute starts from 1 s again. Off
   * by default: a service that failed stays ended and is reported.
   */
  readonly isRestart?: boolean;
  /** The first wait before a restart; 1 s by default. */
  readonly restartBaseMs?: number;
  /** The longest wait before a restart; 30 s by default. */
  readonly restartMaxMs?: number;
  /** How long a service must stay up for its next restart to wait the first wait again; 60 s. */
  readonly restartResetMs?: number;
}

/** How a service ended. */
export interface ServiceExit {
  readonly name: string;
  /** Its exit code; `null` when a signal ended it. */
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** It ended on its own with another code than 0; an end after a stop is never a failure. */
  readonly isFailed: boolean;
  /** How often the runner started it again after a crash (`isRestart`); absent when never. */
  readonly restarts?: number;
}

/** What a run of several services came to. */
export interface ServiceRunResult {
  /** The services in the order they ended. */
  readonly exits: readonly ServiceExit[];
  /** The signal that stopped the run; absent when every service ended on its own. */
  readonly stoppedBy?: NodeJS.Signals;
  /**
   * The services others waited for that did not answer on their port in time or ended before
   * they did; those that wait for them were started anyway. Absent when there is none.
   */
  readonly notReady?: readonly string[];
  /**
   * The services others waited for whose port answered before they were started: something
   * else holds it, so the port cannot say when the service is ready. Each was started all the
   * same and those that wait for it started without a wait. Absent when there is none.
   */
  readonly portHeld?: readonly string[];
  /** The services a stop found still waiting for another; they were never started. */
  readonly notStarted?: readonly string[];
  /**
   * The cycles among `after` of the specs, each as a closed path (`['web', 'orders', 'web']`);
   * their members started together. Absent when there is none.
   */
  readonly cycles?: readonly (readonly string[])[];
}

/**
 * A service of the process: `spawn` leading a process group. `SIGTERM` goes to its leader first
 * (`npm run dev`), which hands it down, and to the group only once the leader ended: npm, a shell
 * and a watcher pass a signal on themselves, so a signal to the whole group reached the watcher
 * twice, and `tsx watch` kills the server on the second one, in the middle of its drain. What the
 * leader left behind (a shell that hands nothing down) gets the signal then, and the service ends
 * with the last process of its group. `SIGKILL` goes to the whole group at once.
 */
function spawnService(spec: ServiceSpec): ServiceChild {
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: cacheTool.envOf(spec.env),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  /** Sends the signal to the group (0 only asks); `false` when no process of it is left. */
  const toGroup = (signal: NodeJS.Signals | 0): boolean => {
    if (child.pid === undefined) {
      return false;
    }
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch {
      // The group ended already.
      return false;
    }
  };
  let isStopping = false;
  // The last word, as the watch of one service has it: a group still there when the process
  // ends any other way is killed.
  const onExit = (): void => {
    toGroup('SIGKILL');
  };
  process.on('exit', onExit);
  const ended = new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
    child.once('exit', (code, signal) => {
      void (async (): Promise<void> => {
        if (isStopping && toGroup('SIGTERM')) {
          while (toGroup(0)) {
            await sleep(GROUP_STEP_MS);
          }
        }
        process.off('exit', onExit);
        resolve([code, signal]);
      })();
    });
  });
  return {
    stdout: child.stdout,
    stderr: child.stderr,
    kill(signal: NodeJS.Signals): void {
      if (signal !== 'SIGTERM') {
        toGroup(signal);
        return;
      }
      isStopping = true;
      child.kill(signal);
    },
    once(event: 'exit' | 'error', listener: (...args: never[]) => void): ServiceChild {
      if (event === 'exit') {
        void ended.then((args) => {
          (listener as (...args: unknown[]) => void)(...args);
        });
      } else {
        child.once(event, listener as (...args: unknown[]) => void);
      }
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

/** What the runner keeps of one service over its starts. */
interface ServiceState {
  /** The crashes in a row that count for the next wait. */
  crashes: number;
  restarts: number;
  /** How it ended last, while it waits to be started again. */
  last?: ServiceExit;
  /** Whether it was started at least once. */
  isStarted: boolean;
  /** Whether those that wait for it may start. */
  isSettled: boolean;
  /** Lets those that wait for it start. */
  settle: () => void;
  readonly gate: Promise<void>;
}

/**
 * Runs several services at once in one terminal (`leyyo dev` of a monorepo, cli-22): each line a
 * service writes is shown with its name in front (`orders | ...`, the names padded to one
 * width, coloured only on a terminal), stdout to stdout and stderr to stderr. A service that ends
 * is reported with its exit code and the others keep running; the run ends when all ended. A stop
 * signal (Ctrl-C, `SIGTERM`, a closed terminal) sends `SIGTERM` to every service, waits
 * `stopWaitMs` for them to drain and sends `SIGKILL` to those still there; a second signal while
 * stopping kills at once.
 *
 * - Order: a service with `after` starts once each of those answers on its `port` and, when it has a
 *   startup probe (`startup`), has started. One that does
 *   not within `readyTimeoutMs`, or that ended first, is a warning and the waiting ones start
 *   anyway; a cycle is a warning too and its members start together. The port of a service
 *   others wait for is asked once before it starts: one that answers already is held by
 *   something else, a warning that names it, and those that wait for it start without a wait.
 * - Restart (`isRestart`): a service that ended on its own with another code than 0 is started
 *   again after a wait that doubles per crash; one that could not be started at all (127) and
 *   one that ended with 0 are not. A stop ends the waits.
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
    const probe = options.probe ?? nodeProbe;
    const readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;
    const readyStepMs = options.readyStepMs ?? READY_STEP_MS;
    const restartBaseMs = options.restartBaseMs ?? RESTART_BASE_MS;
    const restartMaxMs = options.restartMaxMs ?? RESTART_MAX_MS;
    const restartResetMs = options.restartResetMs ?? RESTART_RESET_MS;
    const width = Math.max(0, ...specs.map((s) => s.name.length));
    const order = serviceOrder.of(new Map(specs.map((s) => [s.name, s.after ?? []])));
    for (const cycle of order.cycles) {
      log.warn('the services wait for each other; they start together', {
        cycle: cycle.join(' -> '),
      });
    }
    // The services another one waits for: only their ports are asked.
    const awaited = new Set([...order.after.values()].flat());
    const exits: ServiceExit[] = [];
    const notReady: string[] = [];
    const portHeld = new Set<string>();
    const live = new Map<string, ServiceChild>();
    // The services that wait to be started again, with the timer of each.
    const waiting = new Map<string, NodeJS.Timeout>();
    const states = new Map<string, ServiceState>();
    for (const spec of specs) {
      let open = (): void => undefined;
      const gate = new Promise<void>((done) => {
        open = done;
      });
      const state: ServiceState = {
        crashes: 0,
        restarts: 0,
        isStarted: false,
        isSettled: false,
        settle: (): void => {
          state.isSettled = true;
          open();
        },
        gate,
      };
      states.set(spec.name, state);
    }
    let stoppedBy: NodeJS.Signals | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let isDone = false;

    return new Promise<ServiceRunResult>((resolve) => {
      const stops: { signal: NodeJS.Signals; listener: () => void }[] = [];
      const finish = (): void => {
        if (isDone || live.size > 0 || waiting.size > 0) {
          return;
        }
        const notStarted = specs.filter((s) => states.get(s.name)?.isStarted !== true);
        // Without a stop, a service that still waits for another is started later.
        if (stoppedBy === undefined && notStarted.length > 0) {
          return;
        }
        isDone = true;
        clearTimeout(killTimer);
        for (const { signal, listener } of stops) {
          signals.off(signal, listener);
        }
        resolve({
          exits,
          ...(stoppedBy === undefined ? {} : { stoppedBy }),
          ...(notReady.length === 0 ? {} : { notReady }),
          ...(portHeld.size === 0 ? {} : { portHeld: [...portHeld] }),
          ...(notStarted.length === 0 ? {} : { notStarted: notStarted.map((s) => s.name) }),
          ...(order.cycles.length === 0 ? {} : { cycles: order.cycles }),
        });
      };
      for (const signal of STOP_SIGNALS) {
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
          // A service that waits to be started again stays as it ended; one that waits for
          // another is never started.
          for (const [name, timer] of waiting) {
            clearTimeout(timer);
            const last = states.get(name)?.last;
            if (last !== undefined) {
              exits.push(last);
            }
          }
          waiting.clear();
          for (const state of states.values()) {
            state.settle();
          }
          for (const child of live.values()) {
            child.kill('SIGTERM');
          }
          killTimer = setTimeout(() => {
            for (const [name, child] of live) {
              log.warn('still running, killed', { service: name });
              child.kill('SIGKILL');
            }
          }, options.stopWaitMs ?? STOP_WAIT_MS);
          finish();
        };
        signals.on(signal, listener);
        stops.push({ signal, listener });
      }

      // Asks the port of a service until it answers, it ended, a stop came or its time is up.
      const watchReady = async (spec: ServiceSpec, state: ServiceState): Promise<void> => {
        const { port, startup } = spec;
        const startedAt = Date.now();
        // It ended or a stop came while its port was asked.
        const isOver = (): boolean => state.isSettled;
        for (let steps = 0; port !== undefined && !isOver(); steps++) {
          const isReady =
            (await probe.isOpen(port)) &&
            (startup === undefined || (await probe.hasStarted(startup.port, startup.paths)));
          if (isOver()) {
            return;
          }
          if (isReady) {
            log.info('service ready', { service: spec.name, port });
            break;
          }
          // The clock counts too: a slow probe must not stretch the wait.
          if (Math.max(steps * readyStepMs, Date.now() - startedAt) >= readyTimeoutMs) {
            notReady.push(spec.name);
            log.warn('service not ready in time; those that wait for it start anyway', {
              service: spec.name,
              port,
              waitedMs: readyTimeoutMs,
            });
            break;
          }
          await probe.sleep(readyStepMs);
        }
        state.settle();
      };

      const spawnOne = (spec: ServiceSpec, index: number, state: ServiceState): void => {
        const label = `${spec.name.padEnd(width)} | `;
        const prefix = isColor
          ? `\u001b[${String(COLORS[index % COLORS.length] ?? 36)}m${label}\u001b[0m`
          : label;
        const isFirst = !state.isStarted;
        state.isStarted = true;
        const startedAt = Date.now();
        const child = start(spec);
        live.set(spec.name, child);
        if (isFirst && awaited.has(spec.name) && !portHeld.has(spec.name)) {
          void watchReady(spec, state);
        } else {
          state.settle();
        }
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
        const ended = (
          code: number | null,
          signal: NodeJS.Signals | null,
          isUnstartable = false,
        ): void => {
          if (isEnded) {
            return;
          }
          isEnded = true;
          const isFailed = stoppedBy === undefined && code !== 0;
          if (!state.isSettled) {
            // Those that wait for it would wait for nothing.
            notReady.push(spec.name);
            log.warn('service ended before it was ready; those that wait for it start anyway', {
              service: spec.name,
              code,
            });
            state.settle();
          }
          // The lines it wrote last come first; a grandchild that holds the pipe is not waited for.
          const flush = new Promise<void>((done) => setTimeout(done, FLUSH_WAIT_MS).unref());
          void Promise.race([Promise.all(ends), flush]).then(() => {
            const exit: ServiceExit = {
              name: spec.name,
              code,
              signal,
              isFailed,
              ...(state.restarts === 0 ? {} : { restarts: state.restarts }),
            };
            live.delete(spec.name);
            if (
              isFailed &&
              options.isRestart === true &&
              !isUnstartable &&
              stoppedBy === undefined
            ) {
              if (Date.now() - startedAt >= restartResetMs) {
                state.crashes = 0;
              }
              const waitMs = Math.min(restartBaseMs * 2 ** state.crashes, restartMaxMs);
              state.crashes++;
              state.restarts++;
              state.last = exit;
              log.warn('service failed; it is started again', {
                service: spec.name,
                code,
                signal,
                inMs: waitMs,
                restart: state.restarts,
              });
              waiting.set(
                spec.name,
                setTimeout(() => {
                  waiting.delete(spec.name);
                  spawnOne(spec, index, state);
                }, waitMs),
              );
              return;
            }
            if (isFailed) {
              log.warn('service failed; the others keep running', {
                service: spec.name,
                code,
                signal,
              });
            } else {
              log.info('service ended', { service: spec.name, code, signal });
            }
            exits.push(exit);
            finish();
          });
        };
        child.once('exit', ended);
        child.once('error', (e) => {
          log.error('the service could not start', e, { service: spec.name });
          ended(127, null, true);
        });
      };

      // Starts a service for the first time. The port of one others wait for is asked first: an
      // answer before it runs comes from something else, and would count as its own at once.
      const launch = async (
        spec: ServiceSpec,
        index: number,
        state: ServiceState,
      ): Promise<void> => {
        const { port } = spec;
        if (port !== undefined && awaited.has(spec.name)) {
          const isHeld = await probe.isOpen(port);
          // A stop while its port was asked: it is never started.
          if (stoppedBy !== undefined || isDone) {
            return;
          }
          if (isHeld) {
            portHeld.add(spec.name);
            log.warn(
              'the port answers before the service was started: something else holds it; those that wait for the service start without a wait',
              {
                service: spec.name,
                port,
                fix: `Stop what listens on port ${String(port)} (an earlier run of the service, another program), or give the service another port in its .env.`,
              },
            );
          }
        }
        spawnOne(spec, index, state);
      };

      if (specs.length === 0) {
        finish();
        return;
      }
      specs.forEach((spec, index) => {
        const state = states.get(spec.name);
        if (state === undefined) {
          return;
        }
        const after = order.after.get(spec.name) ?? [];
        if (after.length === 0) {
          void launch(spec, index, state);
          return;
        }
        log.info('service waits', { service: spec.name, for: after });
        const gates = after.flatMap((name) => states.get(name)?.gate ?? []);
        void Promise.all(gates).then(() => {
          // A stop while it waited: it is never started.
          if (stoppedBy === undefined && !isDone) {
            void launch(spec, index, state);
          }
        });
      });
    });
  }
}

/** The runner of the services of `leyyo dev`. */
export const serviceRunner: ServiceRunner = new ServiceRunnerImpl();
