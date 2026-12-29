import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  baggageCount,
  crossProblems,
  decoratorProblems,
  dependencyFile,
  dependencyManifests,
  type ExtractedFile,
  fieldReview,
  fillTypes,
  installedDir,
  isolatedProblems,
  jsonFile,
  type Manifest,
  MANIFEST_FILE,
  manifestProblems,
  manifestRef,
  manifestSummaries,
  packageExtract,
  packageJson,
  packageReading,
  packageTypes,
  projectFiles,
  projectLayout,
  projectWorkspaces,
  PROPAGATION_DEFAULT_MAX_BYTES,
  readManifest,
  SUMMARY_FILE,
  type UnreadableFile,
} from '@leyyo/cli-manifest';
import { checkConvert } from '../convert/convert-check.ts';
import { buildScript } from './build-script.ts';
import { cliAge } from './cli-age.ts';
import { ENTRY_FILE, entryImports, HOST_PACKAGES } from './entry-imports.ts';
import { writeBanner } from './files.ts';
import { HOOK_FILE, isHookCurrent, writeHook } from './hook.ts';
import { injectCycles } from './inject-cycles.ts';
import { unservedControllers } from './unserved-controllers.ts';
import { memberOnlyClasses } from './member-only-classes.ts';
import { readmeGuarantees } from './readme-guarantees.ts';
import {
  HEADER_READER,
  PLATFORM_PACKAGE,
  platformPresets,
  TRUSTED_PROXIES,
} from './platform-presets.ts';
import { packageRuntime } from './runtime.ts';
import { packageStability } from './stability.ts';
import { staticProject } from './static-project.ts';
import { transportExceptions, type TransportExceptionEntry } from './transport-exceptions.ts';

/** A rule a project breaks, found by `doctor`. */
export interface DoctorProblem {
  /** The rule it breaks: `cli.3.2`, `g:npm.5.5`... */
  readonly rule: string;
  /** The file or folder, relative to the root. */
  readonly file: string;
  readonly message: string;
  /** Whether `doctor` can fix it (`--fix`). */
  readonly isFixable: boolean;
  /** A recommendation (the size of a class, a written type): reported, never failing `doctor`. */
  readonly isWarning?: true;
}

/** What `doctor` found and, with `isFix`, fixed. */
export interface DoctorResult {
  /** The problems that remain. */
  readonly problems: readonly DoctorProblem[];
  /** The problems it fixed. */
  readonly fixed: readonly DoctorProblem[];
  /**
   * The exceptions of the transport policy written in the project (`transportExceptions`):
   * listed, never failing; missing when there are none.
   */
  readonly transportExceptions?: readonly TransportExceptionEntry[];
}

/** The environment variables `doctor` reads, by name. */
type DoctorEnv = Readonly<Record<string, string | undefined>>;

/** Options of `doctor`. */
export interface DoctorOptions {
  /** Fixes what it can (`--fix`). */
  readonly isFix?: boolean;
  /**
   * The variables that show the platform the run is on (`FLY_APP_NAME`, ...) and
   * `CALLER_IP_TRUSTED_PROXIES`; `process.env` by default.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

interface Finding extends DoctorProblem {
  readonly fix?: () => void;
}

type Json = Record<string, unknown>;

/** A field that should be text: the text, or `undefined` for anything else. */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

const TEMPLATES = fileURLToPath(new URL('../assets/templates/mono', import.meta.url));
const LANGUAGES = ['typescript', 'javascript', 'angular', '.net', 'devops', 'other'];
/** Scripts the CLI replaced (`cli.3.2`). */
const FORBIDDEN = [
  'x:build',
  'x:assets',
  'x:banner',
  'x:prepublish',
  'publish:npm',
  'publish:verdaccio',
  'version:bump',
];
const GITIGNORE = ['.claude/', '.TODO.md', '/_backup/', 'coverage/'];
/** A static website of leyyo (`key.1.1`): built by Astro, no tests, so no `coverage/`. */
const SITE = 'x-site';
/** The scripts of an `x-site` (user, 2026-11-18). */
const SITE_SCRIPTS: Record<string, string> = {
  dev: 'astro dev',
  build: 'astro build',
  preview: 'astro preview',
  format: 'prettier --check .',
  'format:fix': 'prettier --write .',
  check: 'npm run x:type && npm run format && npm run build',
  fix: 'npm run format:fix',
  clean: 'rimraf dist',
  'x:type': 'astro check',
  prepare: 'git config core.hooksPath .githooks || exit 0',
};

/** The scripts of the templates of `leyyo new`: the root's and a workspace's. */
function canonicalScripts(): { root: Record<string, string>; workspace: Record<string, string> } {
  const read = (file: string): Record<string, string> =>
    (jsonFile.read(path.join(TEMPLATES, file))?.['scripts'] ?? {}) as Record<string, string>;
  return { root: read('package.json.tpl'), workspace: read('workspaces/base/package.json.tpl') };
}

/** The GitHub URL of the repository of a package.json (`https://github.com/org/repo`). */
function githubOf(json: Json | undefined): string | undefined {
  const url = (json?.['repository'] as Json | undefined)?.['url'];
  return typeof url === 'string'
    ? /github\.com[/:]([^/]+\/[^/.]+)/.exec(url)?.[1]?.replace(/^/, 'https://github.com/')
    : undefined;
}

/** Whether a build script is `leyyo build`, with steps of the package after it or `--minify`. */
function isOwnBuild(script: string | undefined): boolean {
  return buildScript.isLeyyo(script) && script?.startsWith(buildScript.canonical) === true;
}

/** The checks of one package.json: the root (`folder` empty) or a workspace. */
function checkPackage(
  root: string,
  folder: string,
  isMonorepo: boolean,
  github: string | undefined,
  scripts: Record<string, string>,
): Finding[] {
  const dir = path.join(root, folder);
  const file = path.join(folder, 'package.json');
  const full = path.join(root, file);
  const json = jsonFile.read(full);
  if (json === undefined) {
    const broken = packageJson.problemOf(root, file);
    return [
      {
        rule: 'mon',
        file: broken === undefined ? file : `${file}:${String(broken.line)}`,
        message:
          broken === undefined
            ? 'no package.json'
            : `package.json is not valid JSON at line ${String(broken.line)}, column ${String(broken.column)}: ${broken.reason}`,
        isFixable: false,
      },
    ];
  }
  const found: Finding[] = [];
  const change = (rule: string, message: string, apply: (j: Json) => void): void => {
    found.push({
      rule,
      file,
      message,
      isFixable: true,
      fix: () => {
        const current = jsonFile.read(full) ?? {};
        apply(current);
        jsonFile.write(full, current);
      },
    });
  };
  const isRoot = folder === '';
  const keywords = (json['keywords'] ?? []) as string[];
  const types = keywords.filter((k) => packageTypes.all.includes(k));
  const type = types[0];
  const isChild = isMonorepo && !isRoot;
  if (types.length !== 1) {
    found.push({
      rule: 'g:key.2.2.1',
      file,
      message: `exactly one type keyword is needed, found: ${types.join(', ') || 'none'}`,
      isFixable: false,
    });
  }
  const unknown = keywords.filter(
    (k) => k.startsWith('x-') && k !== 'x-mr-child' && !packageTypes.all.includes(k),
  );
  if (unknown.length > 0) {
    found.push({
      rule: 'g:key.2.5.1',
      file,
      message: `unknown types: ${unknown.join(', ')}`,
      isFixable: false,
    });
  }
  if (isChild && !keywords.includes('x-mr-child')) {
    change('g:key.2.2.2', 'a workspace has the keyword x-mr-child', (j) => {
      j['keywords'] = [...((j['keywords'] ?? []) as string[]), 'x-mr-child'];
    });
  }
  if (!isChild && keywords.includes('x-mr-child')) {
    change('g:key.2.4.2', 'only a workspace has the keyword x-mr-child', (j) => {
      j['keywords'] = ((j['keywords'] ?? []) as string[]).filter((k) => k !== 'x-mr-child');
    });
  }
  if (type === SITE && (isMonorepo || keywords.includes('x-mr-child'))) {
    found.push({
      rule: 'key.1.2',
      file,
      message: 'an x-site is a single project, never a monorepo or a workspace of one',
      isFixable: false,
    });
  }
  if (type === SITE && !keywords.includes('typescript')) {
    found.push({
      rule: 'key.1.3',
      file,
      message: 'the language keyword of an x-site is typescript',
      isFixable: false,
    });
  }
  if (type === SITE && json['files'] !== undefined) {
    change('key.1.2', 'an x-site is never published, so it has no files', (j) => {
      delete j['files'];
    });
  }
  if (keywords.filter((k) => LANGUAGES.includes(k)).length !== 1) {
    found.push({
      rule: 'g:key.3.2.1',
      file,
      message: 'exactly one language keyword is needed',
      isFixable: false,
    });
  }
  if (json['license'] !== 'ISC') {
    change('g:npm.5.5', `the license is ISC, not ${textOf(json['license']) ?? 'missing'}`, (j) => {
      j['license'] = 'ISC';
    });
  }
  if (json['author'] === undefined) {
    found.push({ rule: 'g:npm.5.4', file, message: 'no author', isFixable: false });
  }
  if (github !== undefined) {
    const repository = json['repository'] as Json | undefined;
    const wanted = {
      type: 'git',
      url: `git+${github}.git`,
      ...(isRoot ? {} : { directory: folder }),
    };
    if (repository === undefined || (!isRoot && repository['directory'] !== folder)) {
      change('g:npm.5.1', 'repository is missing or names another folder', (j) => {
        j['repository'] = wanted;
      });
    }
    if (json['bugs'] === undefined) {
      change('g:npm.5.2', 'no bugs', (j) => {
        j['bugs'] = { url: `${github}/issues` };
      });
    }
    if (json['homepage'] === undefined) {
      change('g:npm.5.3', 'no homepage', (j) => {
        j['homepage'] = `${github}#readme`;
      });
    }
  }
  const own = (json['scripts'] ?? {}) as Record<string, string>;
  for (const key of FORBIDDEN.filter((k) => own[k] !== undefined)) {
    change('cli.3.2', `the script ${key} does not exist in leyyo projects`, (j) => {
      j['scripts'] = Object.fromEntries(
        Object.entries(j['scripts'] as Record<string, string>).filter(([k]) => k !== key),
      );
    });
  }
  const isNodeType = type !== undefined && !type.startsWith('x-ng-');
  if (isNodeType || isRoot) {
    for (const [key, value] of Object.entries(scripts)) {
      const build = value === buildScript.canonical ? own[key] : undefined;
      if (build !== undefined) {
        if (!isOwnBuild(build)) {
          const converted = buildScript.convert(build);
          if (converted === build) {
            // A bundler or a flag of tsc: --fix would drop it, and only its author can place it.
            found.push({
              rule: 'cli.3',
              file,
              message: `script build is "${build}": let it start with leyyo build and put its own steps after it`,
              isFixable: false,
            });
          } else {
            change('cli.3', `script build is "${build}"`, (j) => {
              j['scripts'] = { ...(j['scripts'] as Json | undefined), build: converted };
            });
          }
        }
      } else if (own[key] !== value) {
        change(
          'cli.3',
          `script ${key} is ${own[key] === undefined ? 'missing' : `"${own[key]}"`}`,
          (j) => {
            j['scripts'] = {
              ...(j['scripts'] as Record<string, string> | undefined),
              [key]: value,
            };
          },
        );
      }
    }
  }
  // A package of `"type": "module"` builds ES modules already; the extra ESM build of
  // g:npm.5.6.2.20 is for CommonJS packages.
  const isCommonJs = json['type'] !== 'module';
  if (
    type === 'x-js-component' &&
    isCommonJs &&
    !fs.existsSync(path.join(dir, 'tsconfig.esm.json'))
  ) {
    found.push({
      rule: 'cli.3.1',
      file,
      message:
        'a CommonJS x-js-component has a tsconfig.esm.json, which leyyo build compiles too (g:npm.5.6.2.20)',
      isFixable: false,
    });
  }
  // An x-site has no leyyo sources: Astro pages and content, no manifest, no src/assets rule.
  if ((!isRoot || !isMonorepo) && type !== SITE) {
    found.push(...packageReading.keep(dir, () => checkSources(root, folder, json, type)));
  }
  // The banner is a habit of leyyo's own repositories; nobody else is asked for one (cli-1087).
  if (
    isOwn(json) &&
    (!fs.existsSync(path.join(dir, 'README.md')) ||
      !fs.readFileSync(path.join(dir, 'README.md'), 'utf8').includes('<!-- banner:start -->'))
  ) {
    found.push({
      rule: 'g:ban.1.1',
      file: path.join(folder, 'README.md'),
      message: 'no banner; leyyo doctor --fix writes it',
      isFixable: true,
      fix: () => {
        writeBanner(dir);
      },
    });
  }
  found.push(...stabilityFindings(root, folder, json, change));
  found.push(...runtimeFindings(root, folder, json, change));
  found.push(...guaranteeFindings(dir, folder, type));
  return found;
}

/**
 * The guarantee sentences of a README without a test id (common-1598): one warning per README, with
 * the lines, never failing `doctor`. Every package is read, a library, an application and the root
 * of a monorepo alike, since every README is read by people and coding agents; only a site (Astro
 * pages, no leyyo code) is left out. A promise that a test proves names it; a known defect that
 * breaks one goes to `limits.md` instead.
 */
function guaranteeFindings(dir: string, folder: string, type: string | undefined): Finding[] {
  if (type === SITE) {
    return [];
  }
  const found = readmeGuarantees.findIn(dir);
  const first = found[0];
  if (first === undefined) {
    return [];
  }
  const lines = [...new Set(found.map((g) => g.line))];
  return [
    {
      rule: 'leyyo.cli.guarantees',
      file: path.join(folder, `README.md:${String(first.line)}`),
      message: `${String(found.length)} sentence${found.length === 1 ? '' : 's'} promise what the package never, always or once does without a test id (lines ${lines.join(', ')}): name the test that proves each in the sentence, as (<project>-t<n>), or write a known limit into limits.md`,
      isFixable: false,
      isWarning: true,
    },
  ];
}

/**
 * The stability of a published leyyo package (`key.1.7`): exactly one keyword, `stable` or
 * `experimental`, and one README line that says the same; none on a package that is not
 * published. `--fix` writes the keyword when `packageStability.expectedOf` knows it, and the
 * README line from the keyword.
 */
function stabilityFindings(
  root: string,
  folder: string,
  json: Json,
  change: (rule: string, message: string, apply: (j: Json) => void) => void,
): Finding[] {
  const dir = path.join(root, folder);
  const file = path.join(folder, 'package.json');
  const keywords = packageStability.keywordsOf(json);
  if (!packageStability.isRequired(json)) {
    if (keywords.length > 0) {
      change('key.1.7', 'a private package or an application carries no stability keyword', (j) => {
        j['keywords'] = ((j['keywords'] ?? []) as string[]).filter(
          (k) => k !== 'stable' && k !== 'experimental',
        );
      });
    }
    return [];
  }
  const found: Finding[] = [];
  const expected =
    keywords.length === 1 ? undefined : packageStability.expectedOf(dir, folder, json);
  if (keywords.length !== 1) {
    const message = `a published package carries exactly one stability keyword, stable or experimental; found: ${keywords.join(', ') || 'none'}`;
    if (expected === undefined) {
      found.push({
        rule: 'key.1.7',
        file,
        message: `${message} (set it by hand: experimental for a driver, stable otherwise)`,
        isFixable: false,
      });
    } else {
      change('key.1.7', `${message}; --fix sets ${expected}`, (j) => {
        const own = ((j['keywords'] ?? []) as string[]).filter(
          (k) => k !== 'stable' && k !== 'experimental',
        );
        // After the plain keywords, before the language and the types (rdm.2.2 groups them so).
        const at = own.findIndex((k) => LANGUAGES.includes(k) || k.startsWith('x-'));
        own.splice(at === -1 ? own.length : at, 0, expected);
        j['keywords'] = own;
      });
    }
  }
  const target = keywords.length === 1 ? keywords[0] : expected;
  const stated = packageStability.readmeOf(dir);
  if (target !== undefined && (stated.length !== 1 || stated[0] !== target)) {
    found.push({
      rule: 'key.1.7',
      file: path.join(folder, 'README.md'),
      message: `the README says the stability in one line under the keyword lines: "${packageStability.lineOf(target)}"; found: ${stated.join(', ') || 'none'}`,
      isFixable: true,
      fix: () => {
        const now = packageStability.keywordsOf(jsonFile.read(path.join(root, file)) ?? {});
        packageStability.writeReadme(
          dir,
          now.length === 1 && now[0] !== undefined ? now[0] : target,
        );
      },
    });
  }
  return found;
}

/**
 * The runtime of a published leyyo package (`key.1.8`): a package whose dependencies or role tie
 * it to Node.js carries the keyword `node-only` and one README line `Runtime: Node.js only
 * (<reason>).`; a keyword set by hand is kept and needs the line too. `--fix` writes both when the
 * reason is known.
 */
function runtimeFindings(
  root: string,
  folder: string,
  json: Json,
  change: (rule: string, message: string, apply: (j: Json) => void) => void,
): Finding[] {
  if (!packageStability.isRequired(json)) {
    return [];
  }
  const dir = path.join(root, folder);
  // A leyyo package it builds on, as installed: its keyword says whether it runs on Node.js only.
  const reason = packageRuntime.reasonOf(json, (name) => {
    const installed = installedDir(dir, name);
    const json =
      installed === undefined ? undefined : jsonFile.read(path.join(installed, 'package.json'));
    return json !== undefined && packageRuntime.isMarked(json);
  });
  const isMarked = packageRuntime.isMarked(json);
  if (reason !== undefined && !isMarked) {
    change(
      'key.1.8',
      `the package runs on Node.js only (${reason}) and carries the keyword ${packageRuntime.keyword}`,
      (j) => {
        const own = (j['keywords'] ?? []) as string[];
        // After the plain keywords, before the language and the types (rdm.2.2 groups them so).
        const at = own.findIndex((k) => LANGUAGES.includes(k) || k.startsWith('x-'));
        own.splice(at === -1 ? own.length : at, 0, packageRuntime.keyword);
        j['keywords'] = own;
      },
    );
  }
  if (reason === undefined && !isMarked) {
    return [];
  }
  const stated = packageRuntime.readmeOf(dir);
  if (stated.length === 1) {
    return [];
  }
  const message = `a Node.js-only package says it in one README line under the stability line: "${packageRuntime.lineOf(reason ?? '<reason>')}"; found: ${String(stated.length)}`;
  return [
    reason === undefined
      ? { rule: 'key.1.8', file: path.join(folder, 'README.md'), message, isFixable: false }
      : {
          rule: 'key.1.8',
          file: path.join(folder, 'README.md'),
          message,
          isFixable: true,
          fix: () => {
            packageRuntime.writeReadme(dir, reason);
          },
        },
  ];
}

/** The line `leyyo generate controller` writes above a controller without `--public` (nvl-t513). */
const ACCESS_TODO = '// TODO(leyyo): say who may call these routes: @Public() or a security rule';

/**
 * The line of `leyyo generate controller` that asks who may call its routes, left in a file that says it
 * already: it imports from `@leyyo/security` (`@Public()`, `@Authorize`, `@RequireScope`, ...)
 * (cli-720). A warning; `--fix` removes the line.
 */
function accessTodoFindings(src: string, folder: string): Finding[] {
  return sourceFiles(src).flatMap((file) => {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(ACCESS_TODO) || !/from '@leyyo\/security[^']*'/.test(text)) {
      return [];
    }
    const relative = path.relative(path.dirname(src), file);
    return [
      {
        rule: 'leyyo.cli.access-todo',
        file: path.join(folder, relative),
        message: `${relative} says who may call its routes (it imports @leyyo/security), but keeps the line of leyyo generate controller that asks for it`,
        isFixable: true,
        isWarning: true as const,
        fix: () => {
          const lines = fs.readFileSync(file, 'utf8').split('\n');
          fs.writeFileSync(file, lines.filter((l) => l.trim() !== ACCESS_TODO).join('\n'));
        },
      },
    ];
  });
}

/** The `.ts` files of a folder, deep, without tests and without generated code (`lit.1.6`). */
function sourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'assets' || entry.name === 'gen' ? [] : sourceFiles(file);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [file] : [];
  });
}

/**
 * The literals and enums of a package without a registration (`lit.1.1`, `lit.1.5`): a list
 * after `// leyyo-define:literal` that no `defineLiteral(...)` of the package names, an enum that
 * no `defineEnum(...)` names. A `{name}-types` package registers nothing (`lit.1.4`).
 */
function registrationProblems(root: string, folder: string, name: string): Finding[] {
  if (name.endsWith('-types')) {
    return [];
  }
  const files = sourceFiles(path.join(root, folder, 'src'))
    .map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }))
    .filter(({ text }) => !text.includes('claude-ignore-file') && !text.includes('@generated'));
  const all = files.map(({ text }) => text).join('\n');
  const isNamed = (call: string, value: string): boolean =>
    new RegExp(`${call}\\(\\s*(\\[\\s*\\.\\.\\.\\s*)?${value}\\b`).test(all);
  const found: Finding[] = [];
  for (const { file, text } of files) {
    for (const marker of text.matchAll(/\/\/ leyyo-define:literal\n/g)) {
      // The declarations of the literal: up to the next marker, so a long list counts too.
      const block =
        text.slice(marker.index + marker[0].length).split('// leyyo-define:literal')[0] ?? '';
      const items = /export const (\w+Items)\b/.exec(block)?.[1];
      if (items !== undefined && !isNamed('defineLiteral', items)) {
        found.push({
          rule: 'lit.1.1',
          file: path.relative(root, file),
          message: `the literal ${items} has no defineLiteral(${items}, fqn) in the package`,
          isFixable: false,
        });
      }
    }
    for (const match of text.matchAll(/^export enum (\w+)/gm)) {
      const enumName = match[1] ?? '';
      if (!isNamed('defineEnum', enumName)) {
        found.push({
          rule: 'lit.1.5',
          file: path.relative(root, file),
          message: `the enum ${enumName} has no defineEnum(${enumName}, fqn) in the package`,
          isFixable: false,
        });
      }
    }
  }
  return found;
}

/**
 * An application with `@GraphqlResolver` classes whose sources load no GraphQL host
 * (graphql-235): nothing mounts `/graphql`, which answers 404; the start warns of it too
 * (`leyyo.graphql.host.missing`). A warning; with `@leyyo/graphql-http` among the dependencies,
 * `--fix` writes `import '@leyyo/graphql-http';` into the entry (`src/main.ts`), as
 * `leyyo add @leyyo/graphql-http` does.
 */
function graphqlHostFindings(
  dir: string,
  folder: string,
  json: Json,
  manifest: Manifest,
): Finding[] {
  const resolvers = [
    ...new Set(
      (manifest.usages ?? [])
        .filter((u) => u.decorator === 'GraphqlResolver' && u.from === '@leyyo/graphql')
        .map((u) => manifestRef.ofObject(manifest, { name: u.class, file: u.file })),
    ),
  ];
  if (resolvers.length === 0) {
    return [];
  }
  // An import anywhere in the sources loads the host, and so does a package that brings it
  // (staticProject, common-2069); the entry is where it belongs.
  const texts = sourceFiles(path.join(dir, 'src')).map((f) => fs.readFileSync(f, 'utf8'));
  if (HOST_PACKAGES.some((name) => staticProject.usage(dir, name, texts) !== undefined)) {
    return [];
  }
  const [host = ''] = HOST_PACKAGES;
  const deps = { ...(json['dependencies'] as Json | undefined) };
  const isFixable = deps[host] !== undefined && fs.existsSync(path.join(dir, ENTRY_FILE));
  const message = `the @GraphqlResolver classes (${resolvers.join(', ')}) are served by no host: no source imports ${HOST_PACKAGES.join(' or ')} and no package the application loads brings one, so POST /graphql answers 404; write import '${host}'; into ${ENTRY_FILE}${isFixable ? '' : ` (leyyo add ${host} adds the dependency and the import)`}`;
  return [
    {
      rule: 'leyyo.cli.graphql',
      file: path.join(folder, ENTRY_FILE),
      message,
      isFixable,
      isWarning: true,
      ...(isFixable ? { fix: () => void entryImports.add(dir, host) } : {}),
    },
  ];
}

/**
 * The summary of a built manifest (`dist/leyyo.summary.json`): missing beside the manifest, or
 * not what the manifest gives. A running service reads only the summary at its start, so the two
 * must be of one build. A package that is not built is not judged.
 */
function summaryFindings(dir: string, folder: string): Finding[] {
  const problem = manifestSummaries.problemOf(dir);
  if (problem === undefined) {
    return [];
  }
  return [
    {
      rule: 'cli.3.5',
      file: path.join(folder, SUMMARY_FILE),
      message:
        problem === 'missing'
          ? `${SUMMARY_FILE} is missing beside ${MANIFEST_FILE}; run npm run build`
          : `${SUMMARY_FILE} differs from ${MANIFEST_FILE}; run npm run build`,
      isFixable: false,
    },
  ];
}

/**
 * The `@Isolated()` check of `leyyo extract` repeated for a package (common-1683): a class of an
 * area that does not run isolated classes, one of an area that does without `@Lazy()`, one
 * without an FQN; `leyyo extract` refuses them in the application, the doctor names them in the
 * package that defines them.
 */
function isolatedFindings(dir: string, folder: string): Finding[] {
  const where = (p: { readonly class: string; readonly member: string | undefined }): string =>
    p.member === undefined ? p.class : `${p.class}.${p.member}`;
  return isolatedProblems(dir).map((p) => ({
    rule: 'leyyo.cli.extract',
    file: path.join(folder, `${p.file}:${String(p.line)}`),
    message: `${where(p)}: ${p.message}`,
    isFixable: false,
  }));
}

const PROPAGATION_KEY = 'PROPAGATION_MAX_BYTES';
const CALL_LEVELS_KEY = 'LOG_LEVELS_CALL';

/**
 * `PROPAGATION_MAX_BYTES` of the package as far as its files show it (`staticProject.config`:
 * the environment of `doctor`, its `.env`, a file of `config/`, a `config.preset(...)`), else the
 * default of `@leyyo/core` (4096); with the reasons why a run may read another value.
 */
function propagationMaxBytes(dir: string): { maxBytes: number; doubts: readonly string[] } {
  const given = staticProject.config(dir, PROPAGATION_KEY);
  const value = Number(given.value ?? Number.NaN);
  return {
    maxBytes: Number.isSafeInteger(value) && value > 0 ? value : PROPAGATION_DEFAULT_MAX_BYTES,
    doubts: given.doubts,
  };
}

/**
 * The warnings on the context fields (cli-727): a field both `pii` and `propagate`, a propagated
 * field without a bound, and the sum of the propagated fields past `PROPAGATION_MAX_BYTES`,
 * counted from the manifests as `baggageBudget` of `@leyyo/core` counts at start.
 */
function propagationFindings(
  dir: string,
  folder: string,
  manifest: Manifest,
  deps: readonly Manifest[],
): Finding[] {
  const { maxBytes, doubts } = propagationMaxBytes(dir);
  // The sum is judged against a value a run may read otherwise: said so, never as certain.
  const doubt =
    doubts.length === 0
      ? ''
      : ` (${PROPAGATION_KEY} is not seen statically, counted as ${String(maxBytes)}: ${doubts.join('; ')})`;
  return baggageCount.problems(manifest, deps, maxBytes).map((p) => ({
    rule: p.rule,
    file: path.join(folder, p.file),
    message: p.message.includes(`past ${PROPAGATION_KEY}`) ? `${p.message}${doubt}` : p.message,
    isFixable: false,
    isWarning: true,
  }));
}

/**
 * The field names the call log level rules of a package name (log-69): of `LOG_LEVELS_CALL`
 * wherever the package gives it (`tenant:42=debug`; `staticProject.config`: the environment of
 * `doctor`, its `.env`, a file of `config/`, a `config.preset(...)`) and of the `when` of its `setCallLevels([...])` calls, each with the
 * file it is written in. A dotted path counts by its first part, the field (`user.id` -> `user`).
 */
function callRuleFields(dir: string, folder: string): { name: string; file: string }[] {
  const found: { name: string; file: string }[] = [];
  // Every place that gives the key is read: which one a run takes depends on its environment.
  for (const place of staticProject.config(dir, CALL_LEVELS_KEY).places) {
    // A place of the package is named by its file, without the line; the environment as it is.
    const file =
      place.kind === 'env' || place.file.startsWith('@')
        ? place.file
        : path.join(folder, place.file.replace(/:\d+$/, ''));
    for (const rule of (place.value ?? '').split(';')) {
      const at = rule.lastIndexOf('=');
      for (const condition of at > 0 ? rule.slice(0, at).split(',') : []) {
        const name = condition.slice(0, condition.indexOf(':')).trim().split('.')[0] ?? '';
        if (name !== '') {
          found.push({ name, file });
        }
      }
    }
  }
  for (const file of sourceFiles(path.join(dir, 'src'))) {
    const code = fs.readFileSync(file, 'utf8');
    for (const call of code.matchAll(/setCallLevels\(\s*\[([\s\S]*?)\]\s*[,)]/g)) {
      for (const when of (call[1] ?? '').matchAll(/when\s*:\s*\{([^}]*)\}/g)) {
        for (const key of (when[1] ?? '').matchAll(/['"]?([\w$.]+)['"]?\s*:/g)) {
          found.push({
            name: (key[1] ?? '').split('.')[0] ?? '',
            file: path.join(folder, path.relative(dir, file)),
          });
        }
      }
    }
  }
  return found;
}

/**
 * The warnings on the call log level rules (log-69): a rule on a context field that is not
 * propagated holds only in the service that sets it, where the call enters; one on a `secret`
 * field is left out by `@leyyo/log-levels`. Read from the `isPropagated` and `isSecret` flags of
 * the context fields in the manifests (cli-727); a name no manifest knows is not judged.
 */
function callRuleFindings(
  manifest: Manifest,
  deps: readonly Manifest[],
  dir: string,
  folder: string,
): Finding[] {
  const fields = [manifest, ...deps].flatMap((m) =>
    m.entries.filter((e) => e.kind === 'asl').flatMap((e) => e.fields ?? []),
  );
  const found: Finding[] = [];
  const seen = new Set<string>();
  for (const { name, file } of callRuleFields(dir, folder)) {
    const named = fields.filter((f) => f.name === name);
    if (named.length === 0 || seen.has(`${file} ${name}`)) {
      continue;
    }
    seen.add(`${file} ${name}`);
    if (named.some((f) => f.isSecret)) {
      found.push({
        rule: 'leyyo.log.call-rule-secret',
        file,
        message: `a call log level rule names ${name}, a secret field: @leyyo/log-levels leaves the rule out`,
        isFixable: false,
        isWarning: true,
      });
    } else if (!named.some((f) => f.isPropagated === true)) {
      found.push({
        rule: 'leyyo.log.call-rule-local',
        file,
        message: `a call log level rule names ${name}, which is not propagated: the rule holds only in the service that sets it, where the call enters, not in the services the call goes on to; propagate the field (with maxLength) or rely on a propagated one`,
        isFixable: false,
        isWarning: true,
      });
    }
  }
  return found;
}

/**
 * The context fields the text variations of a package name (i18n-141): the values of the
 * `variations: { tenant: 'tenant', device: 'client.device' }` object given to
 * `i18nClient.configure`, each with the file it is written in. A dotted path counts by its first
 * part, the field (`client.device` -> `client`); a function given instead is not read.
 */
function variationFields(dir: string, folder: string): { name: string; file: string }[] {
  const found: { name: string; file: string }[] = [];
  for (const file of sourceFiles(path.join(dir, 'src'))) {
    const code = fs.readFileSync(file, 'utf8');
    if (!code.includes('.configure(')) {
      continue;
    }
    for (const given of code.matchAll(/\bvariations\s*:\s*\{([^}]*)\}/g)) {
      for (const value of (given[1] ?? '').matchAll(/:\s*['"`]([\w$.]+)['"`]/g)) {
        found.push({
          name: (value[1] ?? '').split('.')[0] ?? '',
          file: path.join(folder, path.relative(dir, file)),
        });
      }
    }
  }
  return found;
}

/**
 * The warnings on the text variations (i18n-141): a dimension on a context field that is not
 * propagated gives its texts only in the service where the call enters, while the services the
 * call goes on to read without it. Read from the `isPropagated` flags of the context fields in
 * the manifests (cli-727); a name no manifest knows is not judged (`configure` fails on it).
 */
function variationFindings(
  manifest: Manifest,
  deps: readonly Manifest[],
  dir: string,
  folder: string,
): Finding[] {
  const fields = [manifest, ...deps].flatMap((m) =>
    m.entries.filter((e) => e.kind === 'asl').flatMap((e) => e.fields ?? []),
  );
  const found: Finding[] = [];
  const seen = new Set<string>();
  for (const { name, file } of variationFields(dir, folder)) {
    const named = fields.filter((f) => f.name === name);
    if (named.length === 0 || seen.has(`${file} ${name}`)) {
      continue;
    }
    seen.add(`${file} ${name}`);
    if (!named.some((f) => f.isPropagated === true)) {
      found.push({
        rule: 'leyyo.i18n.variation-local',
        file,
        message: `a text variation reads ${name}, which is not propagated: only the service where the call enters reads its texts with it, the services the call goes on to read them without it; propagate the field (with maxLength) or name a propagated one`,
        isFixable: false,
        isWarning: true,
      });
    }
  }
  return found;
}

/**
 * The files Leyyo gives a package stand in one folder, `src/leyyo/` (leyyo rule `fil.2`): a
 * package that has the folder and still an old place (`src/namespace.ts`,
 * `src/leyyo.<name>.gen.ts`) has both layouts. The tools read the new place only, so an import of
 * the old one runs with another copy. A package that has not moved at all is no finding.
 */
function layoutFindings(dir: string, folder: string): Finding[] {
  return projectLayout.leftovers(dir).map(({ file, target }) => ({
    rule: 'leyyo.cli.layout',
    file: path.join(folder, file),
    message: fs.existsSync(path.join(dir, target))
      ? `${file} is left beside ${target}: the tools read ${target} only; point the imports of ${file} to ${target}, then delete ${file}`
      : projectLayout.isGenerated(file)
        ? `${file} is left beside src/leyyo/: leyyo extract writes ${target} now; run it, point the imports of ${file} to ${target}, then delete ${file}`
        : `${file} is left beside src/leyyo/: move it to ${target} and point its imports there`,
    isFixable: false,
  }));
}

/** The checks of the sources of a package: `src/assets` and its guard. */
function checkSources(
  root: string,
  folder: string,
  json: Json,
  type: string | undefined,
  isApp = false,
): Finding[] {
  const src = path.join(root, folder, 'src');
  if (!fs.existsSync(src)) {
    return [];
  }
  const dir = path.join(root, folder);
  const manifest = readManifest(dir);
  const deps = dependencyManifests(dir);
  const problems = [
    ...manifestProblems(dir, manifest),
    ...crossProblems(manifest, deps),
    ...decoratorProblems(manifest, deps),
  ];
  const found: Finding[] = problems.map((p) => ({
    rule: p.rule,
    file: path.join(folder, p.file),
    message: p.message,
    isFixable: false,
  }));
  found.push(...layoutFindings(dir, folder));
  found.push(...fillFindings(dir, folder, deps));
  found.push(...fieldFindings(dir, folder, deps));
  found.push(...propagationFindings(dir, folder, manifest, deps));
  found.push(...callRuleFindings(manifest, deps, dir, folder));
  found.push(...variationFindings(manifest, deps, dir, folder));
  if (isApp) {
    found.push(...graphqlHostFindings(dir, folder, json, manifest));
  }
  // What keeps generated files hears of them as `leyyo extract --check` and the build do; of a
  // library without one only its isolated classes are checked.
  found.push(
    ...(packageExtract.isKept(dir) ? extractFindings(dir, folder) : isolatedFindings(dir, folder)),
  );
  found.push(...accessTodoFindings(src, folder));
  found.push(...summaryFindings(dir, folder));
  // An eager @Inject inside an import cycle (common-1715): Node stops the import before the core.
  found.push(
    ...injectCycles.find(dir, sourceFiles(src)).map((c) => ({
      rule: 'leyyo.cli.inject-cycle',
      file: path.join(folder, c.file),
      message: c.message,
      isFixable: false,
      isWarning: true as const,
    })),
  );
  // A controller the entry of an application never loads (cli-709): its routes are served nowhere.
  found.push(
    ...unservedControllers.find(dir, sourceFiles(src), path.join(src, 'main.ts')).map((c) => ({
      rule: 'leyyo.cli.controller-unserved',
      file: path.join(folder, c.file),
      message: c.message,
      isFixable: false,
      isWarning: true as const,
    })),
  );
  // A class with leyyo decorators on its members only is linked at its first instance (common-1728):
  // the start never checks it.
  found.push(
    ...memberOnlyClasses.find(dir, sourceFiles(src)).map((c) => ({
      rule: 'leyyo.cli.member-only-class',
      file: path.join(folder, c.file),
      message: c.message,
      isFixable: false,
      isWarning: true as const,
    })),
  );
  found.push(...registrationProblems(root, folder, textOf(json['name']) ?? ''));
  const assets = path.join(src, 'assets');
  if (!fs.existsSync(assets)) {
    found.push({
      rule: 'g:ast.1.1',
      file: path.join(folder, 'src', 'assets'),
      message: 'src/assets is missing',
      isFixable: true,
      fix: () => {
        fs.mkdirSync(assets, { recursive: true });
        fs.writeFileSync(path.join(assets, '.gitkeep'), '');
      },
    });
  }
  const name = textOf(json['name']) ?? '';
  const isGuarded =
    type !== undefined &&
    packageTypes.components.includes(type) &&
    type !== 'x-ng-component' &&
    !name.endsWith('-types');
  if (!isGuarded) {
    return found;
  }
  const files = [projectLayout.current.guard, projectLayout.old.guard, 'src/index.ts']
    .map((f) => path.join(dir, f))
    .filter((f) => fs.existsSync(f));
  const call = new RegExp(
    `packageGuard\\.register\\(\\s*['"]${name.replace(/[/.@-]/g, '\\$&')}['"]\\s*(,[^)]*)?\\)`,
  );
  const guard = files.find((f) => call.test(fs.readFileSync(f, 'utf8')));
  if (guard === undefined) {
    found.push({
      rule: 'one.1.2.1',
      file: path.join(folder, 'src'),
      message: `no packageGuard.register('${name}') in ${projectLayout.current.guard} (or ${projectLayout.old.guard}, src/index.ts)`,
      isFixable: false,
    });
    return found;
  }
  const hasTexts = fs.existsSync(path.join(assets, 'i18n'));
  const text = fs.readFileSync(guard, 'utf8');
  if (hasTexts && call.exec(text)?.[1] === undefined) {
    found.push({
      rule: 'txt.1.7',
      file: path.relative(root, guard),
      message: 'a package with texts registers with import.meta.url',
      isFixable: true,
      fix: () => {
        fs.writeFileSync(
          guard,
          text.replace(call, `packageGuard.register('${name}', import.meta.url)`),
        );
      },
    });
  }
  return found;
}

/** The checks of the root folder: `.gitignore`, the commit hook, `.nvmrc`, no `commands/`. */
function checkRoot(root: string, json: Json | undefined, isSite: boolean): Finding[] {
  const found: Finding[] = [];
  const gitignore = path.join(root, '.gitignore');
  const lines = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf8').split('\n') : [];
  const missing = GITIGNORE.filter(
    (entry) => !(isSite && entry === 'coverage/') && !lines.some((l) => l.trim() === entry),
  );
  if (missing.length > 0) {
    found.push({
      rule: 'g:git.3.1',
      file: '.gitignore',
      message: `missing entries: ${missing.join(', ')}`,
      isFixable: true,
      fix: () => {
        const text = fs.existsSync(gitignore)
          ? fs.readFileSync(gitignore, 'utf8').replace(/\n*$/, '\n')
          : '';
        fs.writeFileSync(gitignore, `${text}${missing.join('\n')}\n`);
      },
    });
  }
  if (lines.some((l) => l.trim() === 'package-lock.json')) {
    found.push({
      rule: 'g:git.3.4',
      file: '.gitignore',
      message: 'package-lock.json is committed, never ignored',
      isFixable: true,
      fix: () => {
        const text = fs.readFileSync(gitignore, 'utf8');
        fs.writeFileSync(
          gitignore,
          text
            .split('\n')
            .filter((l) => l.trim() !== 'package-lock.json')
            .join('\n'),
        );
      },
    });
  }
  if (!isHookCurrent(root)) {
    found.push({
      rule: 'cli.3.4',
      file: HOOK_FILE,
      message: 'the commit hook is missing, different or not executable',
      isFixable: true,
      fix: () => {
        writeHook(root);
      },
    });
  }
  if (!fs.existsSync(path.join(root, '.nvmrc'))) {
    const major = /(\d+)/.exec(
      textOf((json?.['engines'] as Json | undefined)?.['node']) ?? '',
    )?.[1];
    found.push({
      rule: 'g:tol.2.2',
      file: '.nvmrc',
      message: 'no .nvmrc',
      isFixable: true,
      fix: () => {
        fs.writeFileSync(
          path.join(root, '.nvmrc'),
          `${major ?? process.versions.node.split('.')[0] ?? ''}\n`,
        );
      },
    });
  }
  if (fs.existsSync(path.join(root, 'commands'))) {
    found.push({
      rule: 'cli.1.1',
      file: 'commands',
      message:
        'a leyyo project has no commands/ folder; the global CLI replaces the copied scripts',
      isFixable: false,
    });
  }
  return found;
}

/**
 * The range of `@leyyo/build` that doctor writes: the major of this CLI. Packages version on
 * their own, so the build tool's version is not the CLI's; the newest of the major installs.
 */
function buildRange(): string {
  const json = jsonFile.read(fileURLToPath(new URL('../../package.json', import.meta.url)));
  const major = /^(\d+)\./.exec(textOf(json?.['version']) ?? '')?.[1] ?? '4';
  return `^${major}.0.0`;
}

/** What `leyyo build` and the scripts of the root run on. */
const BUILD_TOOLS = ['@leyyo/build', '@leyyo/cli-runner'];

/**
 * The build tools are dev dependencies at the root, so a build runs without the global CLI
 * (`cli.3.5`); not in the monorepo that holds them.
 */
function checkBuildTool(root: string, json: Json, workspaces: readonly string[]): Finding[] {
  const own = workspaces.some(
    (w) => jsonFile.read(path.join(root, w, 'package.json'))?.['name'] === '@leyyo/build',
  );
  const dev = (json['devDependencies'] ?? {}) as Record<string, string>;
  const missing = BUILD_TOOLS.filter((name) => dev[name] === undefined);
  if (own || missing.length === 0) {
    return [];
  }
  const file = path.join(root, 'package.json');
  return [
    {
      rule: 'cli.3.5',
      file: 'package.json',
      message: `${missing.join(' and ')} ${missing.length === 1 ? 'is a dev dependency' : 'are dev dependencies'} at the root, so npm run build finds leyyo build without a global CLI`,
      isFixable: true,
      fix: () => {
        const current = jsonFile.read(file) ?? {};
        const devDependencies = {
          ...(current['devDependencies'] as Json | undefined),
          ...Object.fromEntries(missing.map((name) => [name, buildRange()])),
        };
        current['devDependencies'] = Object.fromEntries(
          Object.entries(devDependencies).sort(([a], [b]) => a.localeCompare(b, 'en')),
        );
        jsonFile.write(file, current);
      },
    },
  ];
}

/** What `.gitignore` of an application keeps out: what the template of `leyyo new` writes. */
const APP_GITIGNORE = ['node_modules/', 'dist/', '.env'];

/**
 * Whether the project is a user's application (`leyyo new` without `--mono`): a single package
 * outside the `@leyyo` scope with no type keyword of a library, a monorepo or a site. The rules of
 * leyyo's own repositories (keywords, package.json fields, the scripts of the monorepo template,
 * banners, the commit guard, `commands/`) do not apply to it; its own scripts are its own.
 */
function isUserApplication(json: Json): boolean {
  const keywords = (json['keywords'] ?? []) as string[];
  const isTyped = keywords.some(
    (k) => packageTypes.all.includes(k) && !packageTypes.services.includes(k),
  );
  return !isTyped && !isOwn(json);
}

/** Whether the package is one of leyyo itself. */
function isOwn(json: Json): boolean {
  const name = textOf(json['name']) ?? '';
  return name.startsWith('@leyyo/') || name === 'create-leyyo';
}

/**
 * The checks of a user's application: `.gitignore` (dependencies, the build and `.env` stay out,
 * the lock is committed), `.nvmrc`, its sources as any package's (the manifest, the decorators,
 * `leyyo fill`, `src/assets`), its `types.json`, and the modules `leyyo extract`
 * writes.
 */
function checkApplication(root: string, json: Json, env: DoctorEnv): Finding[] {
  const found: Finding[] = [];
  const gitignore = path.join(root, '.gitignore');
  const lines = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf8').split('\n') : [];
  const missing = APP_GITIGNORE.filter((entry) => !lines.some((l) => l.trim() === entry));
  if (missing.length > 0) {
    found.push({
      rule: 'leyyo.cli.app',
      file: '.gitignore',
      message: `missing entries: ${missing.join(', ')} (the dependencies, the build and the secrets of .env stay out of git)`,
      isFixable: true,
      fix: () => {
        const text = fs.existsSync(gitignore)
          ? fs.readFileSync(gitignore, 'utf8').replace(/\n*$/, '\n')
          : '';
        fs.writeFileSync(gitignore, `${text}${missing.join('\n')}\n`);
      },
    });
  }
  found.push(
    ...checkRoot(root, json, false).filter((f) => ['g:git.3.4', 'g:tol.2.2'].includes(f.rule)),
  );
  // One parsing of the sources for all their checks.
  found.push(
    ...packageReading.keep(root, () => [...checkSources(root, '', json, undefined, true)]),
  );
  found.push(...buildScriptFindings(root, json));
  found.push(...platformFindings(root, json, env));
  return found;
}

/**
 * An application whose `build` still spells out the steps of `leyyo build` (cli-1087): `--fix`
 * replaces them, the steps it added stay. Any other build of an application is its own.
 */
function buildScriptFindings(root: string, json: Json): Finding[] {
  const script = textOf((json['scripts'] as Json | undefined)?.['build']);
  const converted = script === undefined ? undefined : buildScript.convert(script);
  if (converted === undefined || converted === script) {
    return [];
  }
  const file = path.join(root, 'package.json');
  return [
    {
      rule: 'leyyo.cli.build',
      file: 'package.json',
      message: `the build script spells out the steps leyyo build does: "${converted}"`,
      isFixable: true,
      isWarning: true,
      fix: () => {
        const current = jsonFile.read(file) ?? {};
        current['scripts'] = { ...(current['scripts'] as Json | undefined), build: converted };
        jsonFile.write(file, current);
      },
    },
  ];
}

/**
 * The platform an application deploys to (server-34, cli-925), by the catalog of
 * `@leyyo/platform`; every finding is a warning and none fails doctor. Each says of the sources
 * and the folder what a start warning of `platformCheck.check` says of the running process:
 * - `leyyo.platform.preset.missing`: a platform with a preset is seen by a deployment file in the
 *   folder (`deployFiles` of its entry) or by its variable in the environment of this run, while
 *   no source imports its preset. With `@leyyo/platform` among the dependencies, `--fix` writes
 *   the import into the entry (`src/main.ts`).
 * - `leyyo.platform.preset.unread`: the project loads a preset while nothing loads
 *   `@leyyo/caller-ip`, the only reader of the header it names: no source imports it and no
 *   package the application loads brings it; the message says whether the package is among the
 *   dependencies. Never fixed: where the reader goes is the application's.
 * - `leyyo.platform.proxy.untrusted`: a platform is seen, with or without its preset, while
 *   `CALLER_IP_TRUSTED_PROXIES` is named nowhere: not in a deployment file, not in the
 *   environment of this run, not in a file of `config/` and not in a `config.preset(...)`: no
 *   preset trusts a proxy, so the caller's address is the proxy's. When the project has a config
 *   source that only a run shows, the warning says "not seen statically" instead.
 *
 * What is loaded and what a config key holds is asked of `staticProject` (common-2069), as by
 * every check of doctor that asks either.
 */
function platformFindings(dir: string, json: Json, env: DoctorEnv): Finding[] {
  const texts = sourceFiles(path.join(dir, 'src')).map((f) => fs.readFileSync(f, 'utf8'));
  const seen = platformPresets.seen(dir, texts, env);
  if (seen.length === 0) {
    return [];
  }
  const deps = { ...(json['dependencies'] as Json | undefined) };
  const isFixable =
    deps[PLATFORM_PACKAGE] !== undefined && fs.existsSync(path.join(dir, ENTRY_FILE));
  const found: Finding[] = seen
    .filter((p) => !p.isImported)
    .map(({ entry, module, by }) => ({
      rule: 'leyyo.cli.platform',
      file: ENTRY_FILE,
      message: `${entry.name} is seen (${by.join(', ')}), but no source imports ${module}: its proxy writes the client's address into a header of its own (${platformPresets.valuesOf(entry)}), which is never read without the preset, so the caller of every call is the proxy (leyyo.platform.preset.missing at the start); write import '${module}'; into ${ENTRY_FILE}${isFixable ? '' : ` (leyyo add ${PLATFORM_PACKAGE} adds the dependency first)`}`,
      isFixable,
      isWarning: true as const,
      ...(isFixable ? { fix: () => void entryImports.add(dir, module) } : {}),
    }));
  const imported = seen.filter((p) => p.isImported);
  if (imported.length > 0 && !platformPresets.isRead(dir, texts)) {
    const isInstalled = deps[HEADER_READER] !== undefined;
    const modules = imported.map((p) => p.module).join(', ');
    const values = imported.map((p) => platformPresets.valuesOf(p.entry)).join(', ');
    found.push({
      rule: 'leyyo.cli.platform',
      file: ENTRY_FILE,
      message: `${modules} is imported, but no source imports ${HEADER_READER} and no package the application loads brings it, the only reader of the header it names (${values})${isInstalled ? '' : `, and ${HEADER_READER} is not among the dependencies`}: the preset changes nothing and the caller of every call stays the proxy (leyyo.platform.preset.unread at the start); ${isInstalled ? '' : `run leyyo add ${HEADER_READER}, then `}add its reader for every call before the start (import { CallerIp } from '${HEADER_READER}'; pipeline.use(registry.get(CallerIp));) or put @CallerIp() on the controllers that need the address, or remove the import of the preset when the application does not need the caller's address`,
      isFixable: false,
      isWarning: true,
    });
  }
  const trust = platformPresets.trust(dir, seen, env);
  if (!trust.isNamed) {
    const names = seen.map((p) => p.entry.name).join(', ');
    const file =
      seen.flatMap((p) => p.by).find((b) => fs.existsSync(path.join(dir, b))) ?? ENTRY_FILE;
    const what = `set ${TRUSTED_PROXIES} in the deployment to the address or range the proxy connects from, as the application sees it (the peer of a request that came through the proxy), never the whole private range of the platform`;
    const local =
      trust.envFile === undefined ? '' : `; ${trust.envFile} names it, but .env is not deployed`;
    found.push({
      rule: 'leyyo.cli.platform',
      file,
      // A source only a run shows may give the key: said as not seen, never as missing.
      message:
        trust.unread.length > 0
          ? `${names}: ${TRUSTED_PROXIES} is not seen statically: no deployment file, config file or preset of the project names it, but a run of the application may get it from what leyyo doctor cannot read (${trust.unread.join('; ')})${local}. The platform publishes no address range for its proxy, so its preset trusts none: if nothing gives the key, the header of the preset is ignored and the caller's address of every call is the proxy's (leyyo.platform.proxy.untrusted at the start, on the platform); then ${what}`
          : `${names}: the platform publishes no address range for its proxy, so its preset trusts none; until the deployment sets ${TRUSTED_PROXIES}, the header of the preset is ignored and the caller's address of every call is the proxy's (leyyo.platform.proxy.untrusted at the start, on the platform); ${what} (this reminder ends once ${TRUSTED_PROXIES} is named in a deployment file, a file of config/ or a config.preset of the project, or set where leyyo doctor runs${local})`,
      isFixable: false,
      isWarning: true,
    });
  }
  return found;
}

/** Why a stale file matters, by what it holds. */
const STALE: Readonly<Record<ExtractedFile['holds'], string>> = {
  types: 'the runtime would check the input against the old types',
  lazy: 'the start would run the @Lazy() classes by their old declaration',
  isolated: 'the handles of the @Isolated() classes do not fit their sources',
  models: 'the lookup and ref types of the entities, literals and enums do not fit their sources',
};

/**
 * What the extraction says of a package that keeps generated files (`packageExtract`, the answer
 * of `leyyo extract --check` and of the build): a `types.json` or a module of `src/leyyo/gen/` that
 * is missing or out of date is a warning (`npm run dev`, `build` and `test` write them; `--fix`
 * writes them now, in one run), a type it cannot record a problem (the core refuses such a handler
 * at the start), a type of another package it waits for a warning.
 */
function extractFindings(dir: string, folder: string): Finding[] {
  const result = packageExtract.run(dir);
  const where = (p: { readonly class: string; readonly member: string | undefined }): string =>
    p.member === undefined ? p.class : `${p.class}.${p.member}`;
  // One run writes every file: the second fix finds them written.
  const state = { isWritten: false };
  const fix = (): void => {
    if (!state.isWritten) {
      packageExtract.run(dir, { isWrite: true });
      state.isWritten = true;
    }
  };
  return [
    ...result.files
      .filter((f) => f.state === 'stale')
      .map((f) => ({
        rule: 'leyyo.cli.extract',
        file: path.join(folder, f.file),
        message: `${f.file} is missing or out of date: ${STALE[f.holds]}; leyyo extract writes it`,
        isFixable: true,
        isWarning: true as const,
        fix,
      })),
    ...result.problems.map((p) => ({
      rule: 'leyyo.cli.extract',
      file: path.join(folder, `${p.file}:${String(p.line)}`),
      message: `${where(p)}: ${p.message}`,
      isFixable: false,
    })),
    ...result.foreign.map((p) => ({
      rule: 'leyyo.cli.extract',
      file: path.join(folder, `${p.file}:${String(p.line)}`),
      message: `${where(p)}: ${p.message} (another package's type; left out)`,
      isFixable: false,
      isWarning: true as const,
    })),
  ];
}

/**
 * Checks a leyyo project against the mechanical rules (keywords, package.json fields, scripts,
 * `.gitignore`, the commit hook, `.nvmrc`, banners, `src/assets`, the package guard); a user's
 * application against the rules that fit it (`checkApplication`). With `isFix`, fixes what it
 * can and answers the rest. In every package it lists the exceptions of the transport policy
 * (`transportExceptions`), warning of a blank reason and of trusted hosts without one
 * (`leyyo.cli.transport`). An application that deploys to a platform with a preset in the catalog
 * of `@leyyo/platform` gets the warnings of `leyyo.cli.platform` (server-34).
 * @throws {DeveloperError} `leyyo.cli.older-than-project` with `isFix`, when the project uses a
 * newer CLI than the running one (cli-1170); nothing is written then.
 */
export function doctor(root: string, options: DoctorOptions = {}): DoctorResult {
  if (options.isFix === true) {
    cliAge.checkFix(root);
  }
  // One reading of each package for every check that asks `staticProject`; the fixes run after
  // it, so nothing they write is read from an older reading.
  const unreadable = dependencyFile.collect();
  let found: ReturnType<typeof findingsOf>;
  try {
    found = staticProject.share(() => packageReading.share(() => findingsOf(root, options)));
  } finally {
    // Told below; closed also when a check throws, so later readings are not collected here.
    unreadable.close();
  }
  const { exceptions } = found;
  const findings = [...found.findings, ...unreadableFindings(root, unreadable.close())];
  const fixed: DoctorProblem[] = [];
  const problems: DoctorProblem[] = [];
  for (const { fix, ...problem } of findings) {
    if (options.isFix === true && fix !== undefined) {
      fix();
      fixed.push(problem);
    } else {
      problems.push(problem);
    }
  }
  return { problems, fixed, ...(exceptions.length > 0 ? { transportExceptions: exceptions } : {}) };
}

/**
 * The files of the dependencies that cannot be read (common-2069): the checks went on without
 * them, so what the package defines is counted in none of them. A warning each.
 */
function unreadableFindings(root: string, files: readonly UnreadableFile[]): Finding[] {
  const base = fs.existsSync(root) ? fs.realpathSync(root) : root;
  // A broken package.json of a workspace is a problem of the project itself (`checkPackage`).
  const isOwn = (f: UnreadableFile): boolean =>
    path.basename(f.file) === 'package.json' &&
    f.file.startsWith(base + path.sep) &&
    !f.file.split(path.sep).includes('node_modules');
  return files
    .filter((f) => !isOwn(f))
    .map((f) => {
      const file = path.relative(base, f.file);
      const isInstalled = f.file.split(path.sep).includes('node_modules');
      const at =
        f.line === undefined ? '' : ` at line ${String(f.line)}, column ${String(f.column ?? 1)}`;
      return {
        rule: 'leyyo.cli.unreadable',
        file: f.line === undefined ? file : `${file}:${String(f.line)}`,
        message: `${path.basename(f.file)} of ${f.package} cannot be read${at} (${f.reason}), so it was skipped and what ${f.package} defines is missing in the other findings; ${
          isInstalled
            ? 'install the package again: delete its folder in node_modules and run npm install'
            : 'correct the file, or build the package again: npm run build'
        }`,
        isFixable: false,
        isWarning: true,
      };
    });
}

/** The findings of `doctor` before anything is fixed, and the exceptions of the transport policy. */
function findingsOf(
  root: string,
  options: DoctorOptions,
): { findings: Finding[]; exceptions: TransportExceptionEntry[] } {
  const json = jsonFile.read(path.join(root, 'package.json'));
  const workspaces =
    json === undefined ? [] : projectWorkspaces.foldersOf(root, json['workspaces'] ?? []);
  const isMonorepo = json?.['workspaces'] !== undefined;
  const github = githubOf(json);
  const canonical = canonicalScripts();
  // An x-site builds with Astro, not with tsc and leyyo-build (key.1.1).
  const isSite = ((json?.['keywords'] ?? []) as string[]).includes(SITE);
  const rootScripts = isSite ? SITE_SCRIPTS : isMonorepo ? canonical.root : canonical.workspace;
  const own =
    json !== undefined && !isMonorepo && isUserApplication(json)
      ? checkApplication(root, json, options.env ?? process.env)
      : [
          ...checkRoot(root, json, isSite),
          ...checkPackage(root, '', isMonorepo, github, rootScripts),
          ...workspaces.flatMap((w) => checkPackage(root, w, true, github, canonical.workspace)),
        ];
  const shared = projectFiles.problems(root);
  const findings = [
    // A file every project shares is compared as a whole; the checks of its parts say nothing more.
    ...own.filter((f) => !shared.some((p) => p.file === f.file)),
    ...shared.map((p) => ({
      rule: 'tol.3.1',
      file: p.file,
      message: p.message,
      isFixable: true,
      fix: () => {
        projectFiles.write(root);
      },
    })),
  ];
  if (json !== undefined && !isSite) {
    findings.push(...checkBuildTool(root, json, workspaces));
  }
  findings.push(...['', ...workspaces].flatMap((w) => convertFindings(root, w)));
  const transport = ['', ...workspaces].map((w) =>
    transportExceptions.find(root, w, sourceFiles(path.join(root, w, 'src'))),
  );
  findings.push(
    ...transport.flatMap((t) =>
      t.warnings.map((w) => ({
        rule: 'leyyo.cli.transport',
        file: w.file,
        message: w.message,
        isFixable: false,
        isWarning: true as const,
      })),
    ),
  );
  return { findings, exceptions: transport.flatMap((t) => t.exceptions) };
}

/**
 * The markers and the record of a `leyyo convert` in a package (`leyyo-convert.json`): broken
 * markers and open manual, unsupported and unknown items are problems, open review, contract and
 * config items warnings; items whose marker is gone are marked closed in the record.
 */
function convertFindings(root: string, folder: string): Finding[] {
  const dir = path.join(root, folder);
  if (folder.includes('*') || !fs.existsSync(path.join(dir, 'leyyo-convert.json'))) {
    return [];
  }
  return (checkConvert(dir)?.findings ?? []).map((f) => ({
    rule: 'leyyo.cli.convert',
    file: path.join(folder, f.line > 0 ? `${f.file}:${String(f.line)}` : f.file),
    message: f.message,
    isFixable: false,
    ...(f.isWarning ? { isWarning: true as const } : {}),
  }));
}

/**
 * What `leyyo doctor` says of the fields of a package (docs/type-reflection.md): a validator the
 * type of its field already applies is a warning `--fix` removes (one run removes them all; never
 * a pipe), a class whose `@Field`s say what its TypeScript types say is offered for `@Infer`.
 */
function fieldFindings(dir: string, folder: string, deps: readonly Manifest[]): Finding[] {
  const result = fieldReview.find(dir, deps);
  const state = { isFixed: false };
  const fix = (): void => {
    if (!state.isFixed) {
      fieldReview.find(dir, deps, { isFix: true });
      state.isFixed = true;
    }
  };
  return [
    ...result.redundant.map((r) => ({
      rule: 'leyyo.cli.fill',
      file: path.join(folder, `${r.file}:${String(r.line)}`),
      message: `${r.class}.${r.member ?? ''}: ${r.message}`,
      isFixable: true,
      isWarning: true as const,
      fix,
    })),
    ...result.inferable.map((i) => ({
      rule: 'leyyo.cli.infer',
      file: path.join(folder, `${i.file}:${String(i.line)}`),
      message: i.message,
      isFixable: false,
      isWarning: true as const,
    })),
  ];
}

/**
 * What `leyyo fill` would do in a package: an empty `@Field()` (or `@Dto()` of a generic class)
 * and a type it cannot write are problems; a written type that does not fit the TypeScript type
 * is a warning.
 */
function fillFindings(dir: string, folder: string, deps: readonly Manifest[]): Finding[] {
  const result = fillTypes(dir, deps);
  const where = (c: { readonly class: string; readonly member: string | undefined }): string =>
    c.member === undefined ? c.class : `${c.class}.${c.member}`;
  return [
    ...result.changes.map((c) => ({
      rule: 'leyyo.cli.fill',
      file: path.join(folder, c.file),
      message: `@${c.decorator} of ${where(c)} is empty; leyyo fill writes ${c.after}`,
      isFixable: false,
    })),
    ...result.problems.map((p) => ({
      rule: 'leyyo.cli.fill',
      file: path.join(folder, p.file),
      message: `@Field() of ${where(p)}: ${p.message}`,
      isFixable: false,
    })),
    ...result.mismatches.map((m) => ({
      rule: 'leyyo.cli.fill',
      file: path.join(folder, m.file),
      message: `@Field('${m.before ?? ''}') of ${where(m)} does not fit its TypeScript type ${m.after}; leyyo fill --update writes it`,
      isFixable: false,
      isWarning: true as const,
    })),
  ];
}
