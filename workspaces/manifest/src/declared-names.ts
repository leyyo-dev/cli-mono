import fs from 'node:fs';
import path from 'node:path';
import { type ClassDeclaration, Node, type Project, type SourceFile } from 'ts-morph';
import { baseClass } from './base-class.ts';
import { dependencyFile } from './dependency-file.ts';
import { fileIndex } from './file-index.ts';
import { installedDir } from './installed.ts';
import { packageReading } from './package-reading.ts';

/** How deep re-exports are followed, so a cycle of them ends. */
const MAX_DEPTH = 20;

/**
 * The names of the language and the platform that types use most. None of them is a function, a
 * class of a package or a generic whose arguments have defaults, which is all a caller asks, so
 * the type checker is not started for them.
 */
const GLOBALS: ReadonlySet<string> = new Set([
  'AbortSignal',
  'Array',
  'Date',
  'Error',
  'Exclude',
  'Extract',
  'Map',
  'NonNullable',
  'Omit',
  'Partial',
  'Pick',
  'Promise',
  'Readonly',
  'ReadonlyArray',
  'ReadonlyMap',
  'ReadonlySet',
  'Record',
  'RegExp',
  'Required',
  'Set',
  'URL',
]);

/**
 * What a name stands for, read from the files that declare it (nvl-1062): the own file, the file of
 * a relative import, the declaration files of an imported package, through re-exports. The type
 * checker answers the same, but its program first reads the types of every dependency, and one
 * question builds it: about a quarter of an extraction. It is asked only for what the text of the
 * files does not say (a global, a name inside a function, a path alias).
 */
export interface DeclaredNames {
  /** The declarations `name` (an identifier) stands for, through its import. */
  of(name: Node): readonly Node[];
  /**
   * `of` without the type checker: empty for a well-known global (`Date`, `Record`), `undefined`
   * for what only the type checker knows.
   */
  read(name: Node): readonly Node[] | undefined;
  /**
   * The class `cls` extends, also through `remoteContract.of(...)`, of the package or of the
   * declaration files of another one; `undefined` without one.
   */
  baseOf(cls: ClassDeclaration): ClassDeclaration | undefined;
  /** The declarations a module exports as `name`, its re-exports followed. */
  exported(file: SourceFile, name: string): readonly Node[];
  /** The declaration file of package `specifier` as the package of `project` resolves it. */
  packageFile(project: Project, specifier: string): SourceFile | undefined;
  /** The file a relative specifier of `file` names, of the sources or of a package. */
  relative(file: SourceFile, specifier: string): SourceFile | undefined;
}

class DeclaredNamesImpl implements DeclaredNames {
  of(name: Node): readonly Node[] {
    const read = this.read(name);
    if (read !== undefined) {
      return read;
    }
    const symbol = name.getSymbol();
    const target = symbol?.isAlias() === true ? symbol.getAliasedSymbol() : symbol;
    return target?.getDeclarations() ?? [];
  }

  read(name: Node): readonly Node[] | undefined {
    if (!Node.isIdentifier(name)) {
      return undefined;
    }
    const text = name.getText();
    for (const above of name.getAncestors()) {
      // Inside a function or a namespace a name may be a local one.
      if (
        Node.isBlock(above) ||
        Node.isModuleBlock(above) ||
        (Node.isParametered(above) && above.getParameters().some((p) => p.getName() === text))
      ) {
        return undefined;
      }
      if (Node.isTypeParametered(above)) {
        const parameter = above.getTypeParameters().find((p) => p.getName() === text);
        if (parameter !== undefined) {
          return [parameter];
        }
      }
    }
    const file = name.getSourceFile();
    const own = this._declaredIn(file, text);
    if (own.length > 0) {
      return own;
    }
    if (GLOBALS.has(text) && !fileIndex.imports(file).has(text)) {
      return [];
    }
    return this._imported(file, text, 0);
  }

  baseOf(cls: ClassDeclaration): ClassDeclaration | undefined {
    const expression = baseClass.expressionOf(cls);
    if (expression === undefined) {
      return undefined;
    }
    const read = this.read(expression);
    return read === undefined ? cls.getBaseClass() : read.find((d) => Node.isClassDeclaration(d));
  }

  exported(file: SourceFile, name: string): readonly Node[] {
    return this._exported(file, name, 0) ?? [];
  }

  packageFile(project: Project, specifier: string): SourceFile | undefined {
    const library = packageReading.library(project);
    if (library === undefined) {
      return undefined;
    }
    const dts = declarationFileOf(library.dir, specifier);
    return dts === undefined ? undefined : library.project.addSourceFileAtPathIfExists(dts);
  }

  relative(file: SourceFile, specifier: string): SourceFile | undefined {
    if (!specifier.startsWith('.')) {
      return undefined;
    }
    const base = path.resolve(path.dirname(file.getFilePath()), specifier);
    const project = file.getProject();
    if (file.isDeclarationFile()) {
      const stem = base.replace(/\.([cm]?)[jt]s$/, '');
      const kind = /\.([cm]?)[jt]s$/.exec(base)?.[1] ?? '';
      const found = [`${stem}.d.${kind}ts`, `${base}.d.ts`, path.join(base, 'index.d.ts')].find(
        (f) => fs.existsSync(f),
      );
      return found === undefined ? undefined : project.addSourceFileAtPathIfExists(found);
    }
    for (const candidate of [
      base,
      base.replace(/\.js$/, '.ts'),
      `${base}.ts`,
      path.join(base, 'index.ts'),
    ]) {
      const found = project.getSourceFile(candidate);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  /** What `file` declares at its top as `name`. */
  private _declaredIn(file: SourceFile, name: string): readonly Node[] {
    return [
      ...file.getInterfaces().filter((d) => d.getName() === name),
      file.getTypeAlias(name),
      file.getClass(name),
      file.getEnum(name),
      ...file.getFunctions().filter((d) => d.getName() === name),
      file.getVariableDeclaration(name),
    ].filter((d) => d !== undefined);
  }

  /** What the import of `name` in `file` stands for; `undefined` when it is not read here. */
  private _imported(file: SourceFile, name: string, depth: number): readonly Node[] | undefined {
    const imported = fileIndex.imports(file).get(name);
    const target = imported === undefined ? undefined : this._module(file, imported.from);
    return imported === undefined || target === undefined
      ? undefined
      : this._exported(target, imported.name, depth + 1);
  }

  /** What `file` exports as `name`; `undefined` when it exports none or it is not read here. */
  private _exported(file: SourceFile, name: string, depth: number): readonly Node[] | undefined {
    if (depth > MAX_DEPTH) {
      return undefined;
    }
    if (name === 'default') {
      const found = this._byDefault(file);
      if (found.length > 0) {
        return found;
      }
    }
    const own = this._declaredIn(file, name);
    if (own.length > 0) {
      return own;
    }
    const all: SourceFile[] = [];
    for (const declaration of file.getExportDeclarations()) {
      const specifier = declaration.getModuleSpecifierValue();
      const named = declaration
        .getNamedExports()
        .find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === name);
      if (named !== undefined) {
        if (specifier === undefined) {
          const local = this._declaredIn(file, named.getName());
          return local.length > 0 ? local : this._imported(file, named.getName(), depth + 1);
        }
        const target = this._module(file, specifier);
        return target === undefined
          ? undefined
          : this._exported(target, named.getName(), depth + 1);
      }
      if (
        specifier !== undefined &&
        declaration.isNamespaceExport() &&
        declaration.getNamespaceExport() === undefined
      ) {
        const target = this._module(file, specifier);
        if (target !== undefined) {
          all.push(target);
        }
      }
    }
    for (const target of all) {
      const found = this._exported(target, name, depth + 1);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  /** `export default class X`, and what `export default X` names. */
  private _byDefault(file: SourceFile): readonly Node[] {
    const written = [...file.getClasses(), ...file.getFunctions(), ...file.getInterfaces()].filter(
      (d) => d.hasDefaultKeyword(),
    );
    if (written.length > 0) {
      return written;
    }
    const expression = file
      .getExportAssignments()
      .find((a) => !a.isExportEquals())
      ?.getExpression();
    return Node.isIdentifier(expression) ? this._declaredIn(file, expression.getText()) : [];
  }

  private _module(file: SourceFile, specifier: string): SourceFile | undefined {
    if (specifier.startsWith('.')) {
      return this.relative(file, specifier);
    }
    if (!file.isDeclarationFile()) {
      return this.packageFile(file.getProject(), specifier);
    }
    // A package names another one: resolved from the folder of the file, as Node resolves it.
    const dts = declarationFileOf(path.dirname(file.getFilePath()), specifier);
    return dts === undefined ? undefined : file.getProject().addSourceFileAtPathIfExists(dts);
  }
}

/**
 * The `types` of an entry of `exports`. It may be split again by condition (axios:
 * `types: { require: './index.d.cts', default: './index.d.ts' }`), or stand below one
 * (`import: { types: ... }`).
 */
function exportedTypes(entry: unknown, isTypes = false): string | undefined {
  if (typeof entry === 'string') {
    return isTypes ? entry : undefined;
  }
  if (typeof entry !== 'object' || entry === null) {
    return undefined;
  }
  const conditions = entry as Readonly<Record<string, unknown>>;
  return (
    exportedTypes(conditions['types'], true) ??
    exportedTypes(conditions['import'], isTypes) ??
    exportedTypes(conditions['default'], isTypes)
  );
}

/** The declaration file `types` names, which may leave out `.d.ts` (`dist/index`). */
function existingTypes(folder: string, types: string | undefined): string | undefined {
  return types === undefined
    ? undefined
    : ['', '.d.ts', '/index.d.ts']
        .map((end) => path.join(folder, `${types}${end}`))
        .find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
}

/**
 * The declaration file of a package's entry (`exports['.'].types`, else `types`) or of one of its
 * subpaths (`@leyyo/rule-tr/types`: `exports['./types'].types`; without `exports`, the `.d.ts`
 * beside the path), found in the `node_modules` of the folder or of one above it. A country
 * package declares its format aliases and tags in such a subpath (cli-861).
 */
function declarationFileOf(dir: string, specifier: string): string | undefined {
  const name = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];
  if (name === undefined || name === '') {
    return undefined;
  }
  const subpath = `.${specifier.slice(name.length)}`;
  const folder = installedDir(dir, name);
  if (folder === undefined) {
    return undefined;
  }
  const json = (dependencyFile.read(folder, 'package.json') ?? {}) as {
    types?: string;
    exports?: Record<string, unknown>;
  };
  if (subpath === '.') {
    return existingTypes(folder, exportedTypes(json.exports?.['.']) ?? json.types);
  }
  if (json.exports !== undefined) {
    // Only what the package exports is read, as Node.js and TypeScript resolve it.
    return existingTypes(folder, exportedTypes(json.exports[subpath]));
  }
  return [`${subpath}.d.ts`, `${subpath}/index.d.ts`]
    .map((f) => path.join(folder, f))
    .find((f) => fs.existsSync(f));
}

/** Reads what a name stands for without the type checker. */
export const declaredNames: DeclaredNames = new DeclaredNamesImpl();
