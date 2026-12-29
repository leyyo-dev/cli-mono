import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import {
  installedDir,
  packageExtract,
  packageReading,
  scanPackage,
  SINCE_FILE,
  type ExtractResult,
} from '@leyyo/cli-manifest';
import { packageAssets } from './package-assets.ts';
import { REMOVED_FILE } from './removed-ledger.ts';
import { manifestRefusals, writeManifestOf, type ScannedPackage } from './write.ts';

/** The config a package compiles with, and the one of the ES modules it ships beside. */
const TSCONFIG = 'tsconfig.build.json';
const ESM_TSCONFIG = 'tsconfig.esm.json';

/**
 * Where the last build waits while the next one runs; it comes back when that one fails. Below
 * `node_modules`, which git, ESLint, Prettier and npm pass over without being told (cli-1171).
 */
const LAST_DIST = path.join('node_modules', '.cache', 'leyyo', 'last-dist');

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
 * The build of a package, the one place its steps stand (`leyyo build`, cli-1087): compile into an
 * empty `dist` and extract at the same time, then copy the assets and write the manifest. A build
 * that is refused (an empty `@Field()`, a namespace that left its lock, a problem of the
 * extraction) or does not compile puts the last good `dist` back.
 */
export interface PackageBuild {
  /**
   * Builds the package in `dir`.
   * @throws {DeveloperError} `leyyo.build.refused`, `leyyo.build.no-config`,
   * `leyyo.build.no-typescript`, `leyyo.build.compile`, `leyyo.build.stale`.
   */
  run(dir: string, options?: PackageBuildOptions): Promise<PackageBuildResult>;
}

/** A running compiler. */
interface Compiler {
  /** Resolves when it ended without an error; else rejects with `leyyo.build.compile`. */
  readonly done: Promise<void>;
  /** Ends it, whatever it did; resolves once it writes no more. */
  stop(): Promise<void>;
}

class PackageBuildImpl implements PackageBuild {
  async run(dir: string, options: PackageBuildOptions = {}): Promise<PackageBuildResult> {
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
    this._setAside(root);
    try {
      result = await this._build(root, isCheck, out);
      const changed = before === undefined ? [] : this._restore(root, before);
      if (changed.length > 0) {
        throw this._stale(root, changed, 'Run npm run build');
      }
    } catch (e) {
      if (before !== undefined) {
        this._restore(root, before);
      }
      this._takeBack(root);
      throw e;
    }
    fs.rmSync(path.join(root, LAST_DIST), { recursive: true, force: true });
    this._dropEmpty(root);
    return result;
  }

  /**
   * The compiler runs beside the reading of the sources (nvl-1062): neither needs the other, and
   * each is about half of a build.
   */
  private async _build(
    root: string,
    isCheck: boolean,
    out: (line: string) => void,
  ): Promise<PackageBuildResult> {
    let compiler = this._compile(root, TSCONFIG);
    let extracted: ExtractResult | undefined;
    let scanned: ScannedPackage;
    const packageFile = path.join(root, 'package.json');
    const packageText = fs.readFileSync(packageFile, 'utf8');
    try {
      const scan = (): ScannedPackage => {
        this._refuse(root, manifestRefusals(root, false));
        return scanPackage(root);
      };
      // One reading for the extraction, its checks and the manifest; only when the extraction
      // wrote a file (a module below src) are the sources read again.
      scanned =
        packageReading.keep(root, () => {
          extracted = this._extract(root, isCheck, out);
          return extracted?.files.some((f) => f.state !== 'current') === true ? undefined : scan();
        }) ?? packageReading.keep(root, scan);
    } catch (e) {
      await compiler.stop();
      throw e;
    }
    // What the compiler reads was written while it ran: it starts again.
    if (
      extracted?.files.some((f) => f.state !== 'current' && f.file.endsWith('.ts')) === true ||
      fs.readFileSync(packageFile, 'utf8') !== packageText
    ) {
      await compiler.stop();
      fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
      compiler = this._compile(root, TSCONFIG);
    }
    await compiler.done;
    if (fs.existsSync(path.join(root, ESM_TSCONFIG))) {
      await this._compile(root, ESM_TSCONFIG).done;
    }
    packageAssets.copy(root);
    return { extracted, manifest: writeManifestOf(root, root, out, scanned) };
  }

  /** Puts the last build aside; one that a killed build left aside comes back first. */
  private _setAside(root: string): void {
    const dist = path.join(root, 'dist');
    const last = path.join(root, LAST_DIST);
    if (fs.existsSync(last)) {
      this._takeBack(root);
    }
    if (fs.existsSync(dist)) {
      fs.mkdirSync(path.dirname(last), { recursive: true });
      fs.renameSync(dist, last);
    }
  }

  /** Drops what a failed build wrote and puts the last build back, when there was one. */
  private _takeBack(root: string): void {
    const dist = path.join(root, 'dist');
    const last = path.join(root, LAST_DIST);
    fs.rmSync(dist, { recursive: true, force: true });
    if (fs.existsSync(last)) {
      fs.renameSync(last, dist);
    }
    this._dropEmpty(root);
  }

  /** Leaves no empty folder: a workspace often has no `node_modules` of its own. */
  private _dropEmpty(root: string): void {
    let folder = path.dirname(LAST_DIST);
    while (folder !== '.') {
      const at = path.join(root, folder);
      if (fs.existsSync(at)) {
        if (fs.readdirSync(at).length > 0) {
          return;
        }
        fs.rmdirSync(at);
      }
      folder = path.dirname(folder);
    }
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
      hint: 'The last build stays in dist as it was.',
      fix: 'Fix each line above (it names its file and line), then build again.',
    });
  }

  /** Starts the TypeScript of the project itself; source maps are always written. */
  private _compile(root: string, config: string): Compiler {
    const typescript = installedDir(root, 'typescript');
    if (typescript === undefined) {
      throw new DeveloperError('leyyo.build.no-typescript', `No typescript installed for ${root}`, {
        dir: root,
        hint: 'The build compiles with the TypeScript of the project, never with one of its own.',
        fix: 'Install the packages (npm install), or add it: npm install --save-dev typescript.',
      });
    }
    const args = ['-p', config, '--sourceMap', 'true', '--inlineSourceMap', 'false'];
    const child = spawn(
      process.execPath,
      [path.join(typescript, 'bin', 'tsc'), ...args, ...(process.stdout.isTTY ? ['--pretty'] : [])],
      { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      output += text;
    });
    const ended = new Promise<number | null>((resolve) => {
      child.once('close', resolve);
      child.once('error', (e) => {
        output += e.message;
        resolve(null);
      });
    });
    const done = ended.then((exitCode) => {
      if (exitCode === 0) {
        return;
      }
      throw new DeveloperError(
        'leyyo.build.compile',
        `${root} does not compile (${config}):\n${output.trim()}`,
        {
          dir: root,
          config,
          exitCode,
          hint: 'The last build stays in dist as it was.',
          fix: 'Correct the type errors above, then build again.',
        },
      );
    });
    // It may fail while the sources are read, before anyone waits for it.
    done.catch(() => undefined);
    return {
      done,
      stop: async () => {
        child.kill();
        await ended;
      },
    };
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
