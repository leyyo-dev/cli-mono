// Loaded into the application by `leyyo explain` (`--import` of `explain-hook.ts`): it imports no
// package, so it runs on whatever `@leyyo/core` the application has.
import fs from 'node:fs';
import type * as Core from '@leyyo/core';
import { explainCollector, type ExplainCore } from './explain-collector.ts';
import { hostCore } from './host-core.ts';

/** The task `leyyo explain` runs the application with. */
export const EXPLAIN_TASK = 'cli.explain';
/** The variable that names the file the task writes its answer to. */
export const EXPLAIN_OUT = 'LEYYO_EXPLAIN_OUT';

/** The core of the application, with what the task needs to define itself. */
export type ExplainHostCore = ExplainCore & Pick<typeof Core, 'tasks'>;

/**
 * The task `cli.explain` in the application: defined before its entry runs, so the lifecycle
 * runs it after the lock (the bootstrap stage ran, nothing serves); it writes the explanation of
 * its first argument as JSON to the file `LEYYO_EXPLAIN_OUT` names.
 */
export interface ExplainTask {
  /**
   * Defines the task when this process is the application started by `leyyo explain`:
   * `LEYYO_TASK` is the task and `LEYYO_EXPLAIN_OUT` is set, and it is not npm itself (which
   * reads `NODE_OPTIONS` too). Answers whether it defined it. `load` gives the core of the
   * application; by default the one `cwd` resolves.
   */
  install(
    env: NodeJS.ProcessEnv,
    argv: readonly string[],
    cwd: string,
    load?: (cwd: string) => Promise<ExplainHostCore | undefined>,
  ): Promise<boolean>;
}

class ExplainTaskImpl implements ExplainTask {
  async install(
    env: NodeJS.ProcessEnv,
    argv: readonly string[],
    cwd: string,
    load: (cwd: string) => Promise<ExplainHostCore | undefined> = (dir) =>
      hostCore.load(dir) as Promise<ExplainHostCore | undefined>,
  ): Promise<boolean> {
    const out = env[EXPLAIN_OUT];
    if (
      env['LEYYO_TASK'] !== EXPLAIN_TASK ||
      out === undefined ||
      out === '' ||
      hostCore.isNpm(argv)
    ) {
      return false;
    }
    const core = await load(cwd);
    if (core === undefined) {
      return false;
    }
    if (core.tasks.find(EXPLAIN_TASK) === undefined) {
      core.tasks.define({
        name: EXPLAIN_TASK,
        description: 'Writes what applies to a handler, a class or a field (leyyo explain)',
        run: (args) => {
          // Read when it runs: the file of this run, never one of an earlier install.
          fs.writeFileSync(
            env[EXPLAIN_OUT] ?? out,
            JSON.stringify(explainCollector.collect(core, args[0] ?? '')),
          );
          return Promise.resolve();
        },
      });
    }
    return true;
  }
}

/** The task `cli.explain` of `leyyo explain`. */
export const explainTask: ExplainTask = new ExplainTaskImpl();
