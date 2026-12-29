import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageJson, projectWorkspaces } from '@leyyo/cli-manifest';
import { cacheTool } from './cache.ts';
import type { DoctorProblem, DoctorResult } from './doctor.ts';

/** The ESLint plugin of the leyyo rules, found in the project's own `node_modules`. */
const PLUGIN = '@leyyo/cli-eslint';

/**
 * The rules of `@leyyo/cli-eslint` that `leyyo doctor` reports: the size of classes and the
 * naming rules of single files, and names the compiler does not follow. The rules of the project's own config (`max-params`, the
 * TypeScript rules, ...) are not doctor's business, but for the one of typescript-eslint that finds
 * the imports of names used only as types (cli-789): a rule of Leyyo for it would report each twice.
 * `leyyo/lazy-record` is left out: doctor compares the generated modules itself
 * (`leyyo.cli.extract`), with the fix that writes them.
 */
const DOCTOR_RULES = new Set([
  'leyyo/max-methods',
  'leyyo/max-endpoints',
  'leyyo/file-name',
  'leyyo/config-folder',
  'leyyo/hook-import',
  'leyyo/topic-name',
  'leyyo/developer-error-key',
  'leyyo/developer-warning-key',
  'leyyo/prefer-fqn-of',
  'leyyo/no-enum',
  'leyyo/prefer-interface',
  'leyyo/type-name',
  'leyyo/route-param',
  'leyyo/text-key',
  '@typescript-eslint/consistent-type-imports',
]);

/** The rule id of the problems about the plugin itself. */
const SETUP_RULE = 'leyyo.cli.eslint';

/**
 * The rules of `@leyyo/cli-eslint` in `leyyo doctor`, run by the project's own ESLint with its
 * own config: its levels and limits, the rules it turns off and its
 * `// eslint-disable-next-line leyyo/x -- reason` count, as in the editor and CI. A finding at
 * `error` fails doctor, one at `warn` (the size of classes, `prefer-fqn-of`) is a recommendation.
 * With `isFix`, the fixes of the rules are written (`leyyo/developer-error-key`,
 * `leyyo/developer-warning-key`); suggestions never are, and neither is the fix of a rule that is not
 * Leyyo's: an `import type` no longer loads the module, which only its author can judge.
 *
 * `@typescript-eslint/consistent-type-imports` is reported at the level of the project's config, and
 * as a recommendation when the config has typescript-eslint but says nothing about the rule.
 *
 * A project whose config does not load the plugin still gets the checks when the plugin is
 * installed (its `configs.recommended` levels, plus a warning to add it to `eslint.config`); a
 * project without the plugin gets one warning that says to install it. A project without ESLint
 * installed (no `node_modules` yet) and a static website (`x-site`) get nothing from here.
 *
 * ESLint runs in a Node.js process of its own (`assets/doctor/lint-child.mjs`): the project's
 * plugin loads the project's `@leyyo/core`, which in the process of the CLI would be a second copy
 * (`leyyo.core.package.duplicate`).
 */
export interface DoctorLint {
  /**
   * The findings in the sources of the project at `root` (its `src` and the `src` of its
   * workspaces); with `isFix`, the fixable ones are fixed and answered as `fixed`.
   */
  find(root: string, options?: { readonly isFix?: boolean }): Promise<DoctorResult>;
}

/** What the ESLint run of doctor answers (`assets/doctor/lint-child.mjs`). */
interface ChildAnswer {
  readonly noEslint?: boolean;
  readonly noPlugin?: boolean;
  /** `not-loaded`: the config does not load the plugin; its recommended levels were used. */
  readonly setup: readonly string[];
  readonly found: readonly DoctorProblem[];
  readonly fixed: readonly DoctorProblem[];
  readonly error?: string;
}

/** The script that runs the project's ESLint, next to this module's assets (`src` or `dist`). */
const CHILD = fileURLToPath(new URL('../assets/doctor/lint-child.mjs', import.meta.url));

class DoctorLintImpl implements DoctorLint {
  async find(root: string, options: { readonly isFix?: boolean } = {}): Promise<DoctorResult> {
    if (this._isSite(root)) {
      return { problems: [], fixed: [] };
    }
    const folders = this._foldersOf(root)
      .filter((folder) => fs.existsSync(path.join(root, folder, 'src')))
      .map((folder) => folder.split(path.sep).join('/'));
    if (folders.length === 0) {
      return { problems: [], fixed: [] };
    }
    // The project's ESLint loads the project's @leyyo/cli-eslint and with it the project's
    // @leyyo/core: a second copy in this process (cli-33). It runs in a process of its own.
    const answer = await this._run(root, options.isFix === true, folders);
    if (answer.noEslint === true) {
      return { problems: [], fixed: [] };
    }
    if (answer.noPlugin === true) {
      return {
        problems: [
          this._setup(
            `${PLUGIN} is not installed; leyyo doctor checks file names, topics, the keys of developer errors and warnings, imports of hooks, FQNs and enums and the size of classes through it (npm i -D ${PLUGIN}, then leyyo.configs.recommended in eslint.config)`,
            'package.json',
          ),
        ],
        fixed: [],
      };
    }
    const setup = answer.setup.includes('not-loaded')
      ? [
          this._setup(
            `eslint.config does not load ${PLUGIN}; add leyyo.configs.recommended so the editor and CI report what leyyo doctor does`,
            'eslint.config',
          ),
        ]
      : [];
    if (answer.error !== undefined) {
      return {
        problems: [
          ...setup,
          this._setup(`ESLint could not run the leyyo rules: ${answer.error}`, 'eslint.config'),
        ],
        fixed: [],
      };
    }
    return { problems: [...setup, ...answer.found], fixed: [...answer.fixed] };
  }

  /** Runs `lint-child.mjs` with the project's Node.js modules; answers what it printed. */
  private _run(root: string, isFix: boolean, folders: readonly string[]): Promise<ChildAnswer> {
    const input = JSON.stringify({
      root,
      isFix,
      folders,
      rules: [...DOCTOR_RULES],
      plugin: PLUGIN,
    });
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        [CHILD, input],
        { cwd: root, env: cacheTool.envOf(process.env), maxBuffer: 64 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const line = stdout.trim().split('\n').pop() ?? '';
          try {
            resolve(JSON.parse(line) as ChildAnswer);
          } catch {
            const reason = (stderr.trim().split('\n')[0] ?? '') || (error?.message ?? 'no answer');
            resolve({ setup: [], found: [], fixed: [], error: reason });
          }
        },
      );
    });
  }

  /** A warning about the setup of the plugin; it never fails doctor. */
  private _setup(message: string, file: string): DoctorProblem {
    return { rule: SETUP_RULE, file, message, isFixable: false, isWarning: true };
  }

  /** Whether the project is a static website (`x-site`, `key.1.1`): Astro sources, no leyyo code. */
  private _isSite(root: string): boolean {
    return packageJson.read(root)?.keywords?.includes('x-site') === true;
  }

  /** The root and the workspaces of the project. */
  private _foldersOf(root: string): string[] {
    return ['.', ...projectWorkspaces.foldersOf(root)];
  }
}

/** The rules of `@leyyo/cli-eslint` in `leyyo doctor`, by the project's ESLint. */
export const doctorLint: DoctorLint = new DoctorLintImpl();
