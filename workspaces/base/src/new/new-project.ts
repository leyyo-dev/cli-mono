import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineNamespace, DeveloperError } from '@leyyo/core';
import { writeBanners } from '../local/files.ts';
import { nodeShell, type Shell } from '../shell.ts';

/** Options of `newProject`. */
export interface NewProjectOptions {
  /** The npm scope of the packages; `@leyyo` by default. */
  readonly scope?: string;
  /** The GitHub organization of the repository; `leyyonet` by default. */
  readonly github?: string;
  /** One sentence for the package.json files and the READMEs. */
  readonly description?: string;
  /** The FQN prefix of the base package; `<scope>.<name>` by default (`leyyo.sales`). */
  readonly fqn?: string;
  /** The author; `git config user.name` by default. */
  readonly author?: string;
  /** The range of `@leyyo/core`; the registry's latest version by default. */
  readonly core?: string;
  /** Runs `git init` and sets the hooks folder; `true` by default. */
  readonly isGitInit?: boolean;
  /** Writes the README banners; `true` by default. */
  readonly isBanner?: boolean;
  readonly shell?: Shell;
}

/** What `newProject` made. */
export interface NewProjectResult {
  /** The folder of the new monorepo. */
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
/** Used when the registry cannot be asked for the latest `@leyyo/core`. */
const FALLBACK_CORE = '^4.1.44';
/** Used when the registry cannot be asked for the latest `@leyyo/build`. */
const FALLBACK_BUILD = '^4.1.14';
/** The range of `@leyyo/cli-eslint` when the registry cannot be asked: the first with its rules. */
const FALLBACK_ESLINT = '^2.0.21';
const TEMPLATES = fileURLToPath(new URL('../assets/templates/mono', import.meta.url));

/** The path a template is written to: `dot-gitignore.tpl` → `.gitignore`. */
function targetOf(relative: string): string {
  return relative
    .replace(/\.tpl$/, '')
    .split(path.sep)
    .map((part) => part.replace(/^dot-/, '.'))
    .join(path.sep);
}

/**
 * The FQN prefix `leyyo new` gives a package, from its name: `@velo/orders` → `velo.orders`, a
 * name without a scope under `@leyyo` (`orders` → `leyyo.orders`), as `leyyo new` defaults the
 * scope. The quick fix of `@leyyo/cli-ts` that adds `src/namespace.ts` proposes it.
 */
export function defaultFqnPrefix(packageName: string): string {
  const [scope, name] = packageName.startsWith('@')
    ? [
        packageName.slice(0, packageName.indexOf('/')),
        packageName.slice(packageName.indexOf('/') + 1),
      ]
    : ['@leyyo', packageName];
  return fqnOf(scope, name);
}

/** The FQN prefix of a name: `leyyo.sales`; dashes are dropped when the FQN refuses them. */
function fqnOf(scope: string, name: string): string {
  const head = scope.replace(/^@/, '').replaceAll('-', '');
  try {
    return defineNamespace(`${head}.${name}`).prefix;
  } catch {
    return `${head}.${name.replaceAll('-', '')}`;
  }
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
function checkOption(
  option: string,
  value: string | undefined,
  pattern: RegExp,
  fix: string,
): void {
  if (value !== undefined && !pattern.test(value)) {
    throw new DeveloperError(
      'leyyo.cli.new.invalid-option',
      `--${option} is not valid: "${value}"`,
      {
        option,
        value,
        hint: `--${option} is written into the package names and the code of the new project as it is; only the characters of its rule are safe there.`,
        fix,
      },
    );
  }
}

/** How long `leyyo new` waits for an answer of the registry or git; a fallback is used then. */
const ASK_TIMEOUT_MS = 10_000;

function ask(shell: Shell, command: string, args: readonly string[], cwd: string): string {
  try {
    return shell.capture(command, args, cwd, ASK_TIMEOUT_MS);
  } catch {
    return '';
  }
}

/**
 * Creates a Leyyo monorepo `<name>-mono` in `parent` from the templates of the CLI: the root
 * (package.json, tsconfig, ESLint, Prettier, Vitest, knip, the commit hook) and the base
 * workspace `workspaces/base` (`<scope>/<name>`); then `git init` and the README banners.
 * @throws {DeveloperError} `leyyo.cli.new.invalid-name` (not kebab-case), `leyyo.cli.new.exists`,
 * `leyyo.cli.new.invalid-option` (a scope, a GitHub organization or an FQN that is not valid).
 */
export function newProject(
  parent: string,
  name: string | undefined,
  options: NewProjectOptions = {},
): NewProjectResult {
  const base = (name ?? '').trim().replace(/-mono$/, '');
  if (!NAME.test(base)) {
    throw new DeveloperError(
      'leyyo.cli.new.invalid-name',
      `A project name is kebab-case, e.g. leyyo new sales: "${name ?? ''}"`,
      {
        name,
        hint: 'The name becomes the folder <name>-mono and the package <scope>/<name>; both are kebab-case.',
        fix: 'Use lowercase words and digits joined by dashes, starting with a letter: leyyo new sales-orders.',
      },
    );
  }
  checkOption(
    'scope',
    options.scope,
    SCOPE,
    'Give an npm scope: @ and lowercase letters, digits, dashes, dots or underscores, e.g. --scope=@acme.',
  );
  checkOption(
    'github',
    options.github,
    GITHUB,
    'Give a GitHub organization: letters, digits and single dashes, at most 39 characters, e.g. --github=acme-labs.',
  );
  if (options.fqn !== undefined) {
    try {
      defineNamespace(options.fqn);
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
  const dir = path.join(path.resolve(parent), `${base}-mono`);
  if (fs.existsSync(dir)) {
    throw new DeveloperError('leyyo.cli.new.exists', `${dir} exists already`, {
      dir,
      hint: 'leyyo new creates a fresh folder and never writes over an existing one.',
      fix: `Pick another name, run it in another folder, or move ${dir} away first.`,
    });
  }
  const shell = options.shell ?? nodeShell;
  const scope = options.scope ?? '@leyyo';
  const fqn = options.fqn ?? fqnOf(scope, base);
  const latest =
    options.core === undefined ? ask(shell, 'npm', ['view', '@leyyo/core', 'version'], parent) : '';
  const latestBuild = ask(shell, 'npm', ['view', '@leyyo/build', 'version'], parent);
  const latestEslint = ask(shell, 'npm', ['view', '@leyyo/cli-eslint', 'version'], parent);
  const values: Readonly<Record<string, string>> = {
    __SCOPE__: scope,
    __NAME__: base,
    __GITHUB__: options.github ?? 'leyyonet',
    __DESCRIPTION__: options.description ?? `The ${base.replaceAll('-', ' ')} packages of Leyyo`,
    __AUTHOR__: options.author ?? ask(shell, 'git', ['config', 'user.name'], parent),
    __FQN__: fqn,
    __CORE__: options.core ?? (/^\d+\.\d+\.\d+/.test(latest) ? `^${latest}` : FALLBACK_CORE),
    __BUILD__: /^\d+\.\d+\.\d+/.test(latestBuild) ? `^${latestBuild}` : FALLBACK_BUILD,
    __ESLINT__: /^\d+\.\d+\.\d+/.test(latestEslint) ? `^${latestEslint}` : FALLBACK_ESLINT,
  };
  const files: string[] = [];
  for (const relative of fs.readdirSync(TEMPLATES, { recursive: true, encoding: 'utf8' }).sort()) {
    const source = path.join(TEMPLATES, relative);
    if (!fs.statSync(source).isFile()) {
      continue;
    }
    const target = targetOf(relative);
    let content = fs.readFileSync(source, 'utf8');
    for (const [key, value] of Object.entries(values)) {
      content = content.replaceAll(key, valueFor(target, value));
    }
    fs.mkdirSync(path.dirname(path.join(dir, target)), { recursive: true });
    fs.writeFileSync(path.join(dir, target), content);
    files.push(target.split(path.sep).join('/'));
  }
  fs.chmodSync(path.join(dir, '.githooks', 'pre-commit'), 0o755);
  if (options.isGitInit !== false) {
    shell.run('git', ['init', '-b', 'main'], dir);
    shell.run('git', ['config', 'core.hooksPath', '.githooks'], dir);
  }
  if (options.isBanner !== false) {
    writeBanners(dir);
  }
  return {
    dir,
    files,
    next: [
      `cd ${base}-mono`,
      'npm install',
      'npm run check',
      `leyyo commit "${base}-mono: the first commit"`,
      `leyyo g fqn ${fqn} -w base (before the first leyyo g of a kind with an FQN)`,
    ],
  };
}
