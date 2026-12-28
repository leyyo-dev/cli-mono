import fs from 'node:fs';
import path from 'node:path';

/** The files leyyo itself reads or writes in a package, relative to it (leyyo `fil.2.1`). */
export interface LayoutPaths {
  /** The one `defineNamespace(...)` of the package. */
  readonly namespace: string;
  /** The one `packageGuard.register(...)` of a published library, imported first by its index. */
  readonly guard: string;
  /**
   * The records of the lazy classes, written by `leyyo extract`; a package with several entries has
   * one module per entry instead (`lazyOf`).
   */
  readonly lazy: string;
  /**
   * The typed handles of the classes of `@Isolated()` that no area runs (`isolated.entry` of
   * `@leyyo/core`), one module per package, imported where such a class is called (common-1463).
   */
  readonly isolated: string;
  /** The lookup and ref types of the entities, literals and enums (leyyo `nam.6.3`). */
  readonly models: string;
  /** The lazy module of one entry of several, by the name of the entry (`main`, `bin-sync`). */
  lazyOf(entry: string): string;
}

/**
 * Where the files of leyyo stand in a package: in `src/leyyo/` (the user, 2026-12-27), or, in a
 * package that has not moved yet, in `src` itself. The one place of these paths; `@leyyo/cli`,
 * `@leyyo/cli-eslint`, `@leyyo/cli-ts` and `@leyyo/build` ask it.
 */
export interface ProjectLayout {
  /** The folder of leyyo in a package: `src/leyyo`. */
  readonly folder: string;
  /** The files in `src/leyyo/`: `src/leyyo/namespace.ts`, `src/leyyo/gen/lazy.ts`, ... */
  readonly current: LayoutPaths;
  /** The files of a package that has not moved: `src/namespace.ts`, `src/leyyo.lazy.gen.ts`, ... */
  readonly old: LayoutPaths;
  /** The paths `leyyo extract` writes in `dir`: `current` when it has `src/leyyo/`, else `old`. */
  of(dir: string): LayoutPaths;
  /**
   * The namespace file of the package in `dir`: `src/leyyo/namespace.ts`, else `src/namespace.ts`,
   * whichever exists. Without one, where it is to be written: in `src/leyyo/`, but in `src`
   * for a package that has not moved (its guard or its generated files stand there). `exists` answers for an absolute path (the
   * files an editor or a draft holds); the disk by default.
   */
  namespaceIn(dir: string, exists?: (file: string) => boolean): string;
  /** Whether a path below `src` (`src/leyyo/gen/lazy.main.ts`, with any extension or none) is a lazy module of either layout. */
  isLazyModule(file: string): boolean;
  /** Whether a path below `src`, with any extension or none, is the models module of either layout. */
  isModelsModule(file: string): boolean;
  /**
   * Whether a path below `src` is generated: a module `leyyo extract` writes in either layout, or
   * anything in `src/leyyo/gen/`, the folder itself too.
   */
  isGenerated(file: string): boolean;
  /**
   * The files of the old layout in a package that has `src/leyyo/`, each with its place there;
   * empty for a package in one layout.
   */
  leftovers(dir: string): readonly LayoutLeftover[];
  /** The files of the old layout in `dir`, each with its place in `src/leyyo/`, with that folder or without. */
  pending(dir: string): readonly LayoutLeftover[];
}

/** A file of the old layout beside `src/leyyo/`, relative to the package. */
export interface LayoutLeftover {
  readonly file: string;
  /** Its place in `src/leyyo/`. */
  readonly target: string;
}

const FOLDER = 'src/leyyo';
/** The call that makes a file the guard of its package. */
const GUARD_CALL = /\bpackageGuard\s*\.\s*register\s*\(/;
const LAZY_MODULE =
  /(?:^|\/)src\/(?:leyyo\.lazy(?:\.[^/]+)?\.gen|leyyo\/gen\/lazy(?:\.[^/]+)?)(?:\.[cm]?[jt]s)?$/;
const MODELS_MODULE = /(?:^|\/)src\/(?:leyyo\.models\.gen|leyyo\/gen\/models)(?:\.[cm]?[jt]s)?$/;
const OLD_ISOLATED_MODULE = /(?:^|\/)src\/leyyo\.isolated\.gen(?:\.[cm]?[jt]s)?$/;
const GENERATED_FOLDER = /(?:^|\/)src\/leyyo\/gen(?:\/|$)/;
/** The lazy module of one entry in the old layout: `leyyo.lazy.main.gen.ts`. */
const OLD_ENTRY_MODULE = /^leyyo\.lazy\.(.+)\.gen\.ts$/;

class ProjectLayoutImpl implements ProjectLayout {
  readonly folder = FOLDER;
  readonly current: LayoutPaths = {
    namespace: `${FOLDER}/namespace.ts`,
    guard: `${FOLDER}/guard.ts`,
    lazy: `${FOLDER}/gen/lazy.ts`,
    isolated: `${FOLDER}/gen/isolated.ts`,
    models: `${FOLDER}/gen/models.ts`,
    lazyOf: (entry) => `${FOLDER}/gen/lazy.${entry}.ts`,
  };
  readonly old: LayoutPaths = {
    namespace: 'src/namespace.ts',
    guard: 'src/guard.ts',
    lazy: 'src/leyyo.lazy.gen.ts',
    isolated: 'src/leyyo.isolated.gen.ts',
    models: 'src/leyyo.models.gen.ts',
    lazyOf: (entry) => `src/leyyo.lazy.${entry}.gen.ts`,
  };

  of(dir: string): LayoutPaths {
    return this._hasFolder(dir) ? this.current : this.old;
  }

  namespaceIn(dir: string, exists: (file: string) => boolean = fs.existsSync): string {
    const found = [this.current, this.old].find((p) => exists(path.join(dir, p.namespace)));
    if (found !== undefined) {
      return found.namespace;
    }
    const isOld =
      !this._hasFolder(dir) && (this._hasOldGuard(dir) || this._oldGenerated(dir).length > 0);
    return (isOld ? this.old : this.current).namespace;
  }

  isLazyModule(file: string): boolean {
    return LAZY_MODULE.test(file);
  }

  isModelsModule(file: string): boolean {
    return MODELS_MODULE.test(file);
  }

  isGenerated(file: string): boolean {
    return (
      GENERATED_FOLDER.test(file) ||
      this.isLazyModule(file) ||
      this.isModelsModule(file) ||
      OLD_ISOLATED_MODULE.test(file)
    );
  }

  leftovers(dir: string): readonly LayoutLeftover[] {
    return this._hasFolder(dir) ? this.pending(dir) : [];
  }

  pending(dir: string): readonly LayoutLeftover[] {
    const namespace = fs.existsSync(path.join(dir, this.old.namespace))
      ? [{ file: this.old.namespace, target: this.current.namespace }]
      : [];
    const guard = this._hasOldGuard(dir)
      ? [{ file: this.old.guard, target: this.current.guard }]
      : [];
    return [...namespace, ...guard, ...this._oldGenerated(dir)];
  }

  /**
   * Whether `src/guard.ts` is the package's guard: a file of that name may be anything else in an
   * application, such as a guard of its own.
   */
  private _hasOldGuard(dir: string): boolean {
    const file = path.join(dir, this.old.guard);
    return fs.existsSync(file) && GUARD_CALL.test(fs.readFileSync(file, 'utf8'));
  }

  private _hasFolder(dir: string): boolean {
    return fs.statSync(path.join(dir, FOLDER), { throwIfNoEntry: false })?.isDirectory() === true;
  }

  /** The generated files of the old layout in `dir`, sorted. */
  private _oldGenerated(dir: string): LayoutLeftover[] {
    const src = path.join(dir, 'src');
    if (!fs.existsSync(src)) {
      return [];
    }
    const found: LayoutLeftover[] = [];
    for (const name of fs.readdirSync(src).sort()) {
      const file = `src/${name}`;
      const entry = OLD_ENTRY_MODULE.exec(name)?.[1];
      if (entry !== undefined) {
        found.push({ file, target: this.current.lazyOf(entry) });
        continue;
      }
      for (const key of ['lazy', 'isolated', 'models'] as const) {
        if (file === this.old[key]) {
          found.push({ file, target: this.current[key] });
        }
      }
    }
    return found;
  }
}

/** Where the files of leyyo stand in a package. */
export const projectLayout: ProjectLayout = new ProjectLayoutImpl();
