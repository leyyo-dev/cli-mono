import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeveloperError, Namespace, namespaceTool } from '@leyyo/core';
import { packageNamespace } from '@leyyo/cli-manifest';
import { writeBanners } from '../local/files.ts';
import { packageStability } from '../local/stability.ts';
import { nodeShell, type Shell } from '../shell.ts';

/** Options of `newProject`. */
export interface NewProjectOptions {
  /**
   * Today's library monorepo `<name>-mono` with its base workspace and the repository tooling of
   * Leyyo, for platform and library authors; without it one application (cli-413).
   */
  readonly isMono?: boolean;
  /** The npm scope of the packages (`@acme`); none by default. */
  readonly scope?: string;
  /** The GitHub organization of the repository; none by default (no repository fields). */
  readonly github?: string;
  /** One sentence for the package.json files and the READMEs. */
  readonly description?: string;
  /**
   * The FQN prefix, written in `src/namespace.ts`; by default it is derived from the package
   * name (`namespaceTool.derive` of `@leyyo/core`, common-220) and locked in package.json.
   */
  readonly fqn?: string;
  /** The author; `git config user.name` by default. */
  readonly author?: string;
  /** The range of `@leyyo/core`; the registry's latest version by default. */
  readonly core?: string;
  /** Runs `git init` and sets the hooks folder (`.githooks`); `true` by default. */
  readonly isGitInit?: boolean;
  /** Writes the README banners of a monorepo; `true` by default. */
  readonly isBanner?: boolean;
  readonly shell?: Shell;
}

/** What `newProject` made. */
export interface NewProjectResult {
  /** The folder of the new project. */
  readonly dir: string;
  /** Its files, relative to `dir`. */
  readonly files: readonly string[];
  /** What the developer does next. */
  readonly next: readonly string[];
}

const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** An npm scope: `@` and lowercase letters, digits, `-`, `.`, `_` (npm's own rule). */
const SCOPE = /^@[a-z0-9][a-z0-9._-]*$/;
/** A GitHub organization: letters, digits and single dashes, at most 39 characters. */
const GITHUB = /^(?=.{1,39}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
/**
 * The packages whose latest version a new project asks the registry for, by placeholder, with
 * the range used when the registry cannot be asked.
 */
const VERSIONED: Readonly<Record<string, readonly [string, string]>> = {
  __V_CORE__: ['@leyyo/core', '^2.0.0'],
  __V_APP_WEB__: ['@leyyo/app-web', '^2.0.9'],
  __V_COMMON_HTTP__: ['@leyyo/common-http', '^2.0.0'],
  __V_SECURITY__: ['@leyyo/security', '^2.0.0'],
  __V_SERVER__: ['@leyyo/server', '^2.0.112'],
  __V_SERVER_NODE__: ['@leyyo/server-node', '^2.0.0'],
  __V_BUILD__: ['@leyyo/build', '^2.0.0'],
  __V_CLI_ESLINT__: ['@leyyo/cli-eslint', '^2.0.21'],
  __V_CLI_RUNNER__: ['@leyyo/cli-runner', '^2.0.0'],
  __V_TEST__: ['@leyyo/test', '^2.0.0'],
};
/** The placeholders of the monorepo templates, older names of the same versions. */
const MONO_ALIASES: Readonly<Record<string, string>> = {
  __CORE__: '__V_CORE__',
  __BUILD__: '__V_BUILD__',
  __ESLINT__: '__V_CLI_ESLINT__',
};
const TEMPLATES = fileURLToPath(new URL('../assets/templates', import.meta.url));

/** The path a template is written to: `dot-gitignore.tpl` → `.gitignore`. */
function targetOf(relative: string): string {
  return relative
    .replace(/\.tpl$/, '')
    .split(path.sep)
    .map((part) => part.replace(/^dot-/, '.'))
    .join(path.sep);
}

/**
 * The FQN prefix `leyyo new` gives a package, from its name: the namespace derived from it
 * (`namespaceTool.derive` of `@leyyo/core`: `@velo/orders` → `velo.orders`, `bike-rental` →
 * `bikerental`). The quick fix of `@leyyo/cli-ts` that adds `src/namespace.ts` proposes it.
 * @throws {DeveloperError} `leyyo.core.fqn.underivable` when the name gives no valid prefix.
 */
export function defaultFqnPrefix(packageName: string): string {
  return namespaceTool.derive(packageName);
}

/**
 * A value as it goes into a template: inside a JSON string of a `.json` file it is escaped, so a
 * quote or a backslash of a description or an author never breaks the file.
 */
function valueFor(target: string, value: string): string {
  return target.endsWith('.json') ? JSON.stringify(value).slice(1, -1) : value;
}

/**
 * Checks an option that goes into code (TypeScript, JSON keys) as it is.
 * @throws {DeveloperError} `leyyo.cli.new.invalid-option`.
 */
function checkOption(option: 'scope' | 'github', value: string | undefined, pattern: RegExp): void {
  if (value !== undefined && !pattern.test(value)) {
    throw new DeveloperError(
      'leyyo.cli.new.invalid-option',
      `--${option} is not valid: "${value}"`,
      {
        option,
        value,
        hint: `--${option} is written into the package names and the code of the new project as it is; only the characters of its rule are safe there.`,
        fix:
          option === 'scope'
            ? 'Give an npm scope: @ and lowercase letters, digits, dashes, dots or underscores, e.g. --scope=@acme.'
            : 'Give a GitHub organization: letters, digits and single dashes, at most 39 characters, e.g. --github=acme-labs.',
      },
    );
  }
}

/** How long `leyyo new` waits for an answer of the registry or git; a fallback is used then. */
const ASK_TIMEOUT_MS = 10_000;

/**
 * Asks the registry for the latest versions of `packages` at once (`npm view <pkg> version`, all
 * in parallel in one Node.js process), so a new project waits for one answer, not one per
 * package; a package the registry does not answer is missing from the result.
 */
function askVersions(
  shell: Shell,
  packages: readonly string[],
  cwd: string,
): Readonly<Record<string, string>> {
  if (packages.length === 0) {
    return {};
  }
  const script = [
    "const { execFile } = require('node:child_process');",
    'const names = process.argv.slice(1);',
    'Promise.all(names.map((n) => new Promise((r) => execFile(',
    "  'npm', ['view', n, 'version'], { timeout: 10000, shell: process.platform === 'win32' },",
    "  (e, out) => r([n, e ? '' : String(out).trim()]),",
    ')))).then((all) => process.stdout.write(JSON.stringify(Object.fromEntries(all))));',
  ].join('\n');
  try {
    const answer = ask(shell, process.execPath, ['-e', script, ...packages], cwd);
    const parsed = JSON.parse(answer === '' ? '{}' : answer) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  } catch {
    return {};
  }
}

function ask(shell: Shell, command: string, args: readonly string[], cwd: string): string {
  try {
    return shell.capture(command, args, cwd, ASK_TIMEOUT_MS);
  } catch {
    return '';
  }
}

/**
 * The templates of `leyyo new`, shared with `leyyo convert nest`, which gives a converted project
 * the toolchain of a new application (cli-540) from the same files instead of a copy of them.
 */
export interface AppTemplates {
  /**
   * The versions of the packages the templates name, by placeholder (`__V_CORE__` → `^2.0.141`):
   * the registry's latest of each in one ask, else the range of the fallback; `keys` limits the
   * ask to those placeholders.
   */
  versions(shell: Shell, cwd: string, keys?: readonly string[]): Record<string, string>;
  /** The files of the application template, as their targets (`tsconfig.json`, `.gitignore`). */
  files(): string[];
  /**
   * The content of a file of the application template by its target (`tsconfig.json`,
   * `src/namespace.ts`), with `values` filled in (`__V_CORE__`, `__NAMESPACE_ARG__`, ...).
   * @throws {DeveloperError} `leyyo.cli.new.no-template` for a file the template lacks.
   */
  fileOf(target: string, values: Readonly<Record<string, string>>): string;
}

class AppTemplatesImpl implements AppTemplates {
  versions(shell: Shell, cwd: string, keys?: readonly string[]): Record<string, string> {
    const wanted = Object.entries(VERSIONED).filter(([key]) => keys?.includes(key) ?? true);
    const latest = askVersions(
      shell,
      wanted.map(([, [pkg]]) => pkg),
      cwd,
    );
    const values: Record<string, string> = {};
    for (const [key, [pkg, fallback]] of wanted) {
      const version = latest[pkg] ?? '';
      values[key] = /^\d+\.\d+\.\d+/.test(version) ? `^${version}` : fallback;
    }
    return values;
  }

  files(): string[] {
    const templates = path.join(TEMPLATES, 'app');
    return fs
      .readdirSync(templates, { recursive: true, encoding: 'utf8' })
      .filter((f) => fs.statSync(path.join(templates, f)).isFile())
      .map((f) => targetOf(f).split(path.sep).join('/'))
      .sort();
  }

  fileOf(target: string, values: Readonly<Record<string, string>>): string {
    const templates = path.join(TEMPLATES, 'app');
    const source = fs
      .readdirSync(templates, { recursive: true, encoding: 'utf8' })
      .find((f) => targetOf(f).split(path.sep).join('/') === target);
    if (source === undefined) {
      throw new DeveloperError('leyyo.cli.new.no-template', `No template writes ${target}`, {
        target,
        hint: 'leyyo new and leyyo convert nest write the files of the application template in src/assets/templates/app of @leyyo/cli.',
        fix: 'Name a file of that template (tsconfig.json, vitest.config.ts, src/namespace.ts, ...).',
      });
    }
    return fill(fs.readFileSync(path.join(templates, source), 'utf8'), target, values);
  }
}

/** The templates of `leyyo new`, shared with `leyyo convert nest`. */
export const appTemplates: AppTemplates = new AppTemplatesImpl();

/** A template with its placeholders replaced by `values`. */
function fill(content: string, target: string, values: Readonly<Record<string, string>>): string {
  let out = content;
  for (const [key, value] of Object.entries(values)) {
    out = out.replaceAll(key, valueFor(target, value));
  }
  return out;
}

/**
 * Creates a Leyyo project in `parent` from the templates of the CLI. By default one application
 * `<name>` (cli-413): `src/main.ts` serving `GET /hello` of `src/hello.controller.ts` on port 8040,
 * a test on the test kit, `npm run dev`, `npm start` and `npm test`, `AGENTS.md` with `CLAUDE.md`
 * and `.cursor/rules` pointing to it (cli-415), its namespace derived from the package name and
 * locked in package.json (common-220). With `isMono` the library monorepo `<name>-mono`: the root
 * (package.json, tsconfig, ESLint, Prettier, Vitest, knip, the commit hook) and the base
 * workspace `workspaces/base`, with the README banners. Then `git init`. The name `.` makes it in
 * `parent` itself, named after the folder, next to the files there (cli-697).
 * @throws {DeveloperError} `leyyo.cli.new.invalid-name` (not kebab-case), `leyyo.cli.new.exists`,
 * `leyyo.cli.new.invalid-option` (a scope, a GitHub organization or an FQN that is not valid),
 * `leyyo.core.fqn.underivable` (a scope and name that give no namespace).
 */
export function newProject(
  parent: string,
  name: string | undefined,
  options: NewProjectOptions = {},
): NewProjectResult {
  const isMono = options.isMono === true;
  // `.` is the folder itself (cli-697), as `npm create vite .`: its name is the project's.
  const isHere = (name ?? '').trim() === '.';
  const trimmed = isHere ? path.basename(path.resolve(parent)) : (name ?? '').trim();
  const base = isMono ? trimmed.replace(/-mono$/, '') : trimmed;
  if (!NAME.test(base)) {
    throw new DeveloperError(
      'leyyo.cli.new.invalid-name',
      `A project name is kebab-case, e.g. leyyo new sales-api: "${name ?? ''}"`,
      {
        name,
        hint: 'The name becomes the folder and the package name; both are kebab-case.',
        fix: 'Use lowercase words and digits joined by dashes, starting with a letter: leyyo new sales-api.',
      },
    );
  }
  checkOption('scope', options.scope, SCOPE);
  checkOption('github', options.github, GITHUB);
  if (options.fqn !== undefined) {
    try {
      // Only checks the prefix (leyyo.core.fqn.invalid); the project defines its namespace itself.
      new Namespace(options.fqn);
    } catch (e) {
      throw new DeveloperError(
        'leyyo.cli.new.invalid-option',
        `--fqn is not valid: "${options.fqn}"`,
        {
          cause: e instanceof Error ? e.message : String(e),
          option: 'fqn',
          value: options.fqn,
          hint: 'The FQN prefix names the classes of the new project; it follows the FQN rules of @leyyo/core.',
          fix: 'Give lowercase dotted words, e.g. --fqn=acme.sales.',
        },
      );
    }
  }
  const folder = isMono ? `${base}-mono` : base;
  const dir = isHere ? path.resolve(parent) : path.join(path.resolve(parent), folder);
  if (isHere) {
    checkHere(dir, isMono);
  } else if (fs.existsSync(dir)) {
    throw new DeveloperError('leyyo.cli.new.exists', `${dir} exists already`, {
      dir,
      hint: 'leyyo new creates a fresh folder and never writes over an existing one.',
      fix: `Pick another name, run it in another folder, or move ${dir} away first.`,
    });
  }
  const shell = options.shell ?? nodeShell;
  const packageName = options.scope === undefined ? base : `${options.scope}/${base}`;
  const fqn = options.fqn ?? namespaceTool.derive(packageName);
  const values: Record<string, string> = {
    // Before the other names: without a scope `__SCOPE__/__NAME__` is the name alone.
    '__SCOPE__/': options.scope === undefined ? '' : `${options.scope}/`,
    __PACKAGE__: packageName,
    __NAME__: base,
    // The project of the test ids (`[salesreport-t1]`): the name without dashes, as `leyyo id`
    // takes it.
    __ID__: base.replaceAll('-', ''),
    __GITHUB__: options.github ?? '',
    __DESCRIPTION__:
      options.description ??
      (isMono ? `The ${base.replaceAll('-', ' ')} packages` : `${base}, a Leyyo application`),
    __AUTHOR__: options.author ?? ask(shell, 'git', ['config', 'user.name'], parent),
    __FQN__: fqn,
    __NAMESPACE_ARG__: options.fqn === undefined ? '' : `'${options.fqn}'`,
  };
  const wanted = Object.keys(VERSIONED).filter(
    (key) =>
      !(key === '__V_CORE__' && options.core !== undefined) &&
      (!isMono || Object.values(MONO_ALIASES).includes(key)),
  );
  const asked = appTemplates.versions(shell, parent, wanted);
  for (const [key, [, fallback]] of Object.entries(VERSIONED)) {
    values[key] =
      key === '__V_CORE__' && options.core !== undefined ? options.core : (asked[key] ?? fallback);
  }
  for (const [alias, key] of Object.entries(MONO_ALIASES)) {
    values[alias] = values[key] ?? '';
  }
  const templates = path.join(TEMPLATES, isMono ? 'mono' : 'app');
  const files: string[] = [];
  for (const relative of fs.readdirSync(templates, { recursive: true, encoding: 'utf8' }).sort()) {
    const source = path.join(templates, relative);
    if (!fs.statSync(source).isFile()) {
      continue;
    }
    const target = targetOf(relative);
    if (KEPT_IF_THERE.has(target) && fs.existsSync(path.join(dir, target))) {
      continue;
    }
    const content = fill(fs.readFileSync(source, 'utf8'), target, values);
    fs.mkdirSync(path.dirname(path.join(dir, target)), { recursive: true });
    fs.writeFileSync(path.join(dir, target), content);
    files.push(target.split(path.sep).join('/'));
  }
  for (const file of files.filter((f) => f.endsWith('package.json'))) {
    tidyPackage(
      path.join(dir, file),
      options.github === undefined,
      // A monorepo keeps the field: the doctor asks for it (g:npm.5.4).
      !isMono && values['__AUTHOR__'] === '',
    );
  }
  if (!isMono && options.fqn === undefined) {
    // The derived namespace is locked from the start (common-220): a later rename of the
    // package fails the build instead of changing every FQN silently.
    packageNamespace.writeLock(dir, { prefix: fqn, derivedFrom: packageName });
  }
  // A monorepo's hook guards the versions; an application's checks the files of `leyyo gen`.
  fs.chmodSync(path.join(dir, '.githooks', 'pre-commit'), 0o755);
  // A folder that is a repository already keeps it.
  if (options.isGitInit !== false && !(isHere && fs.existsSync(path.join(dir, '.git')))) {
    shell.run('git', ['init', '-b', 'main'], dir);
    shell.run('git', ['config', 'core.hooksPath', '.githooks'], dir);
  }
  if (isMono && options.isBanner !== false) {
    writeBanners(dir);
  }
  if (isMono) {
    markStable(path.join(dir, 'workspaces', 'base'));
  }
  return {
    dir,
    files,
    next: (isMono
      ? [
          `cd ${folder}`,
          'npm install',
          'npm run check',
          `leyyo commit "${folder}: the first commit"`,
          `leyyo g fqn ${fqn} -w base (before the first leyyo g of a kind with an FQN)`,
        ]
      : [`cd ${folder}`, 'npm install', 'npm run dev', 'curl http://localhost:8040/hello']
    ).filter((step) => !(isHere && step.startsWith('cd '))),
  };
}

/**
 * Files of the template that a folder may have already (`leyyo new .`): the one there is kept,
 * neither in the way nor written over. `.env` holds the settings of the machine.
 */
const KEPT_IF_THERE: ReadonlySet<string> = new Set(['.env']);

/**
 * Checks that a project can be made in the folder itself (`leyyo new .`): it writes no file over
 * one that is there, so only a folder without the template's files qualifies; other files (`docs/`,
 * `.npmrc`, a `.git`) stay.
 * @throws {DeveloperError} `leyyo.cli.new.exists` naming the files that are in the way.
 */
function checkHere(dir: string, isMono: boolean): void {
  const templates = path.join(TEMPLATES, isMono ? 'mono' : 'app');
  const taken = fs
    .readdirSync(templates, { recursive: true, encoding: 'utf8' })
    .filter((relative) => fs.statSync(path.join(templates, relative)).isFile())
    .map(targetOf)
    .filter((target) => !KEPT_IF_THERE.has(target) && fs.existsSync(path.join(dir, target)))
    .sort();
  if (taken.length > 0) {
    throw new DeveloperError('leyyo.cli.new.exists', `${dir} has files of a project already`, {
      dir,
      files: taken.map((f) => f.split(path.sep).join('/')),
      hint: 'leyyo new . makes the project in this folder and never writes over a file that is there.',
      fix: 'Move these files away, or make the project in a new folder: leyyo new <name>.',
    });
  }
}

/**
 * Marks the base package of a new leyyo monorepo stable (leyyo rule `key.1.7`): the keyword and
 * the README line. A base is no driver; a package of another scope is left as it is.
 */
function markStable(dir: string): void {
  const file = path.join(dir, 'package.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  if (!packageStability.isRequired(json) || packageStability.keywordsOf(json).length > 0) {
    return;
  }
  const keywords = (json['keywords'] ?? []) as string[];
  const at = keywords.findIndex((k) => k === 'typescript' || k.startsWith('x-'));
  keywords.splice(at === -1 ? keywords.length : at, 0, 'stable');
  json['keywords'] = keywords;
  fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  packageStability.writeReadme(dir, 'stable');
}

/**
 * Removes what a package.json of a template cannot know: the repository fields without a GitHub
 * organization, the author without a name.
 */
function tidyPackage(file: string, isWithoutGithub: boolean, isWithoutAuthor: boolean): void {
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  if (isWithoutGithub) {
    delete json['homepage'];
    delete json['bugs'];
    delete json['repository'];
  }
  if (isWithoutAuthor) {
    delete json['author'];
  }
  fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}
