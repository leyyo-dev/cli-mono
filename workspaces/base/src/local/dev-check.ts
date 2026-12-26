import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { ts } from 'ts-morph';

/** A problem TypeScript found in a file, as the watch loop reports it. */
export interface DevProblem {
  /** `src/bike.controller.ts:15:72`, relative to the package. */
  readonly file: string;
  readonly message: string;
  /** TypeScript's number of the diagnostic (`TS2322`). */
  readonly ts: string;
}

/** The checks of `leyyo gen --watch --run` around a restart (nvl-1057). */
export interface DevCheck {
  /**
   * The syntax errors of the files (absolute paths; missing ones and files that are not
   * TypeScript are skipped): a restart onto one of them would leave nothing answering, so the
   * watch keeps the command running instead. Parses each file alone, without a program.
   */
  syntaxErrors(dir: string, files: Iterable<string>): DevProblem[];
  /**
   * Type-checks the package of `dir` (its `tsconfig.json`) beside the running command, again after
   * every change, incrementally, and calls `report` with the errors of each pass (an empty list
   * when a pass has none). Nothing is emitted. Runs on the project's own `typescript` (the one its
   * `tsc` uses, with its lib files), else on the CLI's. Returns the stop, or `undefined` without a
   * `tsconfig.json` or a `typescript` to run on.
   */
  watchTypes(dir: string, report: (problems: DevProblem[]) => void): (() => void) | undefined;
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

  watchTypes(dir: string, report: (problems: DevProblem[]) => void): (() => void) | undefined {
    const config = path.join(dir, 'tsconfig.json');
    const tsc = fs.existsSync(config) ? this._typescriptOf(dir) : undefined;
    if (tsc === undefined) {
      return undefined;
    }
    let pass: DevProblem[] = [];
    const host = tsc.createWatchCompilerHost(
      config,
      { noEmit: true },
      tsc.sys,
      tsc.createSemanticDiagnosticsBuilderProgram,
      (d) => {
        pass.push(this._problem(dir, d));
      },
      (_status, _newLine, _options, errorCount) => {
        // Called at the start of a pass (no count) and at its end (the count of its errors).
        if (errorCount === undefined) {
          pass = [];
          return;
        }
        report(pass);
        pass = [];
      },
    );
    const program = tsc.createWatchProgram(host);
    return () => {
      program.close();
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
