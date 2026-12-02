import fs from 'node:fs';
import path from 'node:path';
import { ts } from 'ts-morph';
import { appTemplates } from '../new/new-project.ts';
import type { Shell } from '../shell.ts';
import { CONVERT_JSON, CONVERT_MD } from './convert-record.ts';

/** What `nestToolchain.plan` gives a converted project. */
export interface ToolchainPlan {
  /** The files to write, relative to the project, with their text. */
  readonly texts: ReadonlyMap<string, string>;
  /** The files of the template written new (not there before), relative. */
  readonly added: readonly string[];
  /** The strictness options of the old tsconfig.json kept in the new one. */
  readonly kept: readonly string[];
  /** Whether the old tsconfig.json had `paths` or `baseUrl`, which the new one does not carry. */
  readonly hasPaths: boolean;
  /** The ESLint configs of the project that the new `eslint.config.js` replaces. */
  readonly oldEslint: readonly string[];
  /** The scripts set from the template, and those removed (they ran `nest` or `jest`). */
  readonly scripts: { readonly set: readonly string[]; readonly removed: readonly string[] };
  /** The dev dependencies added or raised, and those removed (Jest and the NestJS build). */
  readonly devDependencies: {
    readonly set: readonly string[];
    readonly removed: readonly string[];
  };
}

/** How `nestToolchain.plan` runs. */
interface ToolchainOptions {
  /** Asks the registry for the latest versions; without it the fallback ranges are used. */
  readonly shell: Shell | undefined;
}

/**
 * The toolchain of `leyyo new` for a project `leyyo convert nest` converts (cli-540), from the
 * same templates (`appTemplates`): tsconfig.json on ES modules with the TC39 decorators
 * transformed (the strictness options the project set stay), tsconfig.build.json, Vitest, ESLint
 * with the rules of Leyyo, Prettier, `.nvmrc` and `src/assets/`, and the
 * scripts and dev dependencies of a new application (`npm run dev` runs it with tsx, `npm run
 * check` checks it). Files the project has (a Prettier config, `.gitignore`) stay, and
 * `.prettierignore` gets the record of the conversion; Jest and the NestJS build go.
 */
export interface NestToolchain {
  /**
   * The toolchain of the project in `dir`; `pkg` (its package.json, as it will be written) gets
   * the scripts and the dev dependencies.
   */
  plan(dir: string, pkg: Record<string, unknown>, options: ToolchainOptions): ToolchainPlan;
  /** Whether `dir` is a workspace of a monorepo, whose root holds the toolchain instead. */
  isWorkspace(dir: string): boolean;
}

/** The files of the template a converted project gets when it lacks them. */
const WHEN_MISSING = ['vitest.config.ts', 'vitest.setup.ts', '.nvmrc', '.gitignore'];
/** The configs of Prettier besides `.prettierrc.json`; one of them keeps the project's style. */
const PRETTIER_CONFIGS = [
  '.prettierrc',
  '.prettierrc.json',
  '.prettierrc.yaml',
  '.prettierrc.yml',
  '.prettierrc.js',
  '.prettierrc.cjs',
  '.prettierrc.mjs',
  'prettier.config.js',
  'prettier.config.cjs',
  'prettier.config.mjs',
];
/** The ESLint configs a NestJS project may have; ESLint reads `eslint.config.js` first. */
const ESLINT_CONFIGS = [
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yml',
  '.eslintrc.yaml',
];
/** The strictness options of the old tsconfig.json that stay: the project chose them. */
const STRICTNESS = [
  'strict',
  'strictNullChecks',
  'noImplicitAny',
  'strictBindCallApply',
  'strictFunctionTypes',
  'strictPropertyInitialization',
  'useUnknownInCatchVariables',
  'noImplicitThis',
  'noImplicitReturns',
  'noFallthroughCasesInSwitch',
  'noUncheckedIndexedAccess',
  'exactOptionalPropertyTypes',
  'noImplicitOverride',
];
/** The dev dependencies of Jest and of the NestJS build (`nest build`, `ts-node`, SWC). */
const OLD_TOOLS = [
  'jest',
  'ts-jest',
  '@types/jest',
  'ts-node',
  'ts-loader',
  'tsconfig-paths',
  'source-map-support',
  '@swc/cli',
  '@swc/core',
];
/** A script of NestJS or Jest (`nest start --watch`, `jest --config ./test/jest-e2e.json`). */
const OLD_SCRIPT = /(?:^|[\s&|;(])(?:nest|jest)(?:\s|$)/;
/** The scripts of the template a converted project does not get (the git hooks of `leyyo new`). */
const SKIPPED_SCRIPTS = new Set(['prepare']);

class NestToolchainImpl implements NestToolchain {
  plan(dir: string, pkg: Record<string, unknown>, options: ToolchainOptions): ToolchainPlan {
    const exists = (rel: string): boolean => fs.existsSync(path.join(dir, rel));
    const texts = new Map<string, string>();
    const added: string[] = [];
    const put = (rel: string, text: string): void => {
      const old = exists(rel) ? fs.readFileSync(path.join(dir, rel), 'utf8') : undefined;
      if (old !== text) {
        texts.set(rel, text);
        if (old === undefined) {
          added.push(rel);
        }
      }
    };
    const tsconfig = this._tsconfig(dir);
    put('tsconfig.json', tsconfig.text);
    put('tsconfig.build.json', appTemplates.fileOf('tsconfig.build.json', {}));
    for (const rel of WHEN_MISSING) {
      if (!exists(rel)) {
        put(rel, appTemplates.fileOf(rel, {}));
      }
    }
    // The record of the conversion is generated; Prettier leaves it as the converter wrote it.
    const ignore = exists('.prettierignore')
      ? fs.readFileSync(path.join(dir, '.prettierignore'), 'utf8')
      : appTemplates.fileOf('.prettierignore', {});
    const missing = [CONVERT_JSON, CONVERT_MD].filter((f) => !ignore.split(/\r?\n/).includes(f));
    put(
      '.prettierignore',
      missing.length === 0 ? ignore : `${ignore.trimEnd()}\n${missing.join('\n')}\n`,
    );
    if (!PRETTIER_CONFIGS.some(exists) && pkg['prettier'] === undefined) {
      put('.prettierrc.json', appTemplates.fileOf('.prettierrc.json', {}));
    }
    const oldEslint = ESLINT_CONFIGS.filter(exists);
    if (!exists('eslint.config.js')) {
      put('eslint.config.js', appTemplates.fileOf('eslint.config.js', {}));
    }
    if (!exists('src/assets')) {
      // The build copies src/assets to dist/assets; `leyyo gen` writes its types there.
      put('src/assets/.gitkeep', '');
    }
    const template = JSON.parse(
      appTemplates.fileOf(
        'package.json',
        options.shell === undefined ? this._fallbacks() : this._versions(options.shell, dir),
      ),
    ) as { scripts: Record<string, string>; devDependencies: Record<string, string> };
    return {
      texts,
      added,
      kept: tsconfig.kept,
      hasPaths: tsconfig.hasPaths,
      oldEslint,
      scripts: this._scripts(dir, pkg, template.scripts),
      devDependencies: this._devDependencies(pkg, template.devDependencies),
    };
  }

  isWorkspace(dir: string): boolean {
    const own = path.resolve(dir);
    for (let at = path.dirname(own); at !== path.dirname(at); at = path.dirname(at)) {
      const file = path.join(at, 'package.json');
      if (!fs.existsSync(file)) {
        continue;
      }
      try {
        const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        if (json['workspaces'] !== undefined) {
          return true;
        }
      } catch {
        // A package.json that does not parse names no workspaces.
      }
    }
    return false;
  }

  /** The tsconfig.json of the template with the strictness options the project set. */
  private _tsconfig(dir: string): { text: string; kept: string[]; hasPaths: boolean } {
    let text = appTemplates.fileOf('tsconfig.json', {});
    const file = path.join(dir, 'tsconfig.json');
    const old = fs.existsSync(file)
      ? (ts.parseConfigFileTextToJson(file, fs.readFileSync(file, 'utf8')).config as
          { compilerOptions?: Record<string, unknown> } | undefined)
      : undefined;
    const compiler = old?.compilerOptions ?? {};
    const kept: string[] = [];
    const added: string[] = [];
    for (const key of STRICTNESS) {
      const value = compiler[key];
      if (typeof value !== 'boolean') {
        continue;
      }
      const line = new RegExp(`^([ \\t]*)"${key}":\\s*(?:true|false)`, 'm');
      const match = line.exec(text);
      if (match !== null) {
        if (!match[0].endsWith(String(value))) {
          text = text.replace(line, `${match[1] ?? ''}"${key}": ${String(value)}`);
          kept.push(key);
        }
      } else {
        added.push(`"${key}": ${String(value)},`);
        kept.push(key);
      }
    }
    text = text.replace(/^([ \t]*)"strict":\s*(?:true|false),\n/m, (all, indent: string) =>
      [all, ...added.map((line) => `${indent}${line}\n`)].join(''),
    );
    const nullChecks = compiler['strictNullChecks'] ?? compiler['strict'];
    if (nullChecks === false) {
      // TypeScript refuses exactOptionalPropertyTypes without strictNullChecks.
      text = text.replace(
        /"exactOptionalPropertyTypes":\s*true/,
        '"exactOptionalPropertyTypes": false',
      );
      kept.push('exactOptionalPropertyTypes off (it needs strictNullChecks)');
    }
    return {
      text,
      kept,
      hasPaths: compiler['paths'] !== undefined || compiler['baseUrl'] !== undefined,
    };
  }

  /** The scripts of the template, over the project's; those that ran `nest` or `jest` go. */
  private _scripts(
    dir: string,
    pkg: Record<string, unknown>,
    template: Readonly<Record<string, string>>,
  ): { set: string[]; removed: string[] } {
    const scripts = { ...(pkg['scripts'] as Record<string, string> | undefined) };
    const removed = Object.keys(scripts).filter(
      (k) => OLD_SCRIPT.test(scripts[k] ?? '') && template[k] === undefined,
    );
    for (const k of removed) {
      Reflect.deleteProperty(scripts, k);
    }
    const set: string[] = [];
    const hasTests = this._hasTests(path.join(dir, 'test'));
    for (const [key, value] of Object.entries(template)) {
      if (SKIPPED_SCRIPTS.has(key)) {
        continue;
      }
      // A converted project may have no Vitest test yet (its Jest tests are manual items).
      const wanted = key === 'test' && !hasTests ? `${value} --passWithNoTests` : value;
      if (scripts[key] !== wanted) {
        scripts[key] = wanted;
        set.push(key);
      }
    }
    pkg['scripts'] = scripts;
    if (pkg['jest'] !== undefined) {
      Reflect.deleteProperty(pkg, 'jest');
    }
    return { set, removed };
  }

  /** The dev dependencies of the template, added or raised to its major; Jest and the NestJS build go. */
  private _devDependencies(
    pkg: Record<string, unknown>,
    template: Readonly<Record<string, string>>,
  ): { set: string[]; removed: string[] } {
    const deps = { ...(pkg['devDependencies'] as Record<string, string> | undefined) };
    const removed = OLD_TOOLS.filter((d) => deps[d] !== undefined);
    for (const d of removed) {
      Reflect.deleteProperty(deps, d);
    }
    const set: string[] = [];
    const major = (range: string): number => Number(/(\d+)/.exec(range)?.[1] ?? 0);
    for (const [name, range] of Object.entries(template)) {
      const own = deps[name];
      if (own === undefined || major(own) < major(range)) {
        deps[name] = range;
        set.push(name);
      }
    }
    pkg['devDependencies'] = Object.fromEntries(
      Object.entries(deps).sort(([a], [b]) => a.localeCompare(b, 'en')),
    );
    return { set, removed };
  }

  /** The versions of the template from the registry. */
  private _versions(shell: Shell, dir: string): Record<string, string> {
    return { ...this._fallbacks(), ...appTemplates.versions(shell, dir) };
  }

  /** The fallback ranges of the template, without asking the registry. */
  private _fallbacks(): Record<string, string> {
    const failing: Shell = {
      capture: () => '',
      run: () => undefined,
    };
    return appTemplates.versions(failing, '.');
  }

  /** Whether a folder holds a Vitest test (`*.test.ts`), deep. */
  private _hasTests(dir: string): boolean {
    if (!fs.existsSync(dir)) {
      return false;
    }
    return fs
      .readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .some((f) => f.endsWith('.test.ts'));
  }
}

/** The toolchain of `leyyo new` for a converted NestJS project. */
export const nestToolchain: NestToolchain = new NestToolchainImpl();
