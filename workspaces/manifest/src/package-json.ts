import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { dependencyFile } from './dependency-file.ts';
import { jsonFile } from './json-file.ts';

/** What the CLI reads of a package.json; every other field is kept as it is. */
export interface PackageJsonFile {
  readonly name?: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly type?: string;
  readonly keywords?: readonly string[];
  readonly workspaces?: unknown;
  readonly readmeBanner?: { readonly text?: string };
  readonly main?: string;
  readonly exports?: unknown;
  readonly types?: unknown;
  readonly bin?: unknown;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly scripts?: Readonly<Record<string, unknown>>;
}

/** A package.json that is no JSON, and where. */
export interface BrokenPackageJson {
  /** Relative to the folder it was asked from, with `/`: `workspaces/base/package.json`. */
  readonly file: string;
  readonly line: number;
  readonly column: number;
  /** What the parser says. */
  readonly reason: string;
}

/**
 * The package.json files of the project itself: the one place they are read (common-2069,
 * cli-1087). A missing one is `undefined`; a broken one is an error that names its line, never a
 * missing one: a command that took it for missing answered for another project than the one on
 * disk. The files of installed packages are read with `dependencyFile`.
 */
export interface PackageJson {
  /**
   * The package.json in the folder `dir`; `undefined` without one.
   * @throws {DeveloperError} `leyyo.cli.project.broken-json` for one that is no JSON object.
   */
  read(dir: string): PackageJsonFile | undefined;
  /**
   * The package.json in the folder `dir`, which has to have one.
   * @throws {DeveloperError} `leyyo.cli.project.not-found` without one,
   * `leyyo.cli.project.broken-json` for one that is no JSON object.
   */
  need(dir: string): PackageJsonFile;
  /** What is wrong with the JSON of `file` below `root`; `undefined` when it is missing or fine. */
  problemOf(root: string, file: string): BrokenPackageJson | undefined;
}

class PackageJsonImpl implements PackageJson {
  read(dir: string): PackageJsonFile | undefined {
    const file = path.join(dir, 'package.json');
    const json = jsonFile.read(file);
    if (json !== undefined || !fs.existsSync(file)) {
      return json;
    }
    const broken = this.problemOf(dir, 'package.json') ?? {
      file: 'package.json',
      line: 1,
      column: 1,
      reason: 'it holds no JSON object',
    };
    const near = path.relative(process.cwd(), file);
    const at = `${near.startsWith('..') ? file : near}:${String(broken.line)}:${String(broken.column)}`;
    throw new DeveloperError(
      'leyyo.cli.project.broken-json',
      `${at} is not valid JSON: ${broken.reason}`,
      {
        ...broken,
        file,
        hint: 'The commands read the names, the dependencies and the workspaces of the project from its package.json files.',
        fix: `Correct ${at}, then run the command again.`,
      },
    );
  }

  need(dir: string): PackageJsonFile {
    const json = this.read(dir);
    if (json === undefined) {
      throw new DeveloperError('leyyo.cli.project.not-found', `No package.json in ${dir}`, {
        dir,
        hint: 'The command works on a package: a folder with a package.json.',
        fix: 'Run the command inside a package or monorepo folder, or create a project first: leyyo new <name>.',
      });
    }
    return json;
  }

  problemOf(root: string, file: string): BrokenPackageJson | undefined {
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
}

/** The package.json files of the project itself. */
export const packageJson: PackageJson = new PackageJsonImpl();
