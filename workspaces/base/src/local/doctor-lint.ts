import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ESLint, Linter } from 'eslint';
import type { DoctorProblem, DoctorResult } from './doctor.ts';

/** The ESLint plugin of the leyyo rules, found in the project's own `node_modules`. */
const PLUGIN = '@leyyo/cli-eslint';

/**
 * The rules of `@leyyo/cli-eslint` that `leyyo doctor` reports: the size of classes and the
 * naming rules of single files. The rules of the project's own config (`max-params`, the
 * TypeScript rules, ...) are not doctor's business.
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
]);

/** The rule id of the problems about the plugin itself. */
const SETUP_RULE = 'leyyo.cli.eslint';

/**
 * The rules of `@leyyo/cli-eslint` in `leyyo doctor`, run by the project's own ESLint with its
 * own config: its levels and limits, the rules it turns off and its
 * `// eslint-disable-next-line leyyo/x -- reason` count, as in the editor and CI. A finding at
 * `error` fails doctor, one at `warn` (the size of classes, `prefer-fqn-of`) is a recommendation.
 * With `isFix`, the fixes of the rules are written (`leyyo/developer-error-key`,
 * `leyyo/developer-warning-key`); suggestions never are.
 *
 * A project whose config does not load the plugin still gets the checks when the plugin is
 * installed (its `configs.recommended` levels, plus a warning to add it to `eslint.config`); a
 * project without the plugin gets one warning that says to install it. A project without ESLint
 * installed (no `node_modules` yet) and a static website (`x-site`) get nothing from here.
 */
export interface DoctorLint {
  /**
   * The findings in the sources of the project at `root` (its `src` and the `src` of its
   * workspaces); with `isFix`, the fixable ones are fixed and answered as `fixed`.
   */
  find(root: string, options?: { readonly isFix?: boolean }): Promise<DoctorResult>;
}

/** The parts of the plugin doctor reads. */
interface LoadedPlugin {
  readonly plugin: ESLint.Plugin;
  readonly rules: Linter.RulesRecord;
}

class DoctorLintImpl implements DoctorLint {
  async find(root: string, options: { readonly isFix?: boolean } = {}): Promise<DoctorResult> {
    if (this._isSite(root)) {
      return { problems: [], fixed: [] };
    }
    const Engine = await this._load<{ readonly ESLint?: typeof ESLint }>(root, 'eslint');
    if (Engine?.ESLint === undefined) {
      return { problems: [], fixed: [] };
    }
    const folders = this._foldersOf(root).filter((folder) =>
      fs.existsSync(path.join(root, folder, 'src')),
    );
    const patterns = folders.map((folder) =>
      path.posix.join(folder.split(path.sep).join('/'), 'src/**/*.ts'),
    );
    if (patterns.length === 0) {
      return { problems: [], fixed: [] };
    }
    const loaded = await this._pluginOf(root);
    if (loaded === undefined) {
      return {
        problems: [
          this._setup(
            `${PLUGIN} is not installed; leyyo doctor checks file names, topics, the keys of developer errors and warnings, imports of hooks, FQNs and the size of classes through it (npm i -D ${PLUGIN}, then leyyo.configs.recommended in eslint.config)`,
            'package.json',
          ),
        ],
        fixed: [],
      };
    }
    const base: ESLint.Options = {
      cwd: root,
      errorOnUnmatchedPattern: false,
      ruleFilter: ({ ruleId }) => DOCTOR_RULES.has(ruleId),
    };
    const setup: DoctorProblem[] = [];
    try {
      const first = this._firstSource(path.join(root, folders[0] ?? '.', 'src'));
      const config =
        first === undefined
          ? undefined
          : ((await new Engine.ESLint(base).calculateConfigForFile(first)) as
              Linter.Config | undefined);
      if (first !== undefined && config?.plugins?.['leyyo'] === undefined) {
        base.overrideConfig = [{ plugins: { leyyo: loaded.plugin }, rules: loaded.rules }];
        setup.push(
          this._setup(
            `eslint.config does not load ${PLUGIN}; add leyyo.configs.recommended so the editor and CI report what leyyo doctor does`,
            'eslint.config',
          ),
        );
      }
      const found = await this._lint(new Engine.ESLint(base), root, patterns);
      if (options.isFix !== true || !found.some((p) => p.isFixable)) {
        return { problems: [...setup, ...found], fixed: [] };
      }
      const fixing = new Engine.ESLint({ ...base, fix: (m) => DOCTOR_RULES.has(m.ruleId ?? '') });
      await Engine.ESLint.outputFixes(await fixing.lintFiles(patterns));
      return {
        problems: [...setup, ...found.filter((p) => !p.isFixable)],
        fixed: found.filter((p) => p.isFixable),
      };
    } catch (e) {
      const first = e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e);
      return {
        problems: [
          ...setup,
          this._setup(`ESLint could not run the leyyo rules: ${first}`, 'eslint.config'),
        ],
        fixed: [],
      };
    }
  }

  /** The findings of the doctor rules; a finding at `warn` is a recommendation. */
  private async _lint(
    eslint: ESLint,
    root: string,
    patterns: readonly string[],
  ): Promise<DoctorProblem[]> {
    const results = await eslint.lintFiles([...patterns]);
    return results.flatMap((result) =>
      result.messages
        .filter((m) => m.ruleId !== null && DOCTOR_RULES.has(m.ruleId))
        .map((m) => ({
          rule: m.ruleId ?? '',
          file: `${path.relative(root, result.filePath)}:${String(m.line)}`,
          message: m.message,
          isFixable: m.fix !== undefined,
          ...(m.severity === 1 ? { isWarning: true as const } : {}),
        })),
    );
  }

  /** A warning about the setup of the plugin; it never fails doctor. */
  private _setup(message: string, file: string): DoctorProblem {
    return { rule: SETUP_RULE, file, message, isFixable: false, isWarning: true };
  }

  /** The plugin and the levels of its recommended config for the doctor rules. */
  private async _pluginOf(root: string): Promise<LoadedPlugin | undefined> {
    const loaded = await this._load<{
      readonly default?: ESLint.Plugin & { readonly configs?: { readonly recommended?: unknown } };
    }>(root, PLUGIN);
    const plugin = loaded?.default;
    if (plugin === undefined) {
      return undefined;
    }
    const recommended = plugin.configs?.recommended;
    const configs = (Array.isArray(recommended) ? recommended : []) as Linter.Config[];
    const rules = Object.fromEntries(
      configs
        .flatMap((c) => Object.entries(c.rules ?? {}))
        .filter(([rule]) => DOCTOR_RULES.has(rule)),
    ) as Linter.RulesRecord;
    return { plugin, rules };
  }

  /** A module as the project at `root` resolves it; `undefined` when it has none. */
  private async _load<T>(root: string, name: string): Promise<T | undefined> {
    let entry: string;
    try {
      entry = createRequire(path.join(root, 'package.json')).resolve(name);
    } catch {
      return undefined;
    }
    return (await import(pathToFileURL(entry).href)) as T;
  }

  /** A `.ts` file below `dir`, to ask the project's config what it loads for one. */
  private _firstSource(dir: string): string | undefined {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.ts')) {
        return file;
      }
      if (entry.isDirectory() && entry.name !== 'assets') {
        const found = this._firstSource(file);
        if (found !== undefined) {
          return found;
        }
      }
    }
    return undefined;
  }

  /** Whether the project is a static website (`x-site`, `key.1.1`): Astro sources, no leyyo code. */
  private _isSite(root: string): boolean {
    try {
      const json = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
        keywords?: unknown;
      };
      return Array.isArray(json.keywords) && json.keywords.includes('x-site');
    } catch {
      return false;
    }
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

/** The rules of `@leyyo/cli-eslint` in `leyyo doctor`, by the project's ESLint. */
export const doctorLint: DoctorLint = new DoctorLintImpl();
