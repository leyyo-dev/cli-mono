import { type CodemodResult, compareSemver, moveLayout, rewriteFormats } from '@leyyo/cli-manifest';
import type { DependencyChange } from './deps.ts';
import { isAbove } from './version.ts';

/** A rewrite of the code of a package, named after what it rewrites (`leyyo codemod <name>`). */
export interface Codemod {
  /** Kebab-case, what it rewrites: `formats`. */
  readonly name: string;
  /** One sentence for the command's listing and for `leyyo update`. */
  readonly description: string;
  /**
   * The breaking release the codemod belongs to: `leyyo update` runs it when a raise takes the
   * project from below `version` of `package` to it or past it. Without one it runs by its name
   * only.
   */
  readonly release?: { readonly package: string; readonly version: string };
  /** Rewrites the sources and tests of the package in `dir`; only reports without `isWrite`. */
  run(dir: string, options: { readonly isWrite: boolean }): CodemodResult;
}

/**
 * The codemods of the CLI (cli-419): the map from package versions to the rewrites their breaking
 * changes need, on the ts-morph base of `@leyyo/cli-manifest`. A breaking release adds its
 * codemod to the list with its `release`; `leyyo update` then runs it for every project it takes
 * over that version, and `leyyo codemod <name>` runs any of them by name.
 */
export interface Codemods {
  /** Every codemod, in the order of the list. */
  list(): readonly Codemod[];
  /** The codemod of a name. */
  find(name: string): Codemod | undefined;
  /**
   * The codemods the raises of `leyyo update` make due: those whose release is above the old
   * range of its package and not above the version the range was raised to. A raise that was held
   * back (`misfits`) makes none due. In the order of the releases, oldest first, so a project
   * that jumps several majors gets their rewrites in the order the releases came.
   */
  due(changes: readonly DependencyChange[]): readonly Codemod[];
  /**
   * Replaces the list, or brings the CLI's own back when left out. Only for tests.
   */
  $testUse(codemods?: readonly Codemod[]): void;
}

/** The codemods the CLI ships. */
const CODEMODS: readonly Codemod[] = [
  {
    name: 'formats',
    description:
      'Writes the built-ins text and integer of @Field / @Input / @Output as the formats leyyo.core.PlainText and leyyo.core.Integer',
    run: (dir, options) => rewriteFormats(dir, options),
  },
  {
    name: 'layout',
    description:
      'Moves the namespace, the guard and the generated modules of a package to src/leyyo/, writes a missing namespace file and the FQNs typed by hand as FQN.of(...)',
    run: (dir, options) => moveLayout(dir, options),
  },
];

class CodemodsImpl implements Codemods {
  private _codemods: readonly Codemod[] = CODEMODS;

  list(): readonly Codemod[] {
    return this._codemods;
  }

  find(name: string): Codemod | undefined {
    return this._codemods.find((c) => c.name === name);
  }

  due(changes: readonly DependencyChange[]): readonly Codemod[] {
    const written = changes.filter((c) => c.misfits === undefined);
    return this._codemods
      .filter((codemod) => {
        const { release } = codemod;
        return (
          release !== undefined &&
          written.some(
            (c) =>
              c.name === release.package &&
              isAbove(release.version, c.range) &&
              compareSemver(release.version, c.next.replace(/^\^/, '')) <= 0,
          )
        );
      })
      .toSorted((a, b) => compareSemver(a.release?.version ?? '', b.release?.version ?? ''));
  }

  $testUse(codemods: readonly Codemod[] = CODEMODS): void {
    this._codemods = codemods;
  }
}

/** The codemods of `leyyo codemod` and `leyyo update`. */
export const codemods: Codemods = new CodemodsImpl();
