import fs from 'node:fs';
import path from 'node:path';
import {
  Node,
  type ExportDeclaration,
  type ExportSpecifier,
  type ImportDeclaration,
  type ImportSpecifier,
  type SourceFile,
} from 'ts-morph';

/**
 * The relative imports and re-exports of a converted file as Node.js runs ES modules: the `.ts`
 * extension written (Node resolves no extension), and the names that are only types
 * (interfaces, type aliases) imported with `import type`, since Node strips the types and a value
 * import of an interface stops the start with `does not provide an export named` (cli-539).
 */
export interface RelativeImports {
  /**
   * The changes the imports of `sf` need, one text each; with `isWrite` (the default) they are
   * made in `sf`, without it `sf` stays as it is.
   */
  changesOf(sf: SourceFile, isWrite?: boolean): string[];
}

class RelativeImportsImpl implements RelativeImports {
  changesOf(sf: SourceFile, isWrite = true): string[] {
    const dir = path.dirname(sf.getFilePath());
    const project = sf.getProject();
    const exists = (file: string): boolean =>
      project.getSourceFile(file) !== undefined || fs.existsSync(file);
    const changes: string[] = [];
    for (const decl of [...sf.getImportDeclarations(), ...sf.getExportDeclarations()]) {
      const spec = decl.getModuleSpecifierValue();
      if (!spec?.startsWith('.')) {
        continue;
      }
      let file: string | undefined;
      if (/\.(?:[cm]?[jt]s|json)$/.test(spec)) {
        file = path.resolve(dir, spec);
      } else {
        const target = path.resolve(dir, spec);
        const fixed = exists(`${target}.ts`)
          ? `${spec}.ts`
          : exists(path.join(target, 'index.ts'))
            ? `${spec}/index.ts`
            : undefined;
        if (fixed !== undefined) {
          file = path.resolve(dir, fixed);
          changes.push('a relative import with the .ts extension');
          if (isWrite) {
            decl.setModuleSpecifier(fixed);
          }
        }
      }
      const target = file === undefined ? undefined : project.getSourceFile(file);
      if (target !== undefined) {
        changes.push(...this._types(decl, target, isWrite));
      }
    }
    return changes;
  }

  /** Marks the names of `decl` that are only types in `target` as type-only. */
  private _types(
    decl: ImportDeclaration | ExportDeclaration,
    target: SourceFile,
    isWrite: boolean,
  ): string[] {
    if (decl.isTypeOnly()) {
      return [];
    }
    const named: (ImportSpecifier | ExportSpecifier)[] = Node.isImportDeclaration(decl)
      ? decl.getNamedImports()
      : decl.getNamedExports();
    const types = named.filter((n) => !n.isTypeOnly() && this._isType(target, n.getName()));
    if (types.length === 0) {
      return [];
    }
    const isWhole =
      types.length === named.length &&
      (!Node.isImportDeclaration(decl) ||
        (decl.getDefaultImport() === undefined && decl.getNamespaceImport() === undefined));
    if (isWrite) {
      if (isWhole) {
        decl.setIsTypeOnly(true);
      } else {
        types.forEach((n) => n.setIsTypeOnly(true));
      }
    }
    const what = Node.isImportDeclaration(decl) ? 'import' : 'export';
    return types.map((n) => `${n.getName()}, only a type, with ${what} type`);
  }

  /** Whether every declaration `target` exports as `name` is an interface or a type alias. */
  private _isType(target: SourceFile, name: string): boolean {
    let found: Node[] | undefined;
    try {
      found = target.getExportedDeclarations().get(name);
    } catch {
      // A file the compiler cannot bind is left as it is.
      return false;
    }
    return (
      found !== undefined &&
      found.length > 0 &&
      found.every((d) => Node.isInterfaceDeclaration(d) || Node.isTypeAliasDeclaration(d))
    );
  }
}

/** The relative imports of a converted file as Node.js runs ES modules. */
export const relativeImports: RelativeImports = new RelativeImportsImpl();
