import fs from 'node:fs';
import path from 'node:path';
import { ModuleKind, ModuleResolutionKind, Project, ts } from 'ts-morph';

/** What a `share` has read. */
interface Shared {
  /** The results of `once`, by their name. */
  readonly read: Map<string, unknown>;
  /** The package whose parsed files are kept (`keep`). */
  dir: string | undefined;
  /** Its parsed files, by what they are. */
  readonly projects: Map<string, Project>;
}

/**
 * One reading of the sources of packages for several questions (common-2069): `leyyo doctor` asks
 * a dozen checks about each package, and each parsed the package again and read the manifests of
 * its dependencies again. Outside a `share` nothing is kept: every question reads the files anew.
 */
export interface PackageReading {
  /**
   * Runs `work` with one reading of every manifest it asks for. Nothing is kept after it, and
   * nothing may be written to the packages inside it. One inside another shares with it.
   */
  share<T>(work: () => T): T;
  /**
   * Runs `work`, the questions about the package in `dir`, with its files parsed once. Only one
   * package is kept at a time, so a monorepo of many packages never holds them all in memory.
   */
  keep<T>(dir: string, work: () => T): T;
  /** `read()`, once per `share` for one `name`; outside one, every time. */
  once<T>(name: string, read: () => T): T;
  /**
   * The source files of the package in `dir`, parsed without its dependencies: `src` without
   * tests, declaration files and `src/assets`.
   */
  project(dir: string): Project;
  /**
   * A second project of the package in `dir` (`kind`), made by `create`, kept as `project` is.
   * What is added to it stays for the next question.
   */
  sideProject(dir: string, kind: string, create: () => Project): Project;
  /**
   * The declaration files of the packages that the package of `project` (one of `project()`)
   * imports, read as they are asked for, and its folder; `undefined` for any other project.
   */
  library(project: Project): PackageLibrary | undefined;
  /**
   * The syntax tree of `file` (absolute), its nodes with their parents: the one of the kept
   * package when it holds the file, else parsed now.
   */
  tree(file: string): ts.SourceFile;
  /**
   * A reading of the package in `dir` that lasts across runs (`leyyo extract --watch`, nvl-1057): each
   * `run` is a `keep` of its own, with nothing of `once` kept, but the parsed files stay; a file
   * whose text changed on disk since is parsed again, a removed one is dropped and a new one of
   * `src` is added. What a run writes (`types.json`, the generated files) is read again by the
   * next run.
   */
  lasting(dir: string): LastingReading;
}

/** The declaration files of the packages a package imports. */
interface PackageLibrary {
  /** The folder of the package that imports them. */
  readonly dir: string;
  readonly project: Project;
}

/** The parsed files of one package, kept from one run to the next. */
export interface LastingReading {
  /** Runs `work` as `keep` runs it, on the kept files brought up to date first. */
  run<T>(work: () => T): T;
}

class PackageReadingImpl implements PackageReading {
  /** What the running `share` has read; `undefined` outside one. */
  private _shared: Shared | undefined;
  /** The declaration files beside the sources of a package, by the project of the sources. */
  private readonly _libraries = new WeakMap<Project, { dir: string; project?: Project }>();

  share<T>(work: () => T): T {
    if (this._shared !== undefined) {
      return work();
    }
    this._shared = { read: new Map(), dir: undefined, projects: new Map() };
    try {
      return work();
    } finally {
      this._shared = undefined;
    }
  }

  keep<T>(dir: string, work: () => T): T {
    return this.share(() => {
      const shared = this._shared;
      if (shared === undefined || shared.dir !== undefined) {
        return work();
      }
      shared.dir = path.resolve(dir);
      try {
        return work();
      } finally {
        shared.dir = undefined;
        shared.projects.clear();
      }
    });
  }

  once<T>(name: string, read: () => T): T {
    const shared = this._shared;
    if (shared === undefined) {
      return read();
    }
    if (!shared.read.has(name)) {
      shared.read.set(name, read());
    }
    return shared.read.get(name) as T;
  }

  project(dir: string): Project {
    return this.sideProject(dir, 'sources', () => {
      const project = new Project({
        skipAddingFilesFromTsConfig: true,
        skipFileDependencyResolution: true,
      });
      const src = path.join(dir, 'src');
      if (fs.existsSync(src)) {
        project.addSourceFilesAtPaths(SOURCE_GLOBS(src));
      }
      this._libraries.set(project, { dir });
      return project;
    });
  }

  library(project: Project): PackageLibrary | undefined {
    const library = this._libraries.get(project);
    if (library === undefined) {
      return undefined;
    }
    library.project ??= this.sideProject(
      library.dir,
      'types',
      () =>
        new Project({
          skipAddingFilesFromTsConfig: true,
          compilerOptions: {
            module: ModuleKind.NodeNext,
            moduleResolution: ModuleResolutionKind.NodeNext,
            allowImportingTsExtensions: true,
          },
        }),
    );
    return { dir: library.dir, project: library.project };
  }

  sideProject(dir: string, kind: string, create: () => Project): Project {
    const shared = this._shared;
    if (shared?.dir !== path.resolve(dir)) {
      return create();
    }
    let project = shared.projects.get(kind);
    if (project === undefined) {
      project = create();
      shared.projects.set(kind, project);
    }
    return project;
  }

  tree(file: string): ts.SourceFile {
    const kept = this._shared?.projects.get('sources')?.getSourceFile(file);
    return (
      kept?.compilerNode ??
      ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    );
  }

  lasting(dir: string): LastingReading {
    return new LastingReadingImpl(this, path.resolve(dir));
  }

  /** Runs `work` with `projects` as the kept files of `dir`; `keep` of a lasting reading. */
  keepWith<T>(dir: string, projects: Map<string, Project>, work: () => T): T {
    if (this._shared !== undefined) {
      return work();
    }
    this._shared = { read: new Map(), dir, projects };
    try {
      return work();
    } finally {
      this._shared = undefined;
    }
  }
}

/** The kept projects of a package, brought up to date at the start of every run. */
class LastingReadingImpl implements LastingReading {
  private readonly _projects = new Map<string, Project>();

  constructor(
    private readonly _reading: PackageReadingImpl,
    private readonly _dir: string,
  ) {}

  run<T>(work: () => T): T {
    this._refresh();
    return this._reading.keepWith(this._dir, this._projects, work);
  }

  /** Parses again what changed on disk, drops what is gone, adds the new files of `src`. */
  private _refresh(): void {
    for (const project of this._projects.values()) {
      for (const file of project.getSourceFiles()) {
        if (file.isInNodeModules() || file.isFromExternalLibrary()) {
          continue;
        }
        const filePath = file.getFilePath();
        let text: string | undefined;
        try {
          text = fs.readFileSync(filePath, 'utf8');
        } catch {
          text = undefined;
        }
        if (text === undefined) {
          project.removeSourceFile(file);
        } else if (text !== file.getFullText()) {
          file.replaceWithText(text);
        }
      }
    }
    const sources = this._projects.get('sources');
    const src = path.join(this._dir, 'src');
    if (sources !== undefined && fs.existsSync(src)) {
      sources.addSourceFilesAtPaths(SOURCE_GLOBS(src));
    }
  }
}

/** The files of `src` that `project` parses: no tests, declaration files or assets. */
const SOURCE_GLOBS = (src: string): string[] => [
  `${src}/**/*.ts`,
  `!${src}/**/*.test.ts`,
  `!${src}/**/*.d.ts`,
  `!${src}/assets/**`,
];

/** One reading of packages for several questions. */
export const packageReading: PackageReading = new PackageReadingImpl();
