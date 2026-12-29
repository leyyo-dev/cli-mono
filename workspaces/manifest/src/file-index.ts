import type { KindToNodeMappings, Node, SourceFile, SyntaxKind, ts } from 'ts-morph';
/** What a name of a file is imported as. */
interface FileImport {
  /** Its name in the module it comes from (`Field` of `Field as F`; `default` of a default one). */
  readonly name: string;
  /** The module as written: `@leyyo/core`, `./status.ts`. */
  readonly from: string;
}

/**
 * What a source file holds, walked once for as long as its text stays the same (nvl-1062): the
 * steps of an extraction ask the same of every file, and in the dev loop every save asks it again
 * of the files that did not change.
 */
export interface FileIndex {
  /** The names a file imports, by the name they have in it. */
  imports(file: SourceFile): ReadonlyMap<string, FileImport>;
  /** Every node of `kind` in a file, in its order. */
  nodes<K extends SyntaxKind>(file: SourceFile, kind: K): readonly KindToNodeMappings[K][];
}

/** What is known of one text of a file. */
interface Indexed {
  imports?: ReadonlyMap<string, FileImport>;
  readonly nodes: Map<SyntaxKind, readonly Node[]>;
}

class FileIndexImpl implements FileIndex {
  /** By the syntax tree: a file whose text changes gets a new one. */
  private readonly _files = new WeakMap<ts.SourceFile, Indexed>();

  imports(file: SourceFile): ReadonlyMap<string, FileImport> {
    const indexed = this._of(file);
    if (indexed.imports === undefined) {
      const imports = new Map<string, FileImport>();
      for (const declaration of file.getImportDeclarations()) {
        const from = declaration.getModuleSpecifierValue();
        const byDefault = declaration.getDefaultImport()?.getText();
        if (byDefault !== undefined) {
          imports.set(byDefault, { name: 'default', from });
        }
        for (const named of declaration.getNamedImports()) {
          const name = named.getName();
          imports.set(named.getAliasNode()?.getText() ?? name, { name, from });
        }
      }
      indexed.imports = imports;
    }
    return indexed.imports;
  }

  nodes<K extends SyntaxKind>(file: SourceFile, kind: K): readonly KindToNodeMappings[K][] {
    const { nodes } = this._of(file);
    let found = nodes.get(kind);
    if (found === undefined) {
      found = file.getDescendantsOfKind(kind);
      nodes.set(kind, found);
    }
    return found as readonly KindToNodeMappings[K][];
  }

  private _of(file: SourceFile): Indexed {
    let indexed = this._files.get(file.compilerNode);
    if (indexed === undefined) {
      indexed = { nodes: new Map() };
      this._files.set(file.compilerNode, indexed);
    }
    return indexed;
  }
}

/** What source files hold, walked once. */
export const fileIndex: FileIndex = new FileIndexImpl();
