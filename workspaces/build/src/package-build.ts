import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import {
  installedDir,
  packageExtract,
  packageReading,
  SINCE_FILE,
  type ExtractResult,
} from '@leyyo/cli-manifest';
import { packageAssets } from './package-assets.ts';
import { REMOVED_FILE } from './removed-ledger.ts';
import { manifestRefusals, writeManifestOf } from './write.ts';

/** The config a package compiles with, and the one of the ES modules it ships beside. */
const TSCONFIG = 'tsconfig.build.json';
const ESM_TSCONFIG = 'tsconfig.esm.json';

/** The committed files a build may write beside the generated ones. */
const COMMITTED: readonly string[] = [SINCE_FILE, REMOVED_FILE, 'package.json'];

/** Options of `packageBuild.run`. */
export interface PackageBuildOptions {
  /**
   * Changes no committed file and fails on an old one, as `leyyo extract --check`: a build in CI
   * would hide a file that was not committed.
   */
  readonly isCheck?: boolean;
  /** Takes the lines of the build: what it wrote and what it warns of. */
  readonly out?: (line: string) => void;
}

/** What a build did. */
export interface PackageBuildResult {
  /** What it extracted; `undefined` for a library that keeps no generated file. */
  readonly extracted: ExtractResult | undefined;
  /** The manifest, absolute. */
  readonly manifest: string;
}

/**
 * The build of a package, the one place its steps stand (`leyyo build`, cli-1087): extract, clear
 * `dist`, compile, copy the assets, write the manifest. What refuses the build (an empty
 * `@Field()`, a namespace that left its lock, a problem of the extraction) is said before `dist`
 * is cleared, so the last good build stays.
 */
export interface PackageBuild {
  /**
   * Builds the package in `dir`.
   * @throws {DeveloperError} `leyyo.build.refused`, `leyyo.build.no-config`,
   * `leyyo.build.no-typescript`, `leyyo.build.compile`, `leyyo.build.stale`.
   */
  run(dir: string, options?: PackageBuildOptions): PackageBuildResult;
}

class PackageBuildImpl implements PackageBuild {
  run(dir: string, options: PackageBuildOptions = {}): PackageBuildResult {
    const root = path.resolve(dir);
    const out = options.out ?? (() => undefined);
    const isCheck = options.isCheck === true;
    if (!fs.existsSync(path.join(root, TSCONFIG))) {
      throw new DeveloperError('leyyo.build.no-config', `No ${TSCONFIG} in ${root}`, {
        dir: root,
        hint: `The build compiles a package with its ${TSCONFIG}: only src, into dist.`,
        fix: `Run it in the folder of a package, or add ${TSCONFIG}: { "extends": "./tsconfig.json", "compilerOptions": { "noEmit": false, "rootDir": "src", "outDir": "dist" }, "include": ["src"], "exclude": ["src/assets"] }.`,
      });
    }
    const before = isCheck ? this._committed(root) : undefined;
    let result: PackageBuildResult;
    try {
      result = this._build(root, isCheck, out);
    } catch (e) {
      if (before !== undefined) {
        this._restore(root, before);
      }
      throw e;
    }
    const changed = before === undefined ? [] : this._restore(root, before);
    if (changed.length > 0) {
      throw this._stale(root, changed, 'Run npm run build');
    }
    return result;
  }

  private _build(root: string, isCheck: boolean, out: (line: string) => void): PackageBuildResult {
    let extracted: ExtractResult | undefined;
    const rest = (): PackageBuildResult => {
      this._refuse(root, manifestRefusals(root, false));
      fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
      this._compile(root, TSCONFIG);
      if (fs.existsSync(path.join(root, ESM_TSCONFIG))) {
        this._compile(root, ESM_TSCONFIG);
      }
      packageAssets.copy(root);
      return { extracted, manifest: writeManifestOf(root, root, out) };
    };
    // One reading for the extraction, its checks and the manifest; only when the extraction wrote
    // a file (a module below src) are the sources read again.
    return (
      packageReading.keep(root, () => {
        extracted = this._extract(root, isCheck, out);
        return extracted?.files.some((f) => f.state !== 'current') === true ? undefined : rest();
      }) ?? packageReading.keep(root, rest)
    );
  }

  private _extract(
    root: string,
    isCheck: boolean,
    out: (line: string) => void,
  ): ExtractResult | undefined {
    if (!packageExtract.isKept(root)) {
      return undefined;
    }
    const result = packageExtract.run(root, { isWrite: !isCheck });
    const line = (p: { file: string; line: number; message: string }): string =>
      `${p.file}:${String(p.line)} ${p.message}`;
    for (const p of [...result.warnings, ...result.foreign]) {
      out(line(p));
    }
    this._refuse(root, result.problems.map(line));
    const stale = result.files.filter((f) => f.state === 'stale').map((f) => f.file);
    if (stale.length > 0) {
      throw this._stale(root, stale, 'Run leyyo extract');
    }
    for (const f of result.files.filter((one) => one.state !== 'current')) {
      out(`${f.state}: ${f.file}`);
    }
    return result;
  }

  private _refuse(root: string, lines: readonly string[]): void {
    if (lines.length === 0) {
      return;
    }
    throw new DeveloperError('leyyo.build.refused', `${root} is not built:\n${lines.join('\n')}`, {
      dir: root,
      problems: lines,
      hint: 'The build stops before it clears dist, so the last build stays as it was.',
      fix: 'Fix each line above (it names its file and line), then build again.',
    });
  }

  /** Runs the TypeScript of the project itself; source maps are always written. */
  private _compile(root: string, config: string): void {
    const typescript = installedDir(root, 'typescript');
    if (typescript === undefined) {
      throw new DeveloperError('leyyo.build.no-typescript', `No typescript installed for ${root}`, {
        dir: root,
        hint: 'The build compiles with the TypeScript of the project, never with one of its own.',
        fix: 'Install the packages (npm install), or add it: npm install --save-dev typescript.',
      });
    }
    const args = ['-p', config, '--sourceMap', 'true', '--inlineSourceMap', 'false'];
    const result = spawnSync(
      process.execPath,
      [path.join(typescript, 'bin', 'tsc'), ...args, ...(process.stdout.isTTY ? ['--pretty'] : [])],
      { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' },
    );
    if (result.status === 0) {
      return;
    }
    throw new DeveloperError(
      'leyyo.build.compile',
      `${root} does not compile (${config}):\n${result.stdout.trim()}`,
      {
        dir: root,
        config,
        exitCode: result.status,
        hint: 'dist is cleared before the compiler runs, so it holds no complete build now.',
        fix: 'Correct the type errors above, then build again.',
      },
    );
  }

  private _committed(root: string): ReadonlyMap<string, string | undefined> {
    return new Map(
      COMMITTED.map((file) => {
        const full = path.join(root, file);
        return [file, fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : undefined] as const;
      }),
    );
  }

  /** Puts back the committed files a checking build changed; answers them. */
  private _restore(root: string, before: ReadonlyMap<string, string | undefined>): string[] {
    const now = this._committed(root);
    const changed = [...before].filter(([file, text]) => now.get(file) !== text);
    for (const [file, text] of changed) {
      if (text === undefined) {
        fs.rmSync(path.join(root, file), { force: true });
      } else {
        fs.writeFileSync(path.join(root, file), text);
      }
    }
    return changed.map(([file]) => file);
  }

  private _stale(root: string, files: readonly string[], run: string): DeveloperError {
    return new DeveloperError(
      'leyyo.build.stale',
      `Committed files of ${root} are out of date: ${files.join(', ')}`,
      {
        dir: root,
        files,
        hint: 'A build in CI (the environment variable CI is set) changes no committed file: the built package would not match the commit.',
        fix: `${run} on your machine and commit ${files.join(' and ')}.`,
      },
    );
  }
}

/** The build of a package. */
export const packageBuild: PackageBuild = new PackageBuildImpl();
