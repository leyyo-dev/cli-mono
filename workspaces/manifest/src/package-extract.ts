import fs from 'node:fs';
import path from 'node:path';
import { dependencyManifests } from './deps.ts';
import type { FillProblem } from './fill.ts';
import { generateTypes, TYPES_FILE, type GenResult } from './gen.ts';
import type { Manifest } from './manifest.ts';
import { packageJson } from './package-json.ts';
import { packageTypes } from './package-types.ts';
import { projectLayout } from './project-layout.ts';

/** A file `leyyo extract` keeps, and how the one on disk stands to the sources. */
export interface ExtractedFile {
  /** Relative to the package, with `/`: `src/assets/leyyo/types.json`. */
  readonly file: string;
  readonly holds: 'types' | 'lazy' | 'isolated' | 'models';
  /**
   * `current`; `stale` (missing or out of date, and nothing was written); `written`; `removed` (a
   * module the package needs no more).
   */
  readonly state: 'current' | 'stale' | 'written' | 'removed';
}

/** What one extraction found and wrote. */
export interface ExtractResult {
  readonly files: readonly ExtractedFile[];
  /** What cannot be extracted; the package is not ready while there is one. */
  readonly problems: readonly FillProblem[];
  readonly warnings: readonly FillProblem[];
  /** What waits for a type of another package; left out, never a failure. */
  readonly foreign: readonly FillProblem[];
  /** The content of `types.json` and the modules in detail. */
  readonly generated: GenResult;
}

/**
 * The extraction of a package: its sources read once, its generated files (`types.json` and the
 * modules of `src/leyyo/gen/`) written or compared. The one answer to "are the generated files up
 * to date" of `leyyo extract`, `leyyo build`, `leyyo doctor` and `leyyo generate`: a check is the
 * generator's own answer compared with the file, never a second reading (cli-1087).
 */
export interface PackageExtract {
  /**
   * Whether the package keeps generated files, so a build writes them and a missing or old one is
   * a finding: an application always, a library once it has one (its first `leyyo extract`
   * writes it), an Angular package never.
   */
  isKept(dir: string): boolean;
  /** Extracts the package in `dir`; writes the stale files with `isWrite`. */
  run(dir: string, options?: ExtractOptions): ExtractResult;
}

/** Options of `packageExtract.run`. */
export interface ExtractOptions {
  readonly isWrite?: boolean;
  /** The manifests of the dependencies, when the caller has read them. */
  readonly deps?: readonly Manifest[];
}

class PackageExtractImpl implements PackageExtract {
  isKept(dir: string): boolean {
    const json = packageJson.need(dir);
    if (packageTypes.isAngular(json)) {
      return false;
    }
    const layout = projectLayout.paths;
    const files = [TYPES_FILE, layout.lazy, layout.isolated, layout.models];
    return files.some((f) => fs.existsSync(path.join(dir, f))) || packageTypes.isApplication(json);
  }

  run(dir: string, options: ExtractOptions = {}): ExtractResult {
    const isWrite = options.isWrite === true;
    const generated = generateTypes(dir, options.deps ?? dependencyManifests(dir), { isWrite });
    const layout = projectLayout.paths;
    const state = (
      one: { readonly isStale: boolean; readonly isWritten: boolean },
      isRemoved: boolean,
    ): ExtractedFile['state'] =>
      one.isWritten ? (isRemoved ? 'removed' : 'written') : one.isStale ? 'stale' : 'current';
    return {
      files: [
        { file: TYPES_FILE, holds: 'types', state: state(generated, false) },
        ...generated.lazy.modules.map((m) => ({
          file: m.file,
          holds: m.file === layout.isolated ? ('isolated' as const) : ('lazy' as const),
          state: state(m, m.text === undefined),
        })),
        {
          file: generated.models.file,
          holds: 'models',
          state: state(generated.models, false),
        },
      ],
      problems: generated.problems,
      warnings: generated.warnings,
      foreign: generated.foreign,
      generated,
    };
  }
}

/** The extraction of a package. */
export const packageExtract: PackageExtract = new PackageExtractImpl();
