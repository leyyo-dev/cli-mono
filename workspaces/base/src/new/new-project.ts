import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeveloperError, Namespace, namespaceTool } from '@leyyo/core';
import { packageNamespace, projectFiles } from '@leyyo/cli-manifest';
import { writeBanners } from '../local/files.ts';
import { HEADER_READER, PLATFORM_PACKAGE, platformPresets } from '../local/platform-presets.ts';
import { packageStability } from '../local/stability.ts';
import type { PlatformEntry } from '@leyyo/platform';
import { nodeShell, type Shell } from '../shell.ts';
import { NewTemplateItems, type NewTemplate } from './new-template.ts';

/** Options of `newProject`. */
export interface NewProjectOptions {
  /**
   * Today's library monorepo `<name>-mono` with its base workspace and the repository tooling of
   * Leyyo, for platform and library authors; without it one application (cli-413).
   */
  readonly isMono?: boolean;
  /**
   * The use case the application starts with instead of `GET /hello` (cli-420; not with
   * `isMono`): `crud`, `scheduler`, `serverless` or `events`, each running end to end with nothing to
   * install or run besides npm.
   */
  readonly template?: NewTemplate;
  /**
   * The container platform the application deploys to (server-34; not with `isMono`): a platform
   * of `platformCatalog` of `@leyyo/platform` that has a preset (`fly`, `heroku`, `railway`,
   * `render`). `src/main.ts` imports its preset, `@leyyo/platform` joins the dependencies and the
   * README says what the deployment still sets (`CALLER_IP_TRUSTED_PROXIES`). It goes with every
   * template whose application runs on the package the platform runs (`@leyyo/server-node`), so
   * not with `serverless`.
   */
  readonly platform?: string;
  /** The npm scope of the packages (`@acme`); none by default. */
  readonly scope?: string;
  /** The GitHub organization of the repository; none by default (no repository fields). */
  readonly github?: string;
  /** One sentence for the package.json files and the READMEs. */
  readonly description?: string;
  /**
   * The FQN prefix, written in `src/leyyo/namespace.ts`; by default it is derived from the package
   * name (`namespaceTool.derive` of `@leyyo/core`, common-220) and locked in package.json.
   */
  readonly fqn?: string;
  /** The author; `git config user.name` by default. */
  readonly author?: string;
  /** The range of `@leyyo/core`; the registry's latest version by default. */
  readonly core?: string;
  /** Runs `git init` and sets the hooks folder (`.githooks`); `true` by default. */
  readonly isGitInit?: boolean;
  /**
   * Runs `npm install` in the new project, after `git init` so its `prepare` script sets the
   * hooks and runs `leyyo extract`; `true` by default, as `nest new` installs (nvl-1038).
   */
  readonly isInstall?: boolean;
  /** Writes the README banners of a monorepo; `true` by default. */
  readonly isBanner?: boolean;
  /** Writes nothing in the target folder; `files` names what it would write. */
  readonly isDryRun?: boolean;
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
 * the range used when the registry cannot be asked: for `@leyyo/core` the first version with
 * `BaseAttach`, which `src/leyyo/attach.ts` extends.
 */
const VERSIONED: Readonly<Record<string, readonly [string, string]>> = {
  __V_CORE__: ['@leyyo/core', '^2.0.316'],
  __V_APP_WEB__: ['@leyyo/app-web', '^2.0.9'],
  __V_COMMON_HTTP__: ['@leyyo/common-http', '^2.0.0'],
  __V_SECURITY__: ['@leyyo/security', '^2.0.0'],
  __V_SERVER__: ['@leyyo/server', '^2.0.112'],
  __V_SERVER_NODE__: ['@leyyo/server-node', '^2.0.0'],
  __V_BUILD__: ['@leyyo/build', '^2.0.0'],
  __V_CLI_ESLINT__: ['@leyyo/cli-eslint', '^2.0.68'],
  __V_CLI_TS__: ['@leyyo/cli-ts', '^2.0.47'],
  __V_CLI_RUNNER__: ['@leyyo/cli-runner', '^2.0.0'],
  __V_TEST__: ['@leyyo/test', '^2.0.46'],
};
/** The placeholders of the monorepo templates, older names of the same versions. */
const MONO_ALIASES: Readonly<Record<string, string>> = {
  __CORE__: '__V_CORE__',
  __BUILD__: '__V_BUILD__',
  __RUNNER__: '__V_CLI_RUNNER__',
  __ESLINT__: '__V_CLI_ESLINT__',
  __TS__: '__V_CLI_TS__',
};
const TEMPLATES = fileURLToPath(new URL('../assets/templates', import.meta.url));

/**
 * What a template of `leyyo new --template` changes in the application template: its files in
 * `src/assets/templates/kinds/<template>/` are written over it (the same target wins), and these.
 */
interface TemplateSpec {
  /** The packages it adds to `dependencies`, with the range used when the registry cannot be asked. */
  readonly packages: Readonly<Record<string, string>>;
  /** The dependencies of the application template it leaves out. */
  readonly droppedPackages?: readonly string[];
  /** The files of the application template it leaves out, as their targets. */
  readonly droppedFiles?: readonly string[];
  /** The scripts of the application template it leaves out. */
  readonly droppedScripts?: readonly string[];
  /** The lines it adds to `.gitignore`. */
  readonly ignored?: readonly string[];
  /** The values of the placeholders of `AGENTS.md` it sets otherwise. */
  readonly values?: Readonly<Record<string, string>>;
}

/**
 * The range of `@leyyo/platform` used when the registry cannot be asked: the first version whose
 * start check gives `leyyo.platform.proxy.untrusted` and `leyyo.platform.preset.unread`.
 */
const PLATFORM_RANGE = '^0.1.1';

/** The range of `@leyyo/caller-ip` used when the registry cannot be asked. */
const HEADER_READER_RANGE = '^2.0.18';

const HELLO = ['src/hello.controller.ts', 'test/hello.test.ts'];
const TEMPLATE_SPECS: Readonly<Record<NewTemplate, TemplateSpec>> = {
  crud: {
    packages: {
      '@leyyo/entity': '^2.0.121',
      '@leyyo/entity-http': '^2.0.71',
      '@leyyo/entity-types': '^2.0.32',
      '@leyyo/record': '^0.1.10',
      '@leyyo/record-sql': '^0.1.4',
      '@leyyo/record-sqlite': '^0.1.0',
      '@leyyo/sql': '^2.0.48',
      '@leyyo/sql-sqlite': '^2.0.31',
    },
    droppedFiles: HELLO,
    ignored: ['# The SQLite files of this machine', '*.db', '*.db-journal'],
  },
  scheduler: {
    packages: { '@leyyo/scheduler': '^2.0.73', '@leyyo/scheduler-croner': '^2.0.24' },
    droppedFiles: HELLO,
  },
  events: {
    packages: {
      '@leyyo/broker': '^2.0.89',
      '@leyyo/broker-nats': '^2.0.39',
      '@leyyo/cache': '^2.0.41',
      '@leyyo/util-retry': '^2.0.13',
    },
    droppedFiles: HELLO,
  },
  serverless: {
    packages: { '@leyyo/server-aws': '^2.0.33' },
    droppedPackages: ['@leyyo/app-web', '@leyyo/server-node'],
    droppedFiles: ['src/main.ts'],
    droppedScripts: ['dev', 'prestart', 'start'],
    values: {
      __ENTRY__: 'src/handler.ts',
      // A function is loaded at every cold start, so its files are kept small.
      __BUILD_FLAGS__: ' --minify',
      __RUN_DEV__:
        '- The function is `handler` of `src/handler.ts`, for AWS Lambda (`@leyyo/server-aws`); it\n' +
        '  serves the same routes a server would. `npm install`, `npm test` and `npm run build` keep\n' +
        '  `src/assets/leyyo/types.json` up to date (`leyyo extract`).',
      __RUN_BUILT__:
        '`npm run build`: the function in `dist/`, its handler `dist/handler.handler`.',
    },
  },
};

/** The placeholders of `AGENTS.md` of an application without a template. */
const APP_VALUES: Readonly<Record<string, string>> = {
  __BUILD_FLAGS__: '',
  __ENTRY__: 'src/main.ts',
  __RUN_DEV__:
    '- `npm run dev`: starts `src/main.ts` on port 8040 (`SERVER_PORT` or `PORT`, read by the server),\n' +
    '  restarts on every change, and keeps `src/assets/leyyo/types.json` up\n' +
    '  to date (`leyyo extract`).',
  __RUN_BUILT__:
    '`npm run build`, then `npm start`: the built application from `dist/`; `npm start` builds only\n' +
    '  when there is no `dist/main.js`, so build again after a change.',
};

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
 * `bikerental`). The quick fix of `@leyyo/cli-ts` that adds `src/leyyo/namespace.ts` proposes it.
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
   * `src/leyyo/namespace.ts`), with `values` filled in (`__V_CORE__`, `__NAMESPACE_ARG__`, ...).
   * @throws {DeveloperError} `leyyo.cli.new.no-template` for a file the template lacks.
   */
  fileOf(target: string, values: Readonly<Record<string, string>>): string;
}

class AppTemplatesImpl implements AppTemplates {
  versions(shell: Shell, cwd: string, keys?: readonly string[]): Record<string, string> {
    return rangesOf(
      shell,
      cwd,
      Object.entries(VERSIONED).filter(([key]) => keys?.includes(key) ?? true),
    );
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
        fix: 'Name a file of that template (tsconfig.json, vitest.config.ts, src/leyyo/namespace.ts, ...).',
      });
    }
    // The values of a plain application first: no placeholder of them is left in the file.
    return fill(fs.readFileSync(path.join(templates, source), 'utf8'), target, {
      ...APP_VALUES,
      ...values,
    });
  }
}

/**
 * The ranges of packages by their keys: the registry's latest of each in one ask, else the
 * fallback range.
 */
function rangesOf(
  shell: Shell,
  cwd: string,
  wanted: readonly (readonly [string, readonly [string, string]])[],
): Record<string, string> {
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
 * `parent` itself, named after the folder, next to the files there (cli-697). With `template`
 * the application starts with a use case instead of `GET /hello` (cli-420): its files in
 * `src/assets/templates/kinds/<template>/` written over the application template, its packages
 * added at the registry's latest versions. With `platform` (server-34) `src/main.ts` imports the
 * preset of the platform (`@leyyo/platform/fly`), `@leyyo/platform` joins the dependencies and the
 * README gets a section on `CALLER_IP_TRUSTED_PROXIES`, with or without a template.
 * @throws {DeveloperError} `leyyo.cli.new.invalid-name` (not kebab-case), `leyyo.cli.new.exists`,
 * `leyyo.cli.new.invalid-option` (a scope, a GitHub organization, an FQN, a template or a platform
 * that is not valid, a template or a platform with `isMono`, a platform with a template that
 * starts no server),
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
  const template = options.template;
  if (
    template !== undefined &&
    (isMono || !(NewTemplateItems as readonly string[]).includes(template))
  ) {
    throw new DeveloperError(
      'leyyo.cli.new.invalid-option',
      `--template is not valid: "${template}"`,
      {
        option: 'template',
        value: template,
        templates: NewTemplateItems,
        hint: isMono
          ? 'A template starts an application with a use case; a monorepo has none.'
          : 'A template names the use case the new application starts with.',
        fix: isMono
          ? 'Leave out --mono or --template.'
          : `Give one of ${NewTemplateItems.join(', ')}, e.g. --template=crud.`,
      },
    );
  }
  const templateSpec: TemplateSpec | undefined =
    template === undefined ? undefined : TEMPLATE_SPECS[template];
  const platform =
    options.platform === undefined
      ? undefined
      : platformOf(options.platform, isMono, template, templateSpec);
  // The platform adds its package and the reader of its header to what the template changes; its
  // imports, the module that adds the reader and the README section are written once the files
  // are there.
  const spec: TemplateSpec | undefined =
    platform === undefined
      ? templateSpec
      : {
          ...templateSpec,
          packages: {
            ...templateSpec?.packages,
            [PLATFORM_PACKAGE]: PLATFORM_RANGE,
            // The only reader of the header the preset names (cli-925).
            [HEADER_READER]: HEADER_READER_RANGE,
          },
        };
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
  const sources = sourcesOf(isMono, template);
  if (isHere) {
    checkHere(dir, sources);
  } else if (fs.existsSync(dir)) {
    throw new DeveloperError('leyyo.cli.new.exists', `${dir} exists already`, {
      dir,
      hint: 'leyyo new creates a fresh folder and never writes over an existing one.',
      fix: `Pick another name, run it in another folder, or move ${dir} away first.`,
    });
  }
  const shell = options.shell ?? nodeShell;
  if (options.isDryRun === true) {
    return dryRun(dir, name ?? '', isHere ? trimmed : undefined, options);
  }
  const packageName = options.scope === undefined ? base : `${options.scope}/${base}`;
  const fqn = options.fqn ?? namespaceTool.derive(packageName);
  const values: Record<string, string> = {
    // Before the other names: without a scope `__SCOPE__/__NAME__` is the name alone.
    '__SCOPE__/': options.scope === undefined ? '' : `${options.scope}/`,
    __PACKAGE__: packageName,
    __NAME__: base,
    // Only the tests of a leyyo project are numbered; the id is the name without dashes.
    __TEST_ID__: options.scope === '@leyyo' ? `[${base.replaceAll('-', '')}-t1] ` : '',
    __GITHUB__: options.github ?? '',
    __DESCRIPTION__:
      options.description ??
      (isMono ? `The ${base.replaceAll('-', ' ')} packages` : `${base}, a Leyyo application`),
    __AUTHOR__: options.author ?? ask(shell, 'git', ['config', 'user.name'], parent),
    __FQN__: fqn,
    __NAMESPACE_ARG__: options.fqn === undefined ? '' : `'${options.fqn}'`,
    ...APP_VALUES,
    ...spec?.values,
  };
  const wanted = Object.keys(VERSIONED).filter(
    (key) =>
      !(key === '__V_CORE__' && options.core !== undefined) &&
      (!isMono || Object.values(MONO_ALIASES).includes(key)),
  );
  const dropped = new Set(spec?.droppedPackages ?? []);
  const asked = rangesOf(shell, parent, [
    ...Object.entries(VERSIONED).filter(
      ([key, [pkg]]) => wanted.includes(key) && !dropped.has(pkg),
    ),
    ...Object.entries(spec?.packages ?? {}).map(
      ([pkg, fallback]) => [pkg, [pkg, fallback]] as const,
    ),
  ]);
  for (const [key, [, fallback]] of Object.entries(VERSIONED)) {
    values[key] =
      key === '__V_CORE__' && options.core !== undefined ? options.core : (asked[key] ?? fallback);
  }
  for (const [alias, key] of Object.entries(MONO_ALIASES)) {
    values[alias] = values[key] ?? '';
  }
  const files: string[] = [];
  for (const [target, source] of sources) {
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
  if (spec !== undefined) {
    applyTemplate(dir, spec, asked);
  }
  if (platform !== undefined) {
    const main = path.join(dir, 'src', 'main.ts');
    fs.writeFileSync(main, platformPresets.withImport(fs.readFileSync(main, 'utf8'), platform));
    const reader = platformPresets.readerFile(platform);
    fs.writeFileSync(path.join(dir, reader.file), reader.text);
    const readme = path.join(dir, 'README.md');
    fs.writeFileSync(
      readme,
      `${fs.readFileSync(readme, 'utf8').trimEnd()}\n\n${platformPresets.readmeOf(platform)}`,
    );
  }
  if (!isMono && options.fqn === undefined) {
    // The derived namespace is locked from the start (common-220): a later rename of the
    // package fails the build instead of changing every FQN silently.
    packageNamespace.writeLock(dir, { prefix: fqn, derivedFrom: packageName });
  }
  // A monorepo's hook guards the versions; an application's checks the files of `leyyo extract`.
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
  const isInstall = options.isInstall !== false;
  if (isInstall) {
    shell.run('npm', ['install'], dir);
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
        ]
      : [
          `cd ${folder}`,
          'npm install',
          ...(template === undefined ? APP_NEXT : TEMPLATE_NEXT[template]),
        ]
    ).filter(
      (step) => !(isHere && step.startsWith('cd ')) && !(isInstall && step === 'npm install'),
    ),
  };
}

/**
 * `leyyo new --dry-run`: the project made in a temporary folder, without git and npm, so the
 * files named are the ones a real run writes; a file a real run keeps (`KEPT_IF_THERE`) is left out.
 */
function dryRun(
  dir: string,
  name: string,
  hereName: string | undefined,
  options: NewProjectOptions,
): NewProjectResult {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-new-'));
  try {
    const { files } = newProject(temp, hereName ?? name, {
      ...options,
      isDryRun: false,
      isGitInit: false,
      isInstall: false,
    });
    const isKept = (file: string): boolean =>
      hereName !== undefined && KEPT_IF_THERE.has(file) && fs.existsSync(path.join(dir, file));
    return { dir, files: files.filter((f) => !isKept(f)), next: [] };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

/**
 * The entry of the platform of `leyyo new --platform` in the catalog of `@leyyo/platform`.
 * @throws {DeveloperError} `leyyo.cli.new.invalid-option` for a platform without a preset in the
 * catalog (the message lists those with one), with `isMono`, or with a template whose application
 * does not run on the package the platform runs (`serverless`: a function, no `src/main.ts`).
 */
function platformOf(
  id: string,
  isMono: boolean,
  template: NewTemplate | undefined,
  spec: TemplateSpec | undefined,
): PlatformEntry {
  const platforms = platformPresets.ids();
  const entry = platformPresets.find(id);
  const isOther =
    entry?.packageName !== undefined && (spec?.droppedPackages ?? []).includes(entry.packageName);
  if (entry !== undefined && !isMono && !isOther) {
    return entry;
  }
  const reason =
    entry === undefined
      ? {
          hint: 'A platform names the container platform the new application deploys to; only the platforms of platformCatalog (@leyyo/platform) with a preset can be named.',
          fix: `Give one of ${platforms.join(', ')}, e.g. --platform=${platforms[0] ?? ''}.`,
        }
      : isMono
        ? {
            hint: 'A platform preset is imported by an application where it starts; a monorepo has no application.',
            fix: 'Leave out --mono or --platform.',
          }
        : {
            hint: `${entry.name} runs an application of ${entry.packageName ?? ''} in a container; the template ${template ?? ''} writes none (it leaves that package out), so there is no entry module to import the preset.`,
            fix: 'Leave out --platform, or pick a template that starts a server (none, crud, scheduler, events).',
          };
  throw new DeveloperError('leyyo.cli.new.invalid-option', `--platform is not valid: "${id}"`, {
    option: 'platform',
    value: id,
    platforms,
    ...(template === undefined ? {} : { template }),
    ...reason,
  });
}

/** What a new application without a template does next, after `npm install`. */
const APP_NEXT = ['npm run dev', 'curl http://localhost:8040/hello'];
/** What a new application of a template does next, after `npm install`. */
const TEMPLATE_NEXT: Readonly<Record<NewTemplate, readonly string[]>> = {
  crud: ['npm run dev', 'curl http://localhost:8040/notes'],
  scheduler: ['npm run dev', 'curl -X POST http://localhost:8040/reports/run'],
  serverless: ['npm test', 'npm run build (the handler: dist/handler.handler)'],
  events: [
    'docker start ly-nats (the NATS server of .env, BROKER_NATS_SERVERS)',
    'npm run dev',
    'curl -X POST http://localhost:8040/orders -H "Content-Type: application/json" -d \'{"product":"bike","quantity":2}\'',
    'curl http://localhost:8040/receipts',
  ],
};

/**
 * The files `leyyo new` writes, as their targets (`.gitignore`) with their template files: the
 * monorepo template, or the application template with the files of the template written over it
 * and those it leaves out left out.
 */
function sourcesOf(isMono: boolean, template: NewTemplate | undefined): Map<string, string> {
  const sources = new Map<string, string>();
  const read = (folder: string): void => {
    for (const relative of fs.readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
      const source = path.join(folder, relative);
      if (fs.statSync(source).isFile()) {
        sources.set(targetOf(relative), source);
      }
    }
  };
  read(path.join(TEMPLATES, isMono ? 'mono' : 'app'));
  if (isMono) {
    for (const [file, source] of projectFiles.templates('workspaces/base')) {
      sources.set(file.split('/').join(path.sep), source);
    }
  }
  if (template !== undefined) {
    for (const file of TEMPLATE_SPECS[template].droppedFiles ?? []) {
      sources.delete(file.split('/').join(path.sep));
    }
    read(path.join(TEMPLATES, 'kinds', template));
  }
  return new Map([...sources].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * Applies a template to the package.json and the `.gitignore` written from the application
 * template: its packages at the ranges asked (`ranges` by package name), the packages and scripts
 * it leaves out, the lines it ignores.
 */
function applyTemplate(
  dir: string,
  spec: TemplateSpec,
  ranges: Readonly<Record<string, string>>,
): void {
  const file = path.join(dir, 'package.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    dependencies: Record<string, string>;
    scripts: Record<string, string>;
  };
  const droppedPackages = new Set(spec.droppedPackages ?? []);
  json.dependencies = Object.fromEntries<string>(
    [
      ...Object.entries(json.dependencies).filter(([pkg]) => !droppedPackages.has(pkg)),
      ...Object.entries(spec.packages).map(([pkg, fallback]): [string, string] => [
        pkg,
        ranges[pkg] ?? fallback,
      ]),
    ].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const droppedScripts = new Set(spec.droppedScripts ?? []);
  json.scripts = Object.fromEntries(
    Object.entries(json.scripts).filter(([script]) => !droppedScripts.has(script)),
  );
  fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  if (spec.ignored !== undefined) {
    const ignore = path.join(dir, '.gitignore');
    fs.writeFileSync(
      ignore,
      `${fs.readFileSync(ignore, 'utf8').trimEnd()}\n${spec.ignored.join('\n')}\n`,
    );
  }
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
function checkHere(dir: string, sources: ReadonlyMap<string, string>): void {
  const taken = [...sources.keys()]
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
