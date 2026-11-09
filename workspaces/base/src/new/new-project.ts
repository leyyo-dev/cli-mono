import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineFqnScope, DeveloperError } from '@leyyo/core';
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
/** Used when the registry cannot be asked for the latest `@leyyo/core`. */
const FALLBACK_CORE = '^4.1.44';
/** Used when the registry cannot be asked for the latest `@leyyo/build`. */
const FALLBACK_BUILD = '^4.1.14';
const TEMPLATES = fileURLToPath(new URL('../assets/templates/mono', import.meta.url));

/** The path a template is written to: `dot-gitignore.tpl` → `.gitignore`. */
function targetOf(relative: string): string {
  return relative
    .replace(/\.tpl$/, '')
    .split(path.sep)
    .map((part) => part.replace(/^dot-/, '.'))
    .join(path.sep);
}

/** The FQN prefix of a name: `leyyo.sales`; dashes are dropped when the FQN refuses them. */
function fqnOf(scope: string, name: string): string {
  const head = scope.replace(/^@/, '').replaceAll('-', '');
  try {
    return defineFqnScope(`${head}.${name}`).prefix;
  } catch {
    return `${head}.${name.replaceAll('-', '')}`;
  }
}

function ask(shell: Shell, command: string, args: readonly string[], cwd: string): string {
  try {
    return shell.capture(command, args, cwd);
  } catch {
    return '';
  }
}

/**
 * Creates a Leyyo monorepo `<name>-mono` in `parent` from the templates of the CLI: the root
 * (package.json, tsconfig, ESLint, Prettier, Vitest, knip, the commit hook) and the base
 * workspace `workspaces/base` (`<scope>/<name>`); then `git init` and the README banners.
 * @throws {DeveloperError} `leyyo.cli.new.invalid-name` (not kebab-case), `leyyo.cli.new.exists`.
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
  const values: Readonly<Record<string, string>> = {
    __SCOPE__: scope,
    __NAME__: base,
    __GITHUB__: options.github ?? 'leyyonet',
    __DESCRIPTION__: options.description ?? `The ${base.replaceAll('-', ' ')} packages of Leyyo`,
    __AUTHOR__: options.author ?? ask(shell, 'git', ['config', 'user.name'], parent),
    __FQN__: fqn,
    __CORE__: options.core ?? (/^\d+\.\d+\.\d+/.test(latest) ? `^${latest}` : FALLBACK_CORE),
    __BUILD__: /^\d+\.\d+\.\d+/.test(latestBuild) ? `^${latestBuild}` : FALLBACK_BUILD,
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
      content = content.replaceAll(key, value);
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
