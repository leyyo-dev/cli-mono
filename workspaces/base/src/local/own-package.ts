import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { dependencyFile } from '@leyyo/cli-manifest';

/** A package.json of the project that is no JSON, and where. */
interface BrokenPackage {
  /** Relative to the root, with `/`: `workspaces/base/package.json`. */
  readonly file: string;
  readonly line: number;
  readonly column: number;
  /** What the parser says. */
  readonly reason: string;
}

/**
 * The package.json files of the project itself (common-2069). A broken one of a dependency is
 * skipped with a warning; a broken one of the project is an error that names the file, since every
 * command would answer for another project than the one on disk.
 */
export interface OwnPackage {
  /** What is wrong with the JSON of `file` below `root`; `undefined` when it is missing or fine. */
  problemOf(root: string, file: string): BrokenPackage | undefined;
  /**
   * Checks the package.json of `root` and of its workspaces.
   * @throws {DeveloperError} `leyyo.cli.project.broken-json`, for the first that is no JSON
   */
  check(root: string): void;
}

class OwnPackageImpl implements OwnPackage {
  problemOf(root: string, file: string): BrokenPackage | undefined {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) {
      return undefined;
    }
    const text = fs.readFileSync(full, 'utf8');
    try {
      JSON.parse(text);
      return undefined;
    } catch (e) {
      const reason = (e instanceof Error ? e.message : String(e)).replace(
        / in JSON at position \d+.*$/s,
        '',
      );
      return {
        file: file.split(path.sep).join('/'),
        ...dependencyFile.positionOf(text, e),
        reason: reason.replaceAll(/\s+/g, ' '),
      };
    }
  }

  check(root: string): void {
    // The root first: without it there are no workspaces to read.
    const broken =
      this.problemOf(root, 'package.json') ??
      this._workspacesOf(root)
        .map((w) => this.problemOf(root, path.join(w, 'package.json')))
        .find((p) => p !== undefined);
    if (broken !== undefined) {
      const at = `${broken.file}:${String(broken.line)}:${String(broken.column)}`;
      throw new DeveloperError(
        'leyyo.cli.project.broken-json',
        `${at} is not valid JSON: ${broken.reason}`,
        {
          ...broken,
          hint: 'The commands read the names, the dependencies and the workspaces of the project from its package.json files.',
          fix: `Correct ${at}, then run the command again.`,
        },
      );
    }
  }

  private _workspacesOf(root: string): string[] {
    const file = path.join(root, 'package.json');
    if (!fs.existsSync(file)) {
      return [];
    }
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { workspaces?: unknown } | null;
    return Array.isArray(json?.workspaces)
      ? json.workspaces.filter((w): w is string => typeof w === 'string')
      : [];
  }
}

/** The package.json files of the project itself. */
export const ownPackage: OwnPackage = new OwnPackageImpl();
