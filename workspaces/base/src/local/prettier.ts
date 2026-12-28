import fs from 'node:fs';
import path from 'node:path';
import type { Shell } from '../shell.ts';

/** The Prettier of a project, run over files a command wrote. */
export interface ProjectPrettier {
  /**
   * Formats `files` with the Prettier found from `dir` upwards; a file it has no parser for
   * (`.sql`) stays as it was written. `skipped` without a shell, without files or without a
   * Prettier; `failed` when Prettier ends with an error (a file it cannot parse), which never ends
   * the command: the files are written already.
   */
  format(
    dir: string,
    files: readonly string[],
    shell: Shell | undefined,
  ): 'done' | 'skipped' | 'failed';
}

class ProjectPrettierImpl implements ProjectPrettier {
  format(
    dir: string,
    files: readonly string[],
    shell: Shell | undefined,
  ): 'done' | 'skipped' | 'failed' {
    if (shell === undefined || files.length === 0) {
      return 'skipped';
    }
    for (let at = path.resolve(dir); ; at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, 'node_modules', '.bin', 'prettier'))) {
        try {
          shell.run(
            'npx',
            ['prettier', '--write', '--ignore-unknown', '--log-level=warn', ...files],
            at,
          );
          return 'done';
        } catch {
          return 'failed';
        }
      }
      if (path.dirname(at) === at) {
        return 'skipped';
      }
    }
  }
}

/** The Prettier of a project: `generate`, `fill`, `convert`. */
export const projectPrettier: ProjectPrettier = new ProjectPrettierImpl();
