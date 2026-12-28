import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { ts } from 'ts-morph';

/** A problem TypeScript found in a file, as the watch loop reports it. */
interface DevProblem {
  /** `src/bike.controller.ts:15:72`, relative to the package. */
  readonly file: string;
  readonly message: string;
  /** TypeScript's number of the diagnostic (`TS2322`). */
  readonly ts: string;
}

/** The checks of `leyyo extract --watch --run` around a restart (nvl-1057). */
export interface DevCheck {
  /**
   * The syntax errors of the files (absolute paths; missing ones and files that are not
   * TypeScript are skipped): a restart onto one of them would leave nothing answering, so the
   * watch keeps the command running instead. Parses each file alone, without a program.
   */
  syntaxErrors(dir: string, files: Iterable<string>): DevProblem[];
  /**
   * A type check of the package of `dir` (its `tsconfig.json`, nothing emitted) that the caller
   * runs again after every change: each check reads the files again and reuses what the one before
   * it found for the files that did not change. Runs on the project's own `typescript` (the one
   * its `tsc` uses, with its lib files), else on the CLI's. `undefined` without a `tsconfig.json`
   * or a `typescript` to run on. Watches nothing itself: the watch loop says when to check.
   */
  typeChecker(dir: string): DevTypeChecker | undefined;
}

/** A type check that remembers its last program; see `DevCheck.typeChecker`. */
interface DevTypeChecker {
  /** The type errors of the package now; an empty list when it has none. */
  check(): DevProblem[];
}

class DevCheckImpl implements DevCheck {
  syntaxErrors(dir: string, files: Iterable<string>): DevProblem[] {
    const out: DevProblem[] = [];
    for (const file of files) {
      if (!/\.(?:[cm]?ts|tsx)$/.test(file) || file.endsWith('.d.ts') || !fs.existsSync(file)) {
        continue;
      }
      const { diagnostics = [] } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        fileName: file,
        reportDiagnostics: true,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      });
      out.push(...diagnostics.map((d) => this._problem(dir, d)));
    }
    return out;
  }

  typeChecker(dir: string): DevTypeChecker | undefined {
    const config = path.join(dir, 'tsconfig.json');
    const tsc = fs.existsSync(config) ? this._typescriptOf(dir) : undefined;
    if (tsc === undefined) {
      return undefined;
    }
    let previous: ts.SemanticDiagnosticsBuilderProgram | undefined;
    return {
      check: (): DevProblem[] => {
        // Read again on every check: a file added since the last one is in the next.
        const parsed = tsc.getParsedCommandLineOfConfigFile(
          config,
          { noEmit: true },
          { ...tsc.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
        );
        if (parsed === undefined) {
          return [];
        }
        const program = tsc.createSemanticDiagnosticsBuilderProgram(
          parsed.fileNames,
          parsed.options,
          tsc.createIncrementalCompilerHost(parsed.options),
          previous,
        );
        previous = program;
        return [
          ...parsed.errors,
          ...program.getOptionsDiagnostics(),
          ...program.getGlobalDiagnostics(),
          ...program.getSyntacticDiagnostics(),
          ...program.getSemanticDiagnostics(),
        ].map((d) => this._problem(dir, d));
      },
    };
  }

  /** The `typescript` of the project at `dir`, else of the CLI; `undefined` when neither has one. */
  private _typescriptOf(dir: string): typeof ts | undefined {
    for (const from of [path.join(dir, 'package.json'), import.meta.url]) {
      try {
        return createRequire(from)('typescript') as typeof ts;
      } catch {
        // not installed there; the next place, or no type check
      }
    }
    return undefined;
  }

  private _problem(dir: string, d: ts.Diagnostic): DevProblem {
    const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    if (d.file === undefined || d.start === undefined) {
      return { file: '', message, ts: `TS${String(d.code)}` };
    }
    const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
    const name = path.relative(dir, d.file.fileName) || d.file.fileName;
    return {
      file: `${name}:${String(line + 1)}:${String(character + 1)}`,
      message,
      ts: `TS${String(d.code)}`,
    };
  }
}

/** The checks of the watch loop. */
export const devCheck: DevCheck = new DevCheckImpl();
