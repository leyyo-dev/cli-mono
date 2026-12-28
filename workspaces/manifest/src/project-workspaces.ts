import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { packageJson } from './package-json.ts';

/**
 * The workspaces of a monorepo: the one place that reads the `workspaces` of a root package.json
 * (cli-1087). It takes the list as npm does: folders, globs (`packages/*`), or `{ packages }`.
 */
export interface ProjectWorkspaces {
  /** Whether the package.json in `dir` has workspaces. */
  isRoot(dir: string): boolean;
  /**
   * The folders of the workspaces, relative to `root` with `/`: an entry as it is written, a glob
   * as the folders it matches that have a package.json, in name order. Empty without workspaces.
   * `declared` gives the `workspaces` of another state of the project (a commit).
   * @throws {DeveloperError} `leyyo.cli.version.workspace-negation` for an entry that starts with
   * `!`, which npm does not take either.
   */
  foldersOf(root: string, declared?: unknown): string[];
  /** The folders of the packages of a project, absolute: its workspaces, or `root` itself. */
  dirsOf(root: string): string[];
  /** The nearest folder at or above `dir` whose package.json has workspaces. */
  rootOf(dir: string): string | undefined;
  /**
   * The folders (relative to `root`) of the workspaces `name` names: the one at that path from the
   * root (`workspaces/base`), else the one of that package (`@acme/shop`), else every one whose
   * folder has that name (`base`). None or several: the caller says so, it never takes the first.
   */
  named(root: string, name: string): string[];
}

/** The characters that make a workspace entry a glob (`packages/*`). */
const GLOB = /[*?[\]{}]/;

class ProjectWorkspacesImpl implements ProjectWorkspaces {
  isRoot(dir: string): boolean {
    return packageJson.read(dir)?.workspaces !== undefined;
  }

  foldersOf(root: string, declared: unknown = packageJson.read(root)?.workspaces): string[] {
    return this._entriesOf(declared).flatMap((entry) => {
      if (entry.startsWith('!')) {
        throw new DeveloperError(
          'leyyo.cli.version.workspace-negation',
          `The workspace entry ${entry} of ${root} excludes; the CLI reads only folders and globs`,
          {
            root,
            workspace: entry,
            hint: 'npm takes folders and globs in "workspaces"; an entry that excludes others has no meaning there, so the packages of the project could not be told.',
            fix: 'List the workspaces by their folders or by a glob that matches only them ("packages/*").',
          },
        );
      }
      const folder = entry.replace(/^\.\//, '').replace(/\/+$/, '');
      if (!GLOB.test(folder)) {
        return [folder];
      }
      return fs
        .globSync(path.posix.join(folder, 'package.json'), { cwd: root })
        .map((file) => path.posix.dirname(file.split(path.sep).join('/')))
        .filter((found) => !found.split('/').includes('node_modules'))
        .sort();
    });
  }

  dirsOf(root: string): string[] {
    return this.isRoot(root) ? this.foldersOf(root).map((f) => path.join(root, f)) : [root];
  }

  rootOf(dir: string): string | undefined {
    for (let at = path.resolve(dir); ; at = path.dirname(at)) {
      if (this.isRoot(at)) {
        return at;
      }
      if (path.dirname(at) === at) {
        return undefined;
      }
    }
  }

  named(root: string, name: string): string[] {
    const wanted = name.replace(/^\.\//, '').replace(/\/+$/, '');
    const folders = this.foldersOf(root);
    for (const isNamed of [
      (f: string) => f === wanted,
      (f: string) => packageJson.read(path.join(root, f))?.name === wanted,
      (f: string) => path.posix.basename(f) === wanted,
    ]) {
      const found = folders.filter(isNamed);
      if (found.length > 0) {
        return found;
      }
    }
    return [];
  }

  private _entriesOf(declared: unknown): string[] {
    const list = Array.isArray(declared)
      ? (declared as unknown[])
      : ((declared as { packages?: unknown } | null | undefined)?.packages ?? []);
    return Array.isArray(list) ? list.filter((w): w is string => typeof w === 'string') : [];
  }
}

/** The workspaces of a monorepo. */
export const projectWorkspaces: ProjectWorkspaces = new ProjectWorkspacesImpl();
