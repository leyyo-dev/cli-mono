import { type ClassDeclaration, Node, type SourceFile } from 'ts-morph';

/** A declaration that may carry `export`: a class, an interface, a type, an enum, a variable. */
type Exportable = Node & { hasExportKeyword(): boolean; hasDefaultKeyword(): boolean };

/**
 * Whether a declaration of a file is exported, read from the syntax alone (common-2069).
 * `isExported()` of ts-morph asks the type checker for every declaration without `export`: the
 * first question parses and binds every file the package imports, `node_modules` and the library
 * of TypeScript with it, which was most of the time of a reading.
 */
export interface ExportedNode {
  /**
   * Whether `node`, a declaration at the top of its file, is exported: by its own `export`, by
   * `export { Name }` (also renamed) or by `export default Name` of its file. An export of another
   * file (`export { Name } from './x.ts'`) is not one of this declaration.
   */
  is(node: Exportable): boolean;
  /** Whether a class is the default export of its file. */
  isDefault(cls: ClassDeclaration): boolean;
}

/** The names a file exports apart from the declarations. */
interface NamedExports {
  readonly names: ReadonlySet<string>;
  /** The name exported by default: `export default X`, `export { X as default }`. */
  readonly defaultName: string | undefined;
}

class ExportedNodeImpl implements ExportedNode {
  is(node: Exportable): boolean {
    if (node.hasExportKeyword()) {
      return true;
    }
    const name = this._nameOf(node);
    return name !== undefined && this._exportsOf(node.getSourceFile()).names.has(name);
  }

  isDefault(cls: ClassDeclaration): boolean {
    if (cls.hasDefaultKeyword()) {
      return true;
    }
    const name = this._nameOf(cls);
    return name !== undefined && this._exportsOf(cls.getSourceFile()).defaultName === name;
  }

  /** The name of a declaration at the top of its file; one inside a block is not exported by it. */
  private _nameOf(node: Node): string | undefined {
    const statement = Node.isVariableDeclaration(node) ? node.getVariableStatement() : node;
    if (!Node.isSourceFile(statement?.getParent())) {
      return undefined;
    }
    const named = node as Node & { getName?: () => string | undefined };
    return named.getName?.();
  }

  private _exportsOf(file: SourceFile): NamedExports {
    const names = new Set<string>();
    let defaultName: string | undefined;
    for (const statement of file.getStatements()) {
      if (Node.isExportAssignment(statement)) {
        const expression = statement.getExpression();
        if (Node.isIdentifier(expression)) {
          names.add(expression.getText());
          defaultName = statement.isExportEquals() ? defaultName : expression.getText();
        }
      } else if (Node.isExportDeclaration(statement) && !statement.hasModuleSpecifier()) {
        for (const specifier of statement.getNamedExports()) {
          names.add(specifier.getName());
          if (specifier.getAliasNode()?.getText() === 'default') {
            defaultName = specifier.getName();
          }
        }
      }
    }
    return { names, defaultName };
  }
}

/** Whether declarations are exported, without the type checker. */
export const exportedNode: ExportedNode = new ExportedNodeImpl();
