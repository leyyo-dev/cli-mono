import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import {
  errorTexts,
  packageJson,
  packageTypes,
  projectWorkspaces,
  type PackageJsonFile,
} from '@leyyo/cli-manifest';
import { projectLayout, sourceNames } from '@leyyo/cli-manifest/names';
import type { Draft } from './draft.ts';
import { ENTRY_FILE, entryImports } from '../local/entry-imports.ts';
import { testIds } from './test-ids.ts';

/**
 * The package that `leyyo generate` writes into: the folder of the nearest package.json, or
 * the workspace `-w` names when that is the root of a monorepo.
 */
export class Workspace {
  /** The folder of its package.json. */
  readonly dir: string;
  /** The package name. */
  readonly name: string;
  /** Whether it is a published component, so new code is exported from `src/index.ts`. */
  readonly isPublished: boolean;
  /**
   * Whether the texts of its errors and validators go to `src/assets/i18n/en.json` too, beside
   * the message in the code: a component, or a package that uses the i18n packages
   * (`errorTexts` of `@leyyo/cli-manifest`, cli-461).
   */
  readonly hasErrorTexts: boolean;
  private readonly _json: PackageJsonFile;

  constructor(dir: string, json: PackageJsonFile) {
    this.dir = dir;
    this._json = json;
    this.name = json.name ?? path.basename(dir);
    this.isPublished = json.private !== true && packageTypes.isComponent(json);
    this.hasErrorTexts = errorTexts.isKept(json);
  }

  /**
   * Finds the package of `pwd`: the workspace `workspace` of its monorepo when it is given (a path
   * from the root, the folder name or the package name), also inside another workspace; else the
   * nearest folder with a package.json.
   * @throws {DeveloperError} `leyyo.cli.project.not-found`, `leyyo.cli.generate.no-workspace`
   * (at the root of a monorepo without `-w`), `leyyo.cli.generate.unknown-workspace`.
   */
  static find(pwd: string, workspace: string | undefined): Workspace {
    for (let dir = path.resolve(pwd); ; dir = path.dirname(dir)) {
      const json = packageJson.read(dir);
      if (json !== undefined) {
        const root = json.workspaces === undefined ? projectWorkspaces.rootOf(dir) : dir;
        if (root !== undefined && (root === dir || workspace !== undefined)) {
          return Workspace._child(root, workspace);
        }
        if (workspace !== undefined && ![json.name, path.basename(dir)].includes(workspace)) {
          throw unknownWorkspace(workspace, []);
        }
        return new Workspace(dir, json);
      }
      if (path.dirname(dir) === dir) {
        throw new DeveloperError(
          'leyyo.cli.project.not-found',
          `No package.json in ${pwd} or above`,
          {
            pwd,
            hint: 'The command works on the package of the current folder: the nearest folder with a package.json.',
            fix: 'Run the command inside a package or monorepo folder, or create a project first: leyyo new <name>.',
          },
        );
      }
    }
  }

  /**
   * The root of the monorepo `pwd` is in: the nearest folder whose package.json has workspaces.
   * @throws {DeveloperError} `leyyo.cli.generate.no-monorepo`.
   */
  static root(pwd: string): Workspace {
    const dir = projectWorkspaces.rootOf(pwd);
    if (dir === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-monorepo',
        `No monorepo root at or above ${pwd}`,
        {
          pwd,
          hint: 'Without -w the command covers every workspace, so it needs the monorepo root: a package.json with workspaces.',
          fix: 'Run it inside a monorepo, or name the package folder with -w <workspace>.',
        },
      );
    }
    return new Workspace(dir, packageJson.need(dir));
  }

  /** The folders of its workspaces, relative to it (`workspaces/base`); empty for a package. */
  get workspaces(): readonly string[] {
    return projectWorkspaces.foldersOf(this.dir, this._json.workspaces ?? []);
  }

  private static _child(root: string, workspace: string | undefined): Workspace {
    const workspaces = projectWorkspaces.foldersOf(root);
    if (workspace === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-workspace',
        `Run it in a workspace or name one with -w: ${workspaces.join(', ')}`,
        {
          workspaces,
          hint: 'At the root of a monorepo the command does not guess which workspace the new code belongs to.',
          fix: `cd into the workspace folder, or add -w with one of them: -w ${path.basename(workspaces[0] ?? 'base')}.`,
        },
      );
    }
    const [folder, ...others] = projectWorkspaces.named(root, workspace);
    const json = folder === undefined ? undefined : packageJson.read(path.join(root, folder));
    if (folder === undefined || json === undefined || others.length > 0) {
      throw unknownWorkspace(workspace, others.length > 0 ? [folder ?? '', ...others] : workspaces);
    }
    return new Workspace(path.join(root, folder), json);
  }

  /** A path inside `src`. */
  src(...parts: string[]): string {
    return path.join(this.dir, 'src', ...parts);
  }

  /** The TypeScript files of `src` (not `src/assets`), on disk and drafted. */
  sources(draft: Draft): string[] {
    const src = this.src();
    const onDisk = fs.existsSync(src)
      ? fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).map((f) => path.join(src, f))
      : [];
    const drafted = draft.files.map((f) => f.file);
    const assets = this.src('assets') + path.sep;
    return [...new Set([...onDisk, ...drafted])].filter(
      (f) => f.startsWith(src + path.sep) && f.endsWith('.ts') && !f.startsWith(assets),
    );
  }

  /**
   * The npm command that adds packages to it: `npm i @leyyo/broker`, with `-w <name>` only inside a
   * monorepo (a folder above has a package.json with workspaces), where npm needs it (cli-463).
   */
  installOf(packages: string): string {
    return this._isInMonorepo() ? `npm i ${packages} -w ${this.name}` : `npm i ${packages}`;
  }

  private _isInMonorepo(): boolean {
    return projectWorkspaces.rootOf(path.dirname(this.dir)) !== undefined;
  }

  /** Whether the package depends on `name` in any way (dependencies, peer, dev). */
  uses(name: string): boolean {
    const { dependencies, peerDependencies, devDependencies } = this._json;
    return [dependencies, peerDependencies, devDependencies].some((r) => r?.[name] !== undefined);
  }

  /**
   * The range the package gives `name`: of its dependencies, else of its peer dependencies, else
   * of its dev dependencies; `undefined` when it does not depend on it.
   */
  rangeOf(name: string): string | undefined {
    const { dependencies, peerDependencies, devDependencies } = this._json;
    return dependencies?.[name] ?? peerDependencies?.[name] ?? devDependencies?.[name];
  }

  /**
   * The namespace file of the package, drafted or on disk: `src/leyyo/namespace.ts`, or
   * `src/namespace.ts` in a package that has not moved; where a new one goes when there is none
   * (`projectLayout` of `@leyyo/cli-manifest`).
   */
  namespaceFile(draft: Draft): string {
    return path.join(
      this.dir,
      projectLayout.namespaceIn(this.dir, (file) => draft.exists(file)),
    );
  }

  /**
   * The FQN prefix of the namespace file (`defineNamespace('velo.sales')` → `velo.sales`; for
   * `defineNamespace()` the one derived from the package name, common-220), read
   * by `sourceNames.fqnPrefixOf` of `@leyyo/cli-manifest/names`, as `@leyyo/cli-eslint`,
   * `@leyyo/cli-ts` and the manifest reader read it.
   * @throws {DeveloperError} `leyyo.cli.generate.no-fqn` without the file or its prefix.
   */
  fqnPrefix(draft: Draft): string {
    const file = this.namespaceFile(draft);
    const place = path.relative(this.dir, file).split(path.sep).join('/');
    const prefix = sourceNames.fqnPrefixOf(draft.read(file) ?? '', this.name);
    if (prefix === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-fqn',
        `No FQN prefix in ${place}; create it with: leyyo generate fqn <prefix>`,
        {
          file,
          hint: `Generated code names its classes by FQN, whose prefix comes from defineNamespace(...) in ${place}.`,
          fix: `Create the file: leyyo generate fqn velo.sales; or write export const FQN = defineNamespace('velo.sales'); in ${place}.`,
        },
      );
    }
    return prefix;
  }

  /** The import specifier of `target` in a file at `from`: `../namespace.ts`, `./order.api.ts`. */
  specifier(from: string, target: string): string {
    const relative = path.relative(path.dirname(from), target).split(path.sep).join('/');
    return relative.startsWith('.') ? relative : `./${relative}`;
  }

  /**
   * The specifier a test imports `file` with: the package name for a published package (its
   * code is exported from `src/index.ts`), the relative path otherwise.
   */
  testSpecifier(test: string, file: string): string {
    return this.isPublished ? this.name : this.specifier(test, file);
  }

  /**
   * Imports `file` in the entry of an application (`src/main.ts`), so the module loads and its
   * class registers (a controller is served only once its module is imported); a published package
   * exports it instead (`addExport`).
   * @returns Whether the entry imports it now; `false` for a package or without an entry.
   */
  addEntryImport(draft: Draft, file: string): boolean {
    const entry = path.join(this.dir, ENTRY_FILE);
    if (this.isPublished || !draft.exists(entry)) {
      return false;
    }
    const spec = this.specifier(entry, file);
    draft.edit(entry, (current) => entryImports.withImport(current ?? '', spec) ?? current ?? '');
    return true;
  }

  /**
   * Adds `export { names } from './file.ts';` to `src/index.ts`, in the order of the paths; names
   * of a file it exports already join that line. A type is written `type X`.
   */
  addExport(draft: Draft, file: string, names: readonly string[]): void {
    if (!this.isPublished) {
      return;
    }
    const index = this.src('index.ts');
    const from = this.specifier(index, file);
    draft.edit(index, (current) => {
      const eol = (current ?? '').includes('\r\n') ? '\r\n' : '\n';
      const lines = (current ?? '').split(/\r?\n/);
      if (lines.at(-1) === '') {
        lines.pop();
      }
      // An export may span lines (Prettier breaks a long one): each is taken whole.
      const exports = exportsOf(lines);
      const same = exports.find((e) => fromOf(e.text) === from);
      if (same !== undefined) {
        const old = /\{([^}]*)\}/.exec(same.text)?.[1] ?? '';
        const all = new Set([...old.split(',').map((n) => n.trim()), ...names]);
        lines.splice(
          same.start,
          same.end - same.start + 1,
          exportLine(
            [...all].filter((n) => n !== ''),
            from,
          ),
        );
        return `${lines.join(eol)}${eol}`;
      }
      const line = exportLine(names, from);
      const after = exports.find((e) => fromOf(e.text) > from);
      const last = exports.at(-1);
      if (after !== undefined || last !== undefined) {
        lines.splice(after !== undefined ? after.start : (last?.end ?? -1) + 1, 0, line);
      } else {
        // The first export: one blank line after the imports.
        while (lines.at(-1) === '') {
          lines.pop();
        }
        lines.push(...(lines.length > 0 ? [''] : []), line);
      }
      return `${lines.join(eol)}${eol}`;
    });
  }

  /**
   * Adds a side-effect import (`import './literals.ts';`) to `src/index.ts` of a published
   * package, after its other side-effect imports, unless it is there.
   */
  addSideImport(draft: Draft, file: string): void {
    if (!this.isPublished) {
      return;
    }
    const index = this.src('index.ts');
    const line = `import '${this.specifier(index, file)}';`;
    draft.edit(index, (current) => {
      const eol = (current ?? '').includes('\r\n') ? '\r\n' : '\n';
      const lines = (current ?? '').split(/\r?\n/);
      if (lines.includes(line)) {
        return current ?? '';
      }
      const last = lines.findLastIndex((l) => /^import '[^']+';$/.test(l));
      lines.splice(last + 1, 0, line);
      return lines.join(eol);
    });
  }

  /**
   * Adds an English text to `src/assets/i18n/en.json`: `key` of the root key `root` (`txt`); the
   * keys of the root are sorted unless `isSorted` is `false` (the values of a literal keep their
   * order).
   */
  addText(draft: Draft, root: string, key: string, text: string, isSorted = true): void {
    draft.edit(this.src('assets', 'i18n', 'en.json'), (current) => {
      const texts = (current === undefined ? {} : JSON.parse(current)) as Record<
        string,
        Record<string, string> | undefined
      >;
      const entity = { ...texts[root], [key]: text };
      const entries = Object.entries(entity);
      texts[root] = Object.fromEntries(
        isSorted ? entries.sort(([a], [b]) => a.localeCompare(b, 'en')) : entries,
      );
      return `${JSON.stringify(texts, null, 2)}\n`;
    });
  }

  /**
   * The titles of new tests, numbered where the repository numbers them (`testIds.titles`); the
   * files of this run count too, and a dry run never moves the counter of the org.
   */
  testTitles(draft: Draft, names: readonly string[], isDryRun = false): string[] {
    return testIds.titles(this.dir, names, { drafted: draft.files, isDryRun });
  }
}

/** The error for a `-w` that names no workspace, or several (`among` are the ones to choose from). */
function unknownWorkspace(workspace: string, among: readonly string[]): DeveloperError {
  return new DeveloperError(
    'leyyo.cli.generate.unknown-workspace',
    `No workspace ${workspace}, or more than one`,
    {
      workspace,
      workspaces: among,
      hint: '-w takes a path of the root package.json workspaces (workspaces/base), a package name (@acme/shop) or a folder name (base) that only one workspace has.',
      fix:
        among.length === 0
          ? 'Leave -w out: the project is one package.'
          : `Use one of: ${among.join(', ')}; or add the folder to workspaces in the root package.json.`,
    },
  );
}

/** `export { a, type B } from './x.ts';`, the names in order (a type by its name). */
function exportLine(names: readonly string[], from: string): string {
  const key = (name: string): string => name.replace(/^type\s+/, '');
  const sorted = [...names].sort((a, b) => key(a).localeCompare(key(b), 'en'));
  return `export { ${sorted.join(', ')} } from '${from}';`;
}

/**
 * The `export` statements of a file, each with its first and last line and its text joined: a
 * statement ends at the line with its `;`.
 */
function exportsOf(
  lines: readonly string[],
): { readonly start: number; readonly end: number; readonly text: string }[] {
  const found: { start: number; end: number; text: string }[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (!(lines[index] ?? '').startsWith('export ')) {
      continue;
    }
    const start = index;
    while (index < lines.length - 1 && !(lines[index] ?? '').trimEnd().endsWith(';')) {
      index++;
    }
    found.push({ start, end: index, text: lines.slice(start, index + 1).join(' ') });
  }
  return found;
}

/** The path of an `export ... from '...'` statement, to keep the exports in order. */
function fromOf(line: string): string {
  return /from\s+['"]([^'"]+)['"]/.exec(line)?.[1] ?? '';
}
