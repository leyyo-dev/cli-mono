import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jsonFile } from './json-file.ts';
import type { PackageJsonFile } from './package-json.ts';
import { projectWorkspaces } from './project-workspaces.ts';

/** A system file of a project that is not the shared one. */
export interface ProjectFileProblem {
  /** Relative to the project, with `/`. */
  readonly file: string;
  readonly message: string;
  /** The text it should have. */
  readonly text: string;
}

/**
 * The system files of a monorepo (Git, Prettier, ESLint, TypeScript, Vitest, knip, the commit
 * hook), the same in every project: `leyyo new --mono` writes them, `leyyo-build files` and
 * `leyyo doctor` compare them. Their only source is `src/assets/project/` of this package; only the
 * name of the project differs, and `types` of a package that front ends use too.
 */
export interface ProjectFiles {
  /** The commit hook (`.githooks/pre-commit`) of every project that commits with the CLI. */
  readonly hook: string;
  /** The templates by their place in the project, for `leyyo new`; `workspace` is one's folder. */
  templates(workspace: string): ReadonlyMap<string, string>;
  /** Whether the project keeps to them: a monorepo of the leyyo scope (`@leyyo/<name>-mono`). */
  isKept(root: string): boolean;
  /** The files that differ from the shared ones; none when the project does not keep to them. */
  problems(root: string): readonly ProjectFileProblem[];
  /** Writes the shared text into every file that differs; gives what it wrote. */
  write(root: string): readonly ProjectFileProblem[];
}

const FOLDER = fileURLToPath(new URL('./assets/project', import.meta.url));
const NAME_IN_TEXT = '__SCOPE__/__NAME__-mono';
const HOOK = '.githooks/pre-commit';

class ProjectFilesImpl implements ProjectFiles {
  get hook(): string {
    return fs.readFileSync(path.join(FOLDER, 'root', 'dot-githooks', 'pre-commit.tpl'), 'utf8');
  }

  templates(workspace: string): ReadonlyMap<string, string> {
    return new Map([
      ...this._read('root', ''),
      ...this._read('workspace', `${workspace.replace(/\/$/, '')}/`),
    ]);
  }

  isKept(root: string): boolean {
    return /^@leyyo\/.+-mono$/.test(this._json(root).name ?? '');
  }

  problems(root: string): readonly ProjectFileProblem[] {
    if (!this.isKept(root)) {
      return [];
    }
    const name = this._json(root).name ?? '';
    const found: ProjectFileProblem[] = [];
    const compare = (templates: ReadonlyMap<string, string>): void => {
      for (const [file, source] of templates) {
        const text = fs.readFileSync(source, 'utf8').replaceAll(NAME_IN_TEXT, name);
        const target = path.join(root, file);
        if (!fs.existsSync(target)) {
          found.push({ file, message: 'missing; every project has it', text });
        } else if (fs.readFileSync(target, 'utf8') !== text) {
          found.push({ file, message: 'differs from the file every project shares', text });
        } else if (file === HOOK && (fs.statSync(target).mode & 0o111) === 0) {
          found.push({ file, message: 'is not executable', text });
        }
      }
    };
    compare(this._read('root', ''));
    for (const workspace of this._workspaces(root)) {
      const { keywords } = this._json(path.join(root, workspace));
      const templates = new Map(this._read('workspace', `${workspace}/`));
      if (keywords?.includes('x-js-component') === true) {
        for (const [file, source] of this._read('front-end', `${workspace}/`)) {
          templates.set(file, source);
        }
      }
      compare(templates);
    }
    return found;
  }

  write(root: string): readonly ProjectFileProblem[] {
    const problems = this.problems(root);
    for (const problem of problems) {
      const target = path.join(root, problem.file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, problem.text);
      if (problem.file === HOOK) {
        fs.chmodSync(target, 0o755);
      }
    }
    return problems;
  }

  /** The templates of a folder, by their place below `prefix`. */
  private _read(folder: string, prefix: string): Map<string, string> {
    const base = path.join(FOLDER, folder);
    const found = new Map<string, string>();
    for (const name of fs.readdirSync(base, { recursive: true, encoding: 'utf8' }).sort()) {
      if (name.endsWith('.tpl')) {
        const parts = name.replace(/\.tpl$/, '').split(path.sep);
        const file = parts.map((p) => p.replace(/^dot-/, '.')).join('/');
        found.set(`${prefix}${file}`, path.join(base, name));
      }
    }
    return found;
  }

  private _workspaces(root: string): string[] {
    return projectWorkspaces
      .foldersOf(root, this._json(root).workspaces ?? [])
      .filter((w) => fs.existsSync(path.join(root, w, 'package.json')))
      .sort();
  }

  private _json(dir: string): PackageJsonFile {
    // Missing or not valid JSON: other checks name it (`leyyo doctor`).
    return jsonFile.read(path.join(dir, 'package.json')) ?? {};
  }
}

/** The system files every project shares, and their check. */
export const projectFiles: ProjectFiles = new ProjectFilesImpl();
