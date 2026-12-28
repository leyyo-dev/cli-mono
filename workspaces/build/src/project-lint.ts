import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { projectWorkspaces } from '@leyyo/cli-manifest';

/** How `projectLint` runs. */
export interface ProjectLintOptions {
  /** Whether ESLint fixes what it can (`--fix`). */
  readonly isFix?: boolean;
  /** Where the output goes; `process.stdout` by default. */
  readonly out?: NodeJS.WritableStream;
}

/**
 * ESLint over a whole project. With type information, one ESLint process keeps the TypeScript
 * program of every workspace until it ends, about 0.1 GB each, so a repository of 71 workspaces
 * ran out of 8 GB. A project of up to 16 workspaces is one process (`eslint .`); a larger one is
 * linted in parts of 16 workspaces, some of them at a time, and one more for the files of its root.
 */
export interface ProjectLint {
  /**
   * Lints the project in `root` with the ESLint installed there and its own config, and prints
   * what each process said, one after another. Answers ESLint's exit code, the highest one: 0, 1
   * for errors, 2 when ESLint could not finish.
   */
  run(root: string, options?: ProjectLintOptions): Promise<number>;
}

/** The most workspaces of one process. */
const PART_SIZE = 16;
/** The heap of one process: a part of large workspaces needs more than Node's default. */
const HEAP_MB = 8192;
/** The memory of the machine one process is counted with; a part of 18 took 2.4 GB. */
const PART_MEMORY_BYTES = 4 * 1024 ** 3;
/** The exit code of an ESLint that could not finish. */
const FATAL = 2;

/** What a process of ESLint left. */
interface LintResult {
  readonly output: string;
  readonly code: number;
}

class ProjectLintImpl implements ProjectLint {
  async run(root: string, options: ProjectLintOptions = {}): Promise<number> {
    const { isFix = false, out = process.stdout } = options;
    const eslint = this._eslintOf(root);
    if (eslint === undefined) {
      out.write(
        'lint not run: eslint is not installed here\n  fix: npm install --save-dev eslint\n',
      );
      return FATAL;
    }
    const isColored = 'isTTY' in out && out.isTTY === true;
    const parts = this._partsOf(projectWorkspaces.foldersOf(root)).map((part) => [
      `--max-old-space-size=${String(HEAP_MB)}`,
      eslint,
      ...part,
      ...(isFix ? ['--fix'] : []),
      ...(isColored ? ['--color'] : []),
    ]);
    let highest = 0;
    let next = 0;
    const work = async (): Promise<void> => {
      for (let args = parts[next++]; args !== undefined; args = parts[next++]) {
        const { output, code } = await this._runPart(root, args);
        out.write(output);
        highest = Math.max(highest, code);
      }
    };
    await Promise.all(Array.from({ length: this._concurrencyOf(parts.length) }, work));
    return highest;
  }

  /** The arguments of each ESLint process: what it lints. */
  private _partsOf(folders: readonly string[]): readonly (readonly string[])[] {
    if (folders.length <= PART_SIZE) {
      return [['.']];
    }
    const count = Math.ceil(folders.length / PART_SIZE);
    return [
      ...Array.from({ length: count }, (_, part) => [
        // A workspace may have nothing to lint.
        '--no-error-on-unmatched-pattern',
        ...folders.filter((_folder, index) => index % count === part),
      ]),
      ['.', ...folders.flatMap((folder) => ['--ignore-pattern', `${folder}/`])],
    ];
  }

  /** How many processes run at a time: at most half the cores, and only what the memory holds. */
  private _concurrencyOf(parts: number): number {
    // 0 or a huge number when the process has no limit of its own (a container has one).
    const limit = process.constrainedMemory();
    const memory = limit > 0 ? Math.min(limit, os.totalmem()) : os.totalmem();
    const most = Math.min(
      Math.floor(os.availableParallelism() / 2),
      Math.floor(memory / PART_MEMORY_BYTES),
    );
    return Math.min(parts, Math.max(1, most));
  }

  private _runPart(root: string, args: readonly string[]): Promise<LintResult> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      const keep = (chunk: Buffer): void => {
        chunks.push(chunk);
      };
      const child = spawn(process.execPath, args, {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      child.on('error', (e) => {
        resolve({ output: `lint not run: ${e.message}\n`, code: FATAL });
      });
      child.on('close', (code, signal) => {
        const output = Buffer.concat(chunks).toString();
        resolve(
          code === null
            ? { output: `${output}lint not finished: ended by ${String(signal)}\n`, code: FATAL }
            : { output, code },
        );
      });
    });
  }

  /** The command file of the ESLint a project has installed. */
  private _eslintOf(root: string): string | undefined {
    try {
      const file = createRequire(path.join(root, 'package.json')).resolve('eslint/package.json');
      const { bin } = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        readonly bin?: { readonly eslint?: string };
      };
      return bin?.eslint === undefined ? undefined : path.join(path.dirname(file), bin.eslint);
    } catch {
      return undefined;
    }
  }
}

/** ESLint over a whole project, in parts when it is large. */
export const projectLint: ProjectLint = new ProjectLintImpl();
