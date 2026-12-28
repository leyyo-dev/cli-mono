import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError, namespaceTool } from '@leyyo/core';
import {
  packageJson,
  packageNamespace,
  projectLayout,
  projectWorkspaces,
} from '@leyyo/cli-manifest';
import { namespaceText, type Kind, type KindInput } from './kind.ts';
import { kebabOf, sentenceOf, wordsOf } from './names.ts';

/** The package types a workspace can have (`key`). */
const TYPES = ['x-be-component', 'x-nj-component', 'x-js-component', 'x-bare-app', 'x-nest-app'];

/** The config files a new workspace copies from its sibling as they are. */
const COPIED = ['tsconfig.json', 'tsconfig.build.json', 'vitest.config.ts'];

type Json = Record<string, unknown>;

/** The workspace a new one copies its setup from: `--like`, one of the same type, or the first. */
function siblingOf(input: KindInput, type: string): string {
  const { workspace } = input;
  const like = input.options['like'];
  const folders = workspace.workspaces.filter((w) =>
    fs.existsSync(path.join(workspace.dir, w, 'package.json')),
  );
  const found =
    like !== undefined
      ? projectWorkspaces.named(workspace.dir, like)[0]
      : (folders.find((w) =>
          ((packageJson.need(path.join(workspace.dir, w)).keywords ?? []) as string[]).includes(
            type,
          ),
        ) ?? folders[0]);
  if (found === undefined) {
    throw new DeveloperError(
      'leyyo.cli.generate.no-sibling',
      'A new workspace copies its setup from another one; none found',
      {
        like,
        workspaces: workspace.workspaces,
        hint: 'A new workspace copies package.json and its configs from an existing workspace (--like, one of its type, or the first).',
        fix:
          like === undefined
            ? 'Create the first workspace by hand (or with leyyo new), then generate the next one.'
            : `Name an existing workspace with --like: ${workspace.workspaces.join(', ') || 'none yet'}.`,
      },
    );
  }
  return found;
}

/** The package.json of a new workspace, made from its sibling's. */
function packageOf(
  sibling: Json,
  name: string,
  folder: string,
  type: string,
  doc: string,
  peers: Json,
  coreRange: string | undefined,
): Json {
  const isTypes = name.endsWith('-types');
  const isApp = type.endsWith('-app');
  const language = ((sibling['keywords'] ?? []) as string[]).filter((k) =>
    ['leyyo', 'typescript', 'javascript'].includes(k),
  );
  const core = (deps: unknown): Json | undefined => {
    const range = (deps as Json | undefined)?.['@leyyo/core'];
    const kept = isTypes || range === undefined ? {} : { '@leyyo/core': range };
    const all = { ...peers, ...kept };
    return Object.keys(all).length === 0 ? undefined : all;
  };
  const exports = sibling['exports'] as Json | undefined;
  const json: Json = {};
  for (const [key, value] of Object.entries(sibling)) {
    switch (key) {
      case 'name':
        json[key] = name;
        break;
      case 'description':
        json[key] = doc;
        break;
      case 'keywords':
        json[key] = [...language, type, 'x-mr-child'];
        break;
      case 'repository':
        json[key] = { ...(value as Json), directory: folder };
        break;
      case 'exports':
        if (!isApp && exports?.['.'] !== undefined) {
          json[key] = { '.': exports['.'] };
        }
        break;
      case 'files':
        if (!isApp) {
          json[key] = value;
        }
        break;
      case 'peerDependencies':
      case 'devDependencies': {
        const kept = core(value);
        if (kept !== undefined) {
          json[key] = kept;
        }
        break;
      }
      case 'dependencies':
      case 'bin':
      case 'private':
        break;
      default:
        json[key] = value;
    }
  }
  if (json['description'] === undefined) {
    const { name: own, ...rest } = json;
    return packageOfRest({ name: own ?? name, description: doc, ...rest }, isApp, core, coreRange);
  }
  return packageOfRest(json, isApp, core, coreRange);
}

/** Adds the dependencies a sibling did not have, and `private` for an app. */
function packageOfRest(
  json: Json,
  isApp: boolean,
  core: (deps: unknown) => Json | undefined,
  coreRange: string | undefined,
): Json {
  // A sibling without dependencies (a types package) still gives the others theirs.
  for (const key of ['peerDependencies', 'devDependencies']) {
    if (json[key] === undefined) {
      const kept = core({ '@leyyo/core': coreRange });
      if (kept !== undefined) {
        json[key] = kept;
      }
    }
  }
  return isApp ? { ...json, private: true } : json;
}

/**
 * The `{name}` of the monorepo (leyyo `mon.1`): its root package name or folder without the scope
 * and `-mono`; `undefined` when neither ends with `-mono`.
 */
function monoNameOf(rootDir: string): string | undefined {
  const file = path.join(rootDir, 'package.json');
  const value = fs.existsSync(file)
    ? ({ ...packageJson.need(path.dirname(file)) } as Json)['name']
    : undefined;
  const named = typeof value === 'string' ? value : '';
  for (const candidate of [named.replace(/^@[^/]+\//, ''), path.basename(rootDir)]) {
    if (candidate.endsWith('-mono') && candidate.length > '-mono'.length) {
      return candidate.slice(0, -'-mono'.length);
    }
  }
  return undefined;
}

/** The type of a sub-project by its role (`mon.2`), when `--type` is left out. */
function typeOfRole(role: string): string {
  switch (role) {
    case 'types':
    case 'js':
      return 'x-js-component';
    case 'service':
    case 'manager':
      // A leyyo manager is a leyyo application too, never NestJS (mon.2.6.2).
      return 'x-bare-app';
    default:
      return 'x-be-component';
  }
}

/** The range of `@leyyo/core` the workspaces of the root use, if any does. */
function coreRangeOf(rootDir: string, folders: readonly string[]): string | undefined {
  for (const w of folders) {
    const file = path.join(rootDir, w, 'package.json');
    if (!fs.existsSync(file)) {
      continue;
    }
    const json = { ...packageJson.need(path.dirname(file)) } as Json;
    for (const key of ['peerDependencies', 'dependencies', 'devDependencies']) {
      const range = (json[key] as Json | undefined)?.['@leyyo/core'];
      if (typeof range === 'string') {
        return range;
      }
    }
  }
  return undefined;
}

/**
 * The FQN prefix of a new workspace: the one of the monorepo and its role, `leyyo.legacy.ftp` for
 * `@leyyo/legacy-ftp` in `legacy-mono`, the prefix its config token has. The prefix of the monorepo
 * is the one its base package (`@leyyo/legacy`) has, else the one derived from that name. A package
 * named otherwise has the one derived from its own name; `undefined` when that is no valid prefix.
 */
function prefixOf(
  rootDir: string,
  folders: readonly string[],
  name: string,
  mono: string | undefined,
): string | undefined {
  const [, scope = '', plain = name] = /^(@[^/]+\/)?(.+)$/.exec(name) ?? [];
  const base = `${scope}${mono ?? ''}`;
  const derived = (value: string): string | undefined => {
    try {
      return namespaceTool.derive(value);
    } catch {
      // Every other failure is impossible here: the name only gives no prefix (`2fa`).
      return undefined;
    }
  };
  if (mono === undefined || !plain.startsWith(`${mono}-`)) {
    return derived(name);
  }
  const folder = folders.find((w) => packagesOf(rootDir, [w])[0] === base);
  const head =
    (folder === undefined ? undefined : packageNamespace.of(path.join(rootDir, folder))?.prefix) ??
    derived(base);
  const role = derived(plain.slice(mono.length + 1));
  return head === undefined || role === undefined ? undefined : `${head}.${role}`;
}

/** The package names of the workspaces of the root. */
function packagesOf(rootDir: string, folders: readonly string[]): string[] {
  return folders.flatMap((w) => {
    const file = path.join(rootDir, w, 'package.json');
    return fs.existsSync(file)
      ? [String(({ ...packageJson.need(path.dirname(file)) } as Json)['name'])]
      : [];
  });
}

/**
 * A new workspace of a monorepo, `{name}-{role}` in `workspaces/{role}` (leyyo `mon.1`):
 * `leyyo generate workspace contracts` (or `sales-contracts`) in `sales-mono`.
 */
const workspaceKind: Kind = {
  description: `A new workspace {name}-<role> of the monorepo in workspaces/<role>, set up like a sibling: [--type ${TYPES.join('|')}] [--like <workspace>] [--package @scope/name] [--doc "<leyyo.core.PlainText>"]`,
  isRoot: true,
  /**
   *
   */
  run: (input) => {
    const { workspace: root, draft } = input;
    const mono = monoNameOf(root.dir);
    const given = kebabOf(wordsOf(input.name));
    // The role alone names the folder; the package is `{name}-{role}` (mon.1).
    const folderName =
      mono !== undefined && given.startsWith(`${mono}-`) ? given.slice(mono.length + 1) : given;
    const words = wordsOf(mono === undefined ? folderName : `${mono}-${folderName}`);
    const type = input.options['type'] ?? typeOfRole(folderName);
    if (!TYPES.includes(type)) {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-value',
        `A workspace type is one of ${TYPES.join(', ')}`,
        {
          type,
          hint: 'The type goes into the keywords of the new package.json (leyyo key) and decides what it is set up as.',
          fix: `Use one of them: --type ${TYPES.join('|')}; leave --type out for x-be-component.`,
        },
      );
    }
    const siblingFolder = siblingOf(input, type);
    const siblingDir = path.join(root.dir, siblingFolder);
    const sibling = { ...packageJson.need(siblingDir) } as Json;
    const folder = path.posix.join(path.posix.dirname(siblingFolder), folderName);
    const dir = path.join(root.dir, folder);
    const scope = /^(@[^/]+)\//.exec(String(sibling['name']))?.[1];
    const base = kebabOf(words);
    const name = input.options['package'] ?? (scope === undefined ? base : `${scope}/${base}`);
    const doc = input.options['doc'] ?? sentenceOf(words);
    const isTypes = name.endsWith('-types');
    // contracts (and every other backend part) build on the types of the monorepo (mon.2.2.4).
    const typesPackage =
      scope !== undefined && mono !== undefined ? `${scope}/${mono}-types` : undefined;
    const peers: Json =
      !isTypes &&
      typesPackage !== undefined &&
      packagesOf(root.dir, root.workspaces).includes(typesPackage)
        ? { [typesPackage]: '*' }
        : {};
    draft.create(
      path.join(dir, 'package.json'),
      `${JSON.stringify(packageOf(sibling, name, folder, type, doc, peers, coreRangeOf(root.dir, root.workspaces)), null, 2)}\n`,
    );
    for (const file of COPIED) {
      const source = path.join(siblingDir, file);
      if (fs.existsSync(source)) {
        draft.create(path.join(dir, file), fs.readFileSync(source, 'utf8'));
      }
    }
    if (isTypes) {
      draft.create(path.join(dir, 'src', 'index.ts'), 'export {};\n');
    } else {
      draft.create(path.join(dir, 'src', 'index.ts'), "import './leyyo/guard.ts';\n");
      draft.create(
        path.join(dir, projectLayout.current.guard),
        `import { packageGuard } from '@leyyo/core';\n\npackageGuard.register('${name}', import.meta.url);\n`,
      );
      const prefix = prefixOf(root.dir, root.workspaces, name, mono);
      if (prefix === undefined) {
        input.notes.push(
          `no namespace: ${name} gives no valid FQN prefix; write one with leyyo generate fqn <prefix> -w ${folderName}`,
        );
      } else {
        draft.create(path.join(dir, projectLayout.current.namespace), namespaceText(prefix));
      }
    }
    draft.create(path.join(dir, 'src', 'assets', '.gitkeep'), '');
    draft.create(path.join(dir, 'README.md'), `# ${name}\n\n${doc}\n`);
    draft.edit(path.join(root.dir, 'package.json'), (current) => {
      const json = JSON.parse(current ?? '{}') as Json;
      if (projectWorkspaces.foldersOf(root.dir).includes(folder)) {
        throw new DeveloperError('leyyo.cli.generate.exists', `${folder} is a workspace already`, {
          file: folder,
          hint: 'The root package.json lists this folder in workspaces already; a workspace is created once.',
          fix: 'Pick another name, or remove the old folder and its entry in workspaces first.',
        });
      }
      // A glob (`packages/*`) takes the new folder in already.
      const list = Array.isArray(json['workspaces']) ? (json['workspaces'] as string[]) : [];
      if (!list.some((w) => path.posix.matchesGlob(folder, w))) {
        json['workspaces'] = [...list, folder];
      }
      return `${JSON.stringify(json, null, 2)}\n`;
    });
    input.notes.push(
      `set up like ${siblingFolder}; then: npm install${type === 'x-js-component' ? ', and check the ESM build of an x-js-component' : ''}`,
    );
  },
};

/** A test file of its own: `leyyo generate test order-flow --cases "lists the orders,adds one"`. */
const test: Kind = {
  description: 'A test file test/<name>.test.ts with its cases as todos: [--cases "a,b"]',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const { workspace, draft } = input;
    const cases = (input.options['cases'] ?? sentenceOf(words).toLowerCase())
      .split(',')
      .map((c) => c.trim().replaceAll("'", "\\'"))
      .filter((c) => c !== '');
    const titles = workspace.testTitles(draft, cases, input.isDryRun === true);
    draft.create(
      path.join(workspace.dir, 'test', `${kebabOf(words)}.test.ts`),
      [
        `import { describe, test } from 'vitest';`,
        '',
        `describe('${words.join(' ')}', () => {`,
        ...titles.map((title) => `  test.todo('${title}');`),
        '});',
        '',
      ].join('\n'),
    );
  },
};

/** The kinds of the project itself: tests and workspaces. */
export const projectKinds: Readonly<Record<string, Kind>> = { test, workspace: workspaceKind };
