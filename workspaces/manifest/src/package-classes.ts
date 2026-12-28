import fs from 'node:fs';
import path from 'node:path';
import { type ClassDeclaration, Node, type Project, type SourceFile, ts } from 'ts-morph';
import { packageJson } from './package-json.ts';
import { exportedNode } from './exported-node.ts';
import type { ManifestSameName } from './manifest.ts';
import { manifestRef } from './manifest-ref.ts';

/** A name a file imports: its name in the module (`default`, `*` for a namespace), and the module. */
export interface ImportedName {
  readonly name: string;
  readonly from: string;
}

/**
 * The top-level classes of a package, told apart where two have one name (2026-12-24):
 * `src/billing/address.ts` and `src/shipping/address.ts` may each have an `Address`. Read from the
 * syntax alone: a name is followed through the imports and the re-exports of the package, never
 * with the type checker (common-2069).
 */
export interface PackageClasses {
  /** The classes of the package in `dir`, whose files `project` holds. */
  reader(project: Project, dir: string): ClassReader;
}

/** The classes of one package (`PackageClasses.reader`). */
export interface ClassReader {
  /** Whether several top-level classes of the package have this name. */
  isShared(name: string): boolean;
  /** The reference of a class inside its package: `Address`, or `billing/address#Address`. */
  refOf(cls: ClassDeclaration): string;
  /**
   * The class of the package that `name` stands for in `file`: declared there, or imported (also
   * under an alias, by default, or through files that re-export it). A name not found that way is
   * the one class of the package that has it; `undefined` for a name of another package, and for
   * a shared name whose import cannot be followed: it is never guessed.
   */
  find(file: SourceFile, name: string): ClassDeclaration | undefined;
  /** What `find` answers for an import of `file`, whatever name the file gives it. */
  imported(file: SourceFile, imported: ImportedName): ClassDeclaration | undefined;
  /** The class another package names with `spec` (`@acme/kit/billing/Address`), by the exports. */
  exportedAs(spec: string): ClassDeclaration | undefined;
  /** The class a reference of the package names (`refOf`). */
  named(ref: string): ClassDeclaration | undefined;
  /** What a file imports, by the name used in the file. */
  importsOf(file: SourceFile): ReadonlyMap<string, ImportedName>;
  /** The `sameNames` of the manifest: none for a package whose class names are all unique. */
  sameNames(): readonly ManifestSameName[];
  /** The entry points of the package: `exports` (a pattern for each of its files), else `main`. */
  entries(): readonly PackageEntry[];
  /** The file of the package that `from`, written in `file`, names; `undefined` for another package. */
  moduleOf(file: SourceFile, from: string): SourceFile | undefined;
}

/** An entry point of a package: the module it is imported by, and its file. */
interface PackageEntry {
  readonly spec: string;
  readonly file: SourceFile;
}

/** How many files a name is followed through. */
const MAX_DEPTH = 20;

class PackageClassesImpl implements PackageClasses {
  reader(project: Project, dir: string): ClassReader {
    return new ClassReaderImpl(project, dir);
  }
}

class ClassReaderImpl implements ClassReader {
  private readonly _project: Project;
  private readonly _dir: string;
  /** The top-level classes by their name, in the order of the files. */
  private readonly _byName = new Map<string, ClassDeclaration[]>();
  private readonly _imports = new Map<SourceFile, ReadonlyMap<string, ImportedName>>();
  /** The package.json of the package, read once (`_json`). */
  private _package: Readonly<Record<string, unknown>> | undefined;
  /** The entry points of the package, read once (`entries`). */
  private _entryPoints: readonly PackageEntry[] | undefined;
  /** The compiler options of the package, for a module that is no relative path. */
  private _options: ts.CompilerOptions | undefined;

  constructor(project: Project, dir: string) {
    this._project = project;
    this._dir = dir;
    for (const file of project.getSourceFiles()) {
      for (const cls of file.getClasses()) {
        const name = cls.getName();
        if (name !== undefined) {
          this._byName.set(name, [...(this._byName.get(name) ?? []), cls]);
        }
      }
    }
  }

  isShared(name: string): boolean {
    return (this._byName.get(name)?.length ?? 0) > 1;
  }

  refOf(cls: ClassDeclaration): string {
    const name = cls.getName() ?? '';
    return this.isShared(name) ? manifestRef.ofFile(this._fileOf(cls), name) : name;
  }

  find(file: SourceFile, name: string): ClassDeclaration | undefined {
    const imported = this.importsOf(file).get(name);
    return imported === undefined
      ? (file.getClass(name) ?? this._only(name))
      : this.imported(file, imported);
  }

  imported(file: SourceFile, imported: ImportedName): ClassDeclaration | undefined {
    return this._isOwn(imported.from)
      ? (this._followed(file, imported, 0) ?? this._only(imported.name))
      : undefined;
  }

  exportedAs(spec: string): ClassDeclaration | undefined {
    const at = spec.lastIndexOf('/');
    const entry = this.entries().find((e) => e.spec === spec.slice(0, at));
    return entry === undefined ? undefined : this._exported(entry.file, spec.slice(at + 1), 0);
  }

  named(ref: string): ClassDeclaration | undefined {
    const parsed = manifestRef.parse(ref);
    if (parsed.kind !== 'local') {
      return undefined;
    }
    return parsed.file === undefined
      ? this._only(parsed.name)
      : this._byName.get(parsed.name)?.find((c) => this.refOf(c) === ref);
  }

  importsOf(file: SourceFile): ReadonlyMap<string, ImportedName> {
    let imports = this._imports.get(file);
    if (imports === undefined) {
      const found = new Map<string, ImportedName>();
      for (const declaration of file.getImportDeclarations()) {
        const from = declaration.getModuleSpecifierValue();
        for (const named of declaration.getNamedImports()) {
          found.set(named.getAliasNode()?.getText() ?? named.getName(), {
            name: named.getName(),
            from,
          });
        }
        const byDefault = declaration.getDefaultImport()?.getText();
        if (byDefault !== undefined) {
          found.set(byDefault, { name: 'default', from });
        }
        const namespace = declaration.getNamespaceImport()?.getText();
        if (namespace !== undefined) {
          found.set(namespace, { name: '*', from });
        }
      }
      imports = found;
      this._imports.set(file, imports);
    }
    return imports;
  }

  sameNames(): readonly ManifestSameName[] {
    const shared = [...this._byName.values()].filter((c) => c.length > 1).flat();
    if (shared.length === 0 && !this._isRenamedToClass()) {
      return [];
    }
    /** Every name an entry point exports for a class, as another package writes it. */
    const exported = new Map<ClassDeclaration, string[]>();
    for (const { spec, file } of this.entries()) {
      for (const name of this._namesOf(file, new Set())) {
        const cls = this._exported(file, name, 0);
        // A unique class under its own name is what a reader takes without being told.
        if (cls !== undefined && (this.isShared(cls.getName() ?? '') || this._isTaken(cls, name))) {
          exported.set(cls, [...(exported.get(cls) ?? []), manifestRef.ofPackage(spec, name)]);
        }
      }
    }
    return [...new Set([...shared, ...exported.keys()])]
      .map((cls): ManifestSameName => {
        const exports = exported.get(cls);
        return {
          name: cls.getName() ?? '',
          ref: this.refOf(cls),
          file: this._fileOf(cls),
          line: cls.getStartLineNumber(),
          ...(exports === undefined ? {} : { exports: exports.sort() }),
        };
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.file < b.file ? -1 : 1));
  }

  /** Whether `cls` is exported as `name`, which is the name of another class of the package. */
  private _isTaken(cls: ClassDeclaration, name: string): boolean {
    return cls.getName() !== name && this._byName.has(name);
  }

  /** Whether an `export { A as B }` of the package gives something the name of a class of it. */
  private _isRenamedToClass(): boolean {
    return this._project
      .getSourceFiles()
      .some((f) =>
        f
          .getExportDeclarations()
          .some((d) =>
            d.getNamedExports().some((e) => this._byName.has(e.getAliasNode()?.getText() ?? '')),
          ),
      );
  }

  /** The one class of the package with this name; none when several have it. */
  private _only(name: string): ClassDeclaration | undefined {
    return this.isShared(name) ? undefined : this._byName.get(name)?.[0];
  }

  private _fileOf(cls: ClassDeclaration): string {
    return path.relative(this._dir, cls.getSourceFile().getFilePath()).split(path.sep).join('/');
  }

  private _isOwn(from: string): boolean {
    return manifestRef.isOwnModule(from) || manifestRef.packageOf(from) === this._json()['name'];
  }

  private _json(): Readonly<Record<string, unknown>> {
    this._package ??= (packageJson.read(this._dir) ?? {}) as Record<string, unknown>;
    return this._package;
  }

  /** The class an import of `file` leads to, followed to its declaration. */
  private _followed(
    file: SourceFile,
    imported: ImportedName,
    depth: number,
  ): ClassDeclaration | undefined {
    const target = this.moduleOf(file, imported.from);
    return target === undefined ? undefined : this._exported(target, imported.name, depth + 1);
  }

  /** The class a name stands for in `file`: declared there, or imported from the package. */
  private _declared(file: SourceFile, name: string, depth: number): ClassDeclaration | undefined {
    const cls = file.getClass(name);
    const imported = cls === undefined ? this.importsOf(file).get(name) : undefined;
    return imported === undefined || !this._isOwn(imported.from)
      ? cls
      : this._followed(file, imported, depth);
  }

  /** The class `file` exports as `name`, itself or from another file of the package. */
  private _exported(file: SourceFile, name: string, depth: number): ClassDeclaration | undefined {
    if (depth > MAX_DEPTH) {
      return undefined;
    }
    if (name === 'default') {
      const byDefault = file.getClasses().find((c) => exportedNode.isDefault(c));
      const assigned = file.getExportAssignment((a) => !a.isExportEquals())?.getExpression();
      if (byDefault !== undefined || Node.isIdentifier(assigned)) {
        return byDefault ?? this._declared(file, assigned?.getText() ?? '', depth);
      }
    } else {
      const own = file.getClass(name);
      if (own?.hasExportKeyword() === true && !own.hasDefaultKeyword()) {
        return own;
      }
    }
    const stars: SourceFile[] = [];
    for (const declaration of file.getExportDeclarations()) {
      const from = declaration.getModuleSpecifierValue();
      for (const named of declaration.getNamedExports()) {
        if ((named.getAliasNode()?.getText() ?? named.getName()) === name) {
          return from === undefined
            ? this._declared(file, named.getName(), depth)
            : this._isOwn(from)
              ? this._followed(file, { name: named.getName(), from }, depth)
              : undefined;
        }
      }
      if (from !== undefined && declaration.isNamespaceExport() && this._isOwn(from)) {
        const isStar = declaration.getNamespaceExport() === undefined;
        const target = isStar ? this.moduleOf(file, from) : undefined;
        stars.push(...(target === undefined ? [] : [target]));
      }
    }
    // A declaration of the file itself wins over `export *`, which never carries `default`.
    if (name === 'default' || this._hasOther(file, name)) {
      return undefined;
    }
    const found = new Set(
      stars.flatMap((s) => {
        const cls = this._exported(s, name, depth + 1);
        return cls === undefined ? [] : [cls];
      }),
    );
    // Two `export *` that give one name two classes export neither (TS2308).
    return found.size === 1 ? [...found][0] : undefined;
  }

  /** Whether a file exports a declaration of this name that is no class. */
  private _hasOther(file: SourceFile, name: string): boolean {
    const other =
      file.getVariableStatement((s) => s.getDeclarations().some((d) => d.getName() === name)) ??
      file.getFunction(name) ??
      file.getEnum(name) ??
      file.getInterface(name) ??
      file.getTypeAlias(name);
    return other?.hasExportKeyword() === true;
  }

  /** The names a file may export for a class, those behind `export *` too. */
  private _namesOf(file: SourceFile, seen: Set<SourceFile>): Set<string> {
    const names = new Set<string>();
    if (seen.has(file)) {
      return names;
    }
    seen.add(file);
    for (const cls of file.getClasses()) {
      if (exportedNode.isDefault(cls)) {
        names.add('default');
      } else if (cls.hasExportKeyword()) {
        names.add(cls.getName() ?? '');
      }
    }
    if (file.getExportAssignment((a) => !a.isExportEquals()) !== undefined) {
      names.add('default');
    }
    for (const declaration of file.getExportDeclarations()) {
      for (const named of declaration.getNamedExports()) {
        names.add(named.getAliasNode()?.getText() ?? named.getName());
      }
      const from = declaration.getModuleSpecifierValue();
      if (
        from !== undefined &&
        declaration.isNamespaceExport() &&
        declaration.getNamespaceExport() === undefined &&
        this._isOwn(from)
      ) {
        const target = this.moduleOf(file, from);
        const behind = target === undefined ? [] : [...this._namesOf(target, seen)];
        behind.filter((n) => n !== 'default').forEach((n) => names.add(n));
      }
    }
    return names;
  }

  moduleOf(file: SourceFile, from: string): SourceFile | undefined {
    if (!this._isOwn(from)) {
      return undefined;
    }
    if (from.startsWith('.')) {
      return this._fileAt(path.resolve(path.dirname(file.getFilePath()), from));
    }
    const entry = this.entries().find((e) => e.spec === from);
    if (entry !== undefined) {
      return entry.file;
    }
    // `imports` of package.json, `paths` of the tsconfig.
    const { resolvedModule } = ts.resolveModuleName(
      from,
      file.getFilePath(),
      this._compilerOptions(),
      ts.sys,
    );
    return resolvedModule === undefined
      ? undefined
      : this._sourceOf(path.relative(this._dir, resolvedModule.resolvedFileName));
  }

  private _compilerOptions(): ts.CompilerOptions {
    if (this._options === undefined) {
      const file = path.join(this._dir, 'tsconfig.json');
      const read = fs.existsSync(file) ? ts.readConfigFile(file, (f) => ts.sys.readFile(f)) : {};
      const { options } = ts.parseJsonConfigFileContent(read.config ?? {}, ts.sys, this._dir);
      this._options = { ...options, moduleResolution: ts.ModuleResolutionKind.Bundler };
    }
    return this._options;
  }

  private _fileAt(base: string): SourceFile | undefined {
    for (const candidate of [
      base,
      base.replace(/\.([cm]?)js$/, '.$1ts'),
      `${base}.ts`,
      `${base}.js`,
      path.join(base, 'index.ts'),
      path.join(base, 'index.js'),
    ]) {
      const found = this._project.getSourceFile(candidate);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  /** The source of a file package.json names: `dist/billing/index.js` → `src/billing/index.ts`. */
  private _sourceOf(target: string): SourceFile | undefined {
    const clean = path.normalize(target).replace(/\.d\.([cm]?)ts$/, '.$1js');
    return (
      this._fileAt(path.join(this._dir, clean)) ??
      this._fileAt(path.join(this._dir, clean.replace(/^[^\\/]+(?=[\\/])/, 'src')))
    );
  }

  entries(): readonly PackageEntry[] {
    if (this._entryPoints !== undefined) {
      return this._entryPoints;
    }
    const json = this._json();
    const name = typeof json['name'] === 'string' ? json['name'] : path.basename(this._dir);
    const written = json['exports'];
    const entries: PackageEntry[] = [];
    const add = (spec: string, targets: readonly string[]): void => {
      const file = targets.map((t) => this._sourceOf(t)).find((f) => f !== undefined);
      if (file !== undefined && !entries.some((e) => e.spec === spec)) {
        entries.push({ spec, file });
      }
    };
    const isMap =
      typeof written === 'object' &&
      written !== null &&
      Object.keys(written).some((k) => k.startsWith('.'));
    const map: Readonly<Record<string, unknown>> = isMap
      ? (written as Record<string, unknown>)
      : { '.': written ?? json['main'] ?? json['types'] };
    for (const [key, value] of Object.entries(map)) {
      const targets = this._targetsOf(value);
      const spec = key === '.' ? name : `${name}/${key.slice(2)}`;
      if (!key.includes('*')) {
        add(spec, targets);
        continue;
      }
      for (const star of new Set(targets.flatMap((t) => this._starsOf(t)))) {
        add(
          spec.replace('*', star),
          targets.map((t) => t.replaceAll('*', star)),
        );
      }
    }
    this._entryPoints = entries;
    return entries;
  }

  /** The files an `exports` value names, under any condition. */
  private _targetsOf(value: unknown): string[] {
    if (typeof value === 'string') {
      return [value];
    }
    return typeof value === 'object' && value !== null
      ? Object.values(value).flatMap((v) => this._targetsOf(v))
      : [];
  }

  /** What the `*` of a target (`./dist/areas/*.js`) stands for, over the files of the package. */
  private _starsOf(target: string): string[] {
    const clean = path.posix.normalize(target).replace(/^(?:dist|src)\//, '');
    const [before = '', after = ''] = clean.replace(/\.(?:d\.)?[cm]?[jt]s$/, '').split('*');
    return this._project.getSourceFiles().flatMap((f) => {
      const file = path
        .relative(this._dir, f.getFilePath())
        .split(path.sep)
        .join('/')
        .replace(/^(?:dist|src)\//, '')
        .replace(/\.[cm]?[jt]s$/, '');
      return file.length > before.length + after.length &&
        file.startsWith(before) &&
        file.endsWith(after)
        ? [file.slice(before.length, file.length - after.length)]
        : [];
    });
  }
}

/** The top-level classes of a package, told apart by their file where a name is shared. */
export const packageClasses: PackageClasses = new PackageClassesImpl();
