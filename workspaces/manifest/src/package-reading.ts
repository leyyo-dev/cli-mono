import fs from 'node:fs';
import path from 'node:path';
import { Project, ts } from 'ts-morph';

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
   * The syntax tree of `file` (absolute), its nodes with their parents: the one of the kept
   * package when it holds the file, else parsed now.
   */
  tree(file: string): ts.SourceFile;
}

class PackageReadingImpl implements PackageReading {
  /** What the running `share` has read; `undefined` outside one. */
  private _shared: Shared | undefined;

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
        project.addSourceFilesAtPaths([
          `${src}/**/*.ts`,
          `!${src}/**/*.test.ts`,
          `!${src}/**/*.d.ts`,
          `!${src}/assets/**`,
        ]);
      }
      return project;
    });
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
}

/** One reading of packages for several questions. */
export const packageReading: PackageReading = new PackageReadingImpl();
