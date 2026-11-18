import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ESLint } from 'eslint';
import type { DoctorProblem } from './doctor.ts';

/** The size rules of `@leyyo/cli-eslint` that `leyyo doctor` reports. */
const SIZE_RULES = new Set(['leyyo/max-methods', 'leyyo/max-endpoints']);

/**
 * The size of classes in `leyyo doctor`: `leyyo/max-methods` and `leyyo/max-endpoints` of
 * `@leyyo/cli-eslint`, run by the project's own ESLint with its own config. So the limits are the
 * ones of its `eslint.config`, a rule it turns off is not reported and an
 * `// eslint-disable-next-line leyyo/max-methods -- reason` is honored, as in the editor and CI.
 * Nothing is reported for a project without ESLint or without the plugin in its config.
 */
export interface DoctorSizes {
  /**
   * The classes too large in the sources of the project at `root` (its `src` and the `src` of
   * its workspaces), as warnings that never fail `doctor`.
   */
  find(root: string): Promise<DoctorProblem[]>;
}

class DoctorSizesImpl implements DoctorSizes {
  async find(root: string): Promise<DoctorProblem[]> {
    const Engine = await this._eslintOf(root);
    if (Engine === undefined) {
      return [];
    }
    const patterns = this._foldersOf(root)
      .filter((folder) => fs.existsSync(path.join(root, folder, 'src')))
      .map((folder) => path.posix.join(folder.split(path.sep).join('/'), 'src/**/*.ts'));
    if (patterns.length === 0) {
      return [];
    }
    const eslint = new Engine({
      cwd: root,
      errorOnUnmatchedPattern: false,
      ruleFilter: ({ ruleId }) => SIZE_RULES.has(ruleId),
    });
    let results: ESLint.LintResult[];
    try {
      results = await eslint.lintFiles(patterns);
    } catch (e) {
      return [
        {
          rule: 'leyyo/max-methods',
          file: 'eslint.config',
          message: `ESLint could not check the size of classes: ${e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)}`,
          isFixable: false,
          isWarning: true,
        },
      ];
    }
    return results.flatMap((result) =>
      result.messages
        .filter((m) => m.ruleId !== null && SIZE_RULES.has(m.ruleId))
        .map((m) => ({
          rule: m.ruleId ?? '',
          file: `${path.relative(root, result.filePath)}:${String(m.line)}`,
          message: m.message,
          isFixable: false,
          isWarning: true as const,
        })),
    );
  }

  /** The `ESLint` class of the project's own ESLint; `undefined` when it has none. */
  private async _eslintOf(root: string): Promise<typeof ESLint | undefined> {
    let entry: string;
    try {
      entry = createRequire(path.join(root, 'package.json')).resolve('eslint');
    } catch {
      return undefined;
    }
    const loaded = (await import(pathToFileURL(entry).href)) as {
      readonly ESLint?: typeof ESLint;
    };
    return loaded.ESLint;
  }

  /** The root and the workspaces of the project. */
  private _foldersOf(root: string): string[] {
    let workspaces: unknown;
    try {
      workspaces = (
        JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
          workspaces?: unknown;
        }
      ).workspaces;
    } catch {
      return ['.'];
    }
    const list = Array.isArray(workspaces)
      ? workspaces.filter((w): w is string => typeof w === 'string')
      : [];
    return ['.', ...list];
  }
}

/** The size of classes in `leyyo doctor`, by the project's ESLint. */
export const doctorSizes: DoctorSizes = new DoctorSizesImpl();
