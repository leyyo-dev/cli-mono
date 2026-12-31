import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import {
  dependencyManifests,
  packageJson,
  packageTypes,
  projectWorkspaces,
  readManifest,
  type Manifest,
} from '@leyyo/cli-manifest';
import { Workspace } from '../generate/workspace.ts';

/**
 * The packages a command works on, the same for every command that takes `-w` (`extract`, `build`,
 * `fill`, `list`, `codemod`, the MCP server): the package the folder is in, the workspace `-w`
 * names, or every workspace at the root of a monorepo.
 */
export interface SelectedPackages {
  /**
   * The folders of the packages with sources (`src`), absolute.
   * @throws {DeveloperError} `leyyo.cli.generate.unknown-workspace` for a `-w` that names none,
   * `leyyo.cli.project.not-found` outside a project, `leyyo.cli.project.no-sources` when no package
   * has sources: a command that did nothing would look like one that found nothing wrong.
   */
  dirs(pwd: string, workspace: string | undefined): string[];
  /**
   * The folders of `dirs` that leyyo builds (`build`, `extract`, `sync`): at the root of a monorepo
   * the Angular workspaces are passed over, the Angular CLI builds those.
   * @throws {DeveloperError} those of `dirs`, and `leyyo.cli.project.angular` when only Angular
   * packages are left (`-w`, or the folder of one).
   */
  builtDirs(pwd: string, workspace: string | undefined): string[];
  /** The manifests of package folders, one per package, with their dependencies' when asked. */
  manifests(dirs: readonly string[], shouldIncludeDeps: boolean): Manifest[];
}

class SelectedPackagesImpl implements SelectedPackages {
  dirs(pwd: string, workspace: string | undefined): string[] {
    const isAll = workspace === undefined && projectWorkspaces.isRoot(this._packageOf(pwd));
    const all = isAll
      ? projectWorkspaces.dirsOf(this._packageOf(pwd))
      : [Workspace.find(pwd, workspace).dir];
    const dirs = all.filter((d) => fs.existsSync(path.join(d, 'src')));
    if (dirs.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.project.no-sources',
        `No package with a src folder in ${pwd}${workspace === undefined ? '' : ` for -w ${workspace}`}`,
        {
          pwd,
          workspace,
          packages: all,
          hint: 'The command reads the sources of a package, below its src folder; at the root of a monorepo it takes every workspace of package.json that has one.',
          fix: 'Run it in a package with sources, or correct the "workspaces" of the root package.json.',
        },
      );
    }
    return dirs;
  }

  builtDirs(pwd: string, workspace: string | undefined): string[] {
    const all = this.dirs(pwd, workspace);
    const dirs = all.filter((d) => !packageTypes.isAngular(packageJson.need(d)));
    if (dirs.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.project.angular',
        `Only Angular packages in ${pwd}${workspace === undefined ? '' : ` for -w ${workspace}`}`,
        {
          pwd,
          workspace,
          packages: all,
          hint: 'The Angular CLI builds an x-ng-app or x-ng-component package, so it has no manifest and no generated files of leyyo.',
          fix: 'Run the command for a workspace leyyo builds, or correct the type keyword of the package.json.',
        },
      );
    }
    return dirs;
  }

  manifests(dirs: readonly string[], shouldIncludeDeps: boolean): Manifest[] {
    const byName = new Map<string, Manifest>();
    for (const manifest of dirs.map((d) => readManifest(d))) {
      byName.set(manifest.package.name, manifest);
    }
    if (shouldIncludeDeps) {
      for (const dep of dirs.flatMap((d) => dependencyManifests(d))) {
        if (!byName.has(dep.package.name)) {
          byName.set(dep.package.name, dep);
        }
      }
    }
    return [...byName.values()];
  }

  /** The nearest folder at or above `pwd` with a package.json, `pwd` itself without one. */
  private _packageOf(pwd: string): string {
    for (let at = path.resolve(pwd); ; at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, 'package.json'))) {
        return at;
      }
      if (path.dirname(at) === at) {
        return path.resolve(pwd);
      }
    }
  }
}

/** The packages a command works on. */
export const selectedPackages: SelectedPackages = new SelectedPackagesImpl();
