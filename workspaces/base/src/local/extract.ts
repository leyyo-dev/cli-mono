import path from 'node:path';
import { DeveloperError, logger } from '@leyyo/core';
import { packageExtract, type FillProblem } from '@leyyo/cli-manifest';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('Cli'));

/** Options of `extractPackages`. */
export interface ExtractPackagesOptions {
  /** Writes nothing and fails on a file that is out of date. */
  readonly isCheck: boolean;
  /** Writes nothing and only lists what it would write. */
  readonly isDryRun: boolean;
}

/**
 * `leyyo extract` over package folders: writes, checks or lists the files `packageExtract` keeps
 * and logs each with its folder relative to `pwd`. A check passes over a library that keeps none,
 * as the build does; a run writes its first ones.
 * @throws {DeveloperError} `leyyo.cli.extract.open` for problems, and with `isCheck` for a file
 * that is out of date.
 */
export function extractPackages(
  dirs: readonly string[],
  pwd: string,
  options: ExtractPackagesOptions,
): void {
  const { isCheck, isDryRun } = options;
  const isWrite = !isCheck && !isDryRun;
  let stale = 0;
  let problems = 0;
  for (const dir of dirs.filter((d) => !isCheck || packageExtract.isKept(d))) {
    const workspace = path.relative(pwd, dir) || '.';
    const place = (p: FillProblem): Record<string, unknown> => ({
      workspace,
      file: `${p.file}:${String(p.line)}`,
      member: p.member === undefined ? p.class : `${p.class}.${p.member}`,
    });
    const result = packageExtract.run(dir, { isWrite });
    for (const p of [...result.problems, ...result.warnings]) {
      log.warn(p.message, place(p));
    }
    // Types of other packages in a library: left out until those packages record them; never a
    // failure (in an application they are problems).
    for (const p of result.foreign) {
      log.warn(`${p.message} (another package's type; left out)`, place(p));
    }
    for (const f of result.files.filter((one) => one.state !== 'current')) {
      const isStale = f.state === 'stale';
      log.info(isStale ? (isCheck ? 'out of date' : 'would write') : f.state, {
        workspace,
        file: path.relative(pwd, path.join(dir, f.file)),
      });
      stale += isStale ? 1 : 0;
    }
    problems += result.problems.length;
  }
  if ((isCheck && stale > 0) || (problems > 0 && !isDryRun)) {
    throw new DeveloperError(
      'leyyo.cli.extract.open',
      `${String(stale)} generated files are out of date, ${String(problems)} problems found`,
      {
        stale,
        problems,
        hint: 'The runtime reads the types of an @Infer class from types.json and starts the @Lazy() classes from the lazy module (src/leyyo/gen/lazy.ts), and the code types its lookups and refs from the models module (src/leyyo/gen/models.ts); an out-of-date file checks the input against old types, starts a lazy class by an old declaration or types a lookup or a ref wrong.',
        fix:
          problems === 0
            ? 'Run leyyo extract and commit what it writes: src/assets/leyyo/types.json and the modules in src/leyyo/gen/ (src/leyyo.<name>.gen.ts in a package without a src/leyyo folder).'
            : 'Fix the problems reported above (each line names its file and line: a class without an FQN, a type without a type expression, a decorator on a target it does not take, a misspelt type name, ...), then run leyyo extract again.',
      },
    );
  }
}
