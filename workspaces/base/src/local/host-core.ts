// Loaded into the application (`--import` of `explain-hook.ts`): it imports no package, so the
// tasks of the CLI run on whatever `@leyyo/core` the application has.
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Finds the `@leyyo/core` of an application for the tasks the CLI puts into it. */
export interface HostCore {
  /**
   * The `@leyyo/core` of the application in `cwd`, the copy its entry imports; `undefined` when
   * it has none (the run then says the task is unknown).
   */
  load(cwd: string): Promise<unknown>;
  /** Whether the process is npm itself, which reads `NODE_OPTIONS` too and runs no task. */
  isNpm(argv: readonly string[]): boolean;
}

class HostCoreImpl implements HostCore {
  async load(cwd: string): Promise<unknown> {
    let file: string;
    try {
      file = createRequire(path.join(cwd, 'package.json')).resolve('@leyyo/core');
    } catch {
      // Without a core the application has no tasks.
      return undefined;
    }
    return (await import(pathToFileURL(file).href)) as unknown;
  }

  isNpm(argv: readonly string[]): boolean {
    return /np[mx]-cli\.[cm]?js$/.test(argv[1] ?? '');
  }
}

/** The `@leyyo/core` of the application a task of the CLI runs in. */
export const hostCore: HostCore = new HostCoreImpl();
