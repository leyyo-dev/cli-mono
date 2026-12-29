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
 * Where the files of leyyo stand in a package: in `src/leyyo/` (the user, 2026-12-27). The one place
 * of these paths; `@leyyo/cli`, `@leyyo/cli-eslint`, `@leyyo/cli-ts` and `@leyyo/build` ask it. The
 * places before that folder (`src/namespace.ts`, `src/leyyo.lazy.gen.ts`, ...) are read by nothing;
 * they are known only to be reported and moved (`leftovers`).
 */
export interface ProjectLayout {
  /** The folder of leyyo in a package: `src/leyyo`. */
  readonly folder: string;
  /** The files in it: `src/leyyo/namespace.ts`, `src/leyyo/gen/lazy.ts`, ... */
  readonly paths: LayoutPaths;
  /** Whether a path, with its extension or without, is a generated lazy module, of one entry too. */
  isLazyModule(file: string): boolean;
  /** Whether a path, with its extension or without, is the generated types module. */
  isModelsModule(file: string): boolean;
  /** Whether a path below `src` is in `src/leyyo/gen/`, the folder itself too. */
  isGenerated(file: string): boolean;
  /**
   * The files of leyyo in `dir` that stand at a place from before `src/leyyo/`, each with its place
   * there: `src/namespace.ts` with a `defineNamespace(...)`, `src/guard.ts` with a
   * `packageGuard.register(...)`, `src/leyyo.<name>.gen.ts`. `leyyo doctor` reports them and
   * `leyyo codemod layout` moves them.
   */
  leftovers(dir: string): readonly LayoutLeftover[];
}

/** A file of leyyo outside `src/leyyo/`, relative to the package. */
export interface LayoutLeftover {
  readonly file: string;
  /** Its place in `src/leyyo/`. */
  readonly target: string;
}

const FOLDER = 'src/leyyo';
const LAZY_MODULE = /(?:^|\/)src\/leyyo\/gen\/lazy(?:\.[^/]+)?(?:\.[cm]?[jt]s)?$/;
const MODELS_MODULE = /(?:^|\/)src\/leyyo\/gen\/models(?:\.[cm]?[jt]s)?$/;
const GENERATED_FOLDER = /(?:^|\/)src\/leyyo\/gen(?:\/|$)/;
/** The files written by hand: the old place, and the call that tells one from another file. */
const OLD_FILES = [
  { key: 'namespace', file: 'src/namespace.ts', call: /\bdefineNamespace\s*\(/ },
  { key: 'guard', file: 'src/guard.ts', call: /\bpackageGuard\s*\.\s*register\s*\(/ },
] as const;
/** A generated module at its old place: `leyyo.models.gen.ts`, `leyyo.lazy.main.gen.ts`. */
const OLD_GENERATED = /^leyyo\.(lazy|isolated|models)(?:\.(.+))?\.gen\.ts$/;

class ProjectLayoutImpl implements ProjectLayout {
  readonly folder = FOLDER;
  readonly paths: LayoutPaths = {
    namespace: `${FOLDER}/namespace.ts`,
    guard: `${FOLDER}/guard.ts`,
    lazy: `${FOLDER}/gen/lazy.ts`,
    isolated: `${FOLDER}/gen/isolated.ts`,
    models: `${FOLDER}/gen/models.ts`,
    lazyOf: (entry) => `${FOLDER}/gen/lazy.${entry}.ts`,
  };

  isLazyModule(file: string): boolean {
    return LAZY_MODULE.test(file);
  }

  isModelsModule(file: string): boolean {
    return MODELS_MODULE.test(file);
  }

  isGenerated(file: string): boolean {
    return GENERATED_FOLDER.test(file);
  }

  leftovers(dir: string): readonly LayoutLeftover[] {
    const src = path.join(dir, 'src');
    if (!fs.existsSync(src)) {
      return [];
    }
    const found: LayoutLeftover[] = [];
    for (const { key, file, call } of OLD_FILES) {
      const full = path.join(dir, file);
      // A file of that name may be anything else: a guard of the application, a type `Namespace`.
      if (fs.existsSync(full) && call.test(fs.readFileSync(full, 'utf8'))) {
        found.push({ file, target: this.paths[key] });
      }
    }
    for (const name of fs.readdirSync(src).sort()) {
      const [, kind, entry] = OLD_GENERATED.exec(name) ?? [];
      if (kind === 'lazy' && entry !== undefined) {
        found.push({ file: `src/${name}`, target: this.paths.lazyOf(entry) });
      } else if (
        (kind === 'lazy' || kind === 'isolated' || kind === 'models') &&
        entry === undefined
      ) {
        found.push({ file: `src/${name}`, target: this.paths[kind] });
      }
    }
    return found;
  }
}

/** Where the files of leyyo stand in a package. */
export const projectLayout: ProjectLayout = new ProjectLayoutImpl();
