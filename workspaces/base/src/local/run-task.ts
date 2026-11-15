import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { NO_TIMEOUT, type Shell } from '../shell.ts';
import { pickApp } from './start.ts';

/** What `leyyo run` was given besides the task. */
export interface RunTaskOptions {
  /** The application when the project has several (a folder or package name). */
  readonly workspace?: string;
  /** Builds the application first (its `build` script). */
  readonly isBuild?: boolean;
}

/**
 * Runs a task of the application (`tasks` of `@leyyo/core`): its `start` script with `LEYYO_TASK`
 * and `LEYYO_TASK_ARGS`, so the application runs the bootstrap stage, the task, and exits. Without
 * a task it lists the tasks (`LEYYO_TASK=list`). The application must be built (`--build` builds
 * it first).
 * @returns The name of the application.
 * @throws {DeveloperError} `leyyo.cli.start.no-app`, `leyyo.cli.start.which-app`,
 * `leyyo.cli.run.no-script`, `leyyo.cli.run.not-built`.
 */
export function runTask(
  shell: Shell,
  root: string,
  task: string | undefined,
  args: readonly string[],
  options: RunTaskOptions = {},
): string {
  const app = pickApp(root, options.workspace, 'run');
  const name = app.json.name ?? app.dir;
  const scripts = options.isBuild === true ? ['build', 'start'] : ['start'];
  const missing = scripts.filter((s) => app.json.scripts?.[s] === undefined);
  if (missing.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.run.no-script',
      `${name} has no ${missing.join(', ')} script`,
      {
        app: app.json.name,
        scripts: missing,
        hint: 'leyyo run starts the built application with its start script (and builds it first with --build).',
        fix: `Add the missing scripts to the package.json of ${name}: start runs the built entry (node dist/main.js), build builds it.`,
      },
    );
  }
  if (options.isBuild !== true && !fs.existsSync(path.join(app.dir, 'dist'))) {
    throw new DeveloperError('leyyo.cli.run.not-built', `${name} is not built`, {
      app: app.json.name,
      hint: 'leyyo run starts the built application, so its dist folder must exist.',
      fix: `Build it first: leyyo run ${task ?? ''} --build (or npm run build in ${path.relative(root, app.dir) || '.'}).`,
    });
  }
  if (options.isBuild === true) {
    shell.run('npm', ['run', 'build'], app.dir);
  }
  // A task (a migration, an import) runs as long as it needs; only the build has a time limit.
  shell.run(
    'npm',
    ['run', 'start'],
    app.dir,
    {
      ...process.env,
      LEYYO_TASK: task ?? 'list',
      LEYYO_TASK_ARGS: JSON.stringify(args),
    },
    NO_TIMEOUT,
  );
  return name;
}
