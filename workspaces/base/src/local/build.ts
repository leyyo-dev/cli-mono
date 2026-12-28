import path from 'node:path';
import { packageBuild } from '@leyyo/build';
import { minifyPackage, type MinifiedFile } from './minify.ts';

/** Options of `buildPackages`. */
export interface BuildOptions {
  /** Changes no committed file and fails on an old one (`packageBuild`), as a build in CI does. */
  readonly isCheck: boolean;
  /** Minifies `dist` after the build, with source maps and the names of classes and functions. */
  readonly isMinified: boolean;
  readonly out: (dir: string, line: string) => void;
}

/** A package that was built. */
export interface BuiltPackage {
  readonly dir: string;
  readonly minified: readonly MinifiedFile[];
}

/** Builds the packages in `dirs`, one after the other (`leyyo build`). */
export async function buildPackages(
  dirs: readonly string[],
  options: BuildOptions,
): Promise<BuiltPackage[]> {
  const built: BuiltPackage[] = [];
  for (const dir of dirs.map((d) => path.resolve(d))) {
    await packageBuild.run(dir, {
      isCheck: options.isCheck,
      out: (line) => {
        options.out(dir, line);
      },
    });
    built.push({ dir, minified: options.isMinified ? await minifyPackage(dir) : [] });
  }
  return built;
}
