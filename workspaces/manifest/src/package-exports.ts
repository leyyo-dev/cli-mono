import { type SourceFile, ts } from 'ts-morph';
import type { ManifestExports } from './manifest.ts';
import type { ClassReader } from './package-classes.ts';

/** What a name an importer writes is: erased by the compiler, or code that is loaded. */
type Use = 'type-only' | 'runtime';

/**
 * What each entry point of a package exports, told apart by what importing it costs (cli-792): an
 * interface, a type and the type of a literal are erased (`type-only`), a class, an enum, a
 * function and a constant are code (`runtime`). Read from the syntax alone, like
 * `packageClasses`: a name of another package that is exported on without `type` is left out,
 * never guessed.
 */
export interface PackageExports {
  /** The exports by entry point (`@acme/kit`, `@acme/kit/testing`); one without any is left out. */
  of(reader: ClassReader): Readonly<Record<string, ManifestExports>>;
}

/** The suffix of a class whose interface has the name without it (`SlugToolImpl`, `SlugTool`). */
const PAIR_SUFFIX = 'Impl';

/** A name an import of a file gives: where it comes from, and whether it is a type already. */
interface Imported {
  readonly from: string;
  /** Its name in that module, `*` for the module itself. */
  readonly name: string;
  readonly isTypeOnly: boolean;
}

class PackageExportsImpl implements PackageExports {
  of(reader: ClassReader): Readonly<Record<string, ManifestExports>> {
    const known = new Map<SourceFile, ReadonlyMap<string, Use>>();
    const found: Record<string, ManifestExports> = {};
    for (const { spec, file } of reader.entries()) {
      const uses = this._usesOf(reader, file, known);
      if (uses.size === 0) {
        continue;
      }
      const named = (use: Use): string[] =>
        [...uses]
          .filter(([, u]) => u === use)
          .map(([name]) => name)
          .sort();
      const pairs = named('runtime').flatMap((name) => {
        const pair = name.endsWith(PAIR_SUFFIX) ? name.slice(0, -PAIR_SUFFIX.length) : '';
        return uses.get(pair) === 'type-only' ? [[name, pair] as const] : [];
      });
      found[spec] = {
        typeOnly: named('type-only'),
        runtime: named('runtime'),
        ...(pairs.length === 0 ? {} : { interfaces: Object.fromEntries(pairs) }),
      };
    }
    return found;
  }

  /** What `file` exports, by name, itself or from other files of the package. */
  private _usesOf(
    reader: ClassReader,
    file: SourceFile,
    known: Map<SourceFile, ReadonlyMap<string, Use>>,
  ): ReadonlyMap<string, Use> {
    const before = known.get(file);
    if (before !== undefined) {
      return before;
    }
    const uses = new Map<string, Use>();
    // Set before it is filled: two files that export each other's names end here.
    known.set(file, uses);
    const statements = file.compilerNode.statements;
    this._addOwn(statements, uses);
    const useIn = (from: string, name: string): Use | undefined => {
      const target = reader.moduleOf(file, from);
      return target === undefined ? undefined : this._usesOf(reader, target, known).get(name);
    };
    this._addNamed(statements, uses, useIn);
    // Last: a name the file gives itself wins over `export *`, which never carries `default`.
    for (const statement of statements) {
      if (!ts.isExportDeclaration(statement) || statement.exportClause !== undefined) {
        continue;
      }
      const from = this._moduleOf(statement);
      const target = from === undefined ? undefined : reader.moduleOf(file, from);
      for (const [name, use] of target === undefined ? [] : this._usesOf(reader, target, known)) {
        if (name !== 'default' && !uses.has(name)) {
          uses.set(name, statement.isTypeOnly ? 'type-only' : use);
        }
      }
    }
    return uses;
  }

  /** Adds what the file declares with `export`. */
  private _addOwn(statements: readonly ts.Statement[], uses: Map<string, Use>): void {
    for (const statement of statements) {
      for (const [name, use] of this._namesOf(statement)) {
        const exported = this._exportedName(statement, name);
        // An interface and a constant of one name (`Order`) are one export with code behind it.
        if (exported !== undefined && uses.get(exported) !== 'runtime') {
          uses.set(exported, use);
        }
      }
    }
  }

  /** Adds what the file exports by name: `export { A }`, `export { A } from`, `export default A`. */
  private _addNamed(
    statements: readonly ts.Statement[],
    uses: Map<string, Use>,
    useIn: (from: string, name: string) => Use | undefined,
  ): void {
    const declared = this._declared(statements);
    const imports = this._importsOf(statements);
    const localUse = (name: string): Use | undefined => {
      const imported = imports.get(name);
      if (declared.has(name) || imported === undefined) {
        return declared.get(name);
      }
      if (imported.isTypeOnly) {
        return 'type-only';
      }
      return imported.name === '*' ? 'runtime' : useIn(imported.from, imported.name);
    };
    const set = (name: string, use: Use | undefined): void => {
      if (use !== undefined) {
        uses.set(name, use);
      }
    };
    for (const statement of statements) {
      if (ts.isExportAssignment(statement)) {
        const { expression } = statement;
        set('default', ts.isIdentifier(expression) ? localUse(expression.text) : 'runtime');
      }
      if (!ts.isExportDeclaration(statement) || statement.exportClause === undefined) {
        continue;
      }
      const { exportClause: clause, isTypeOnly } = statement;
      if (ts.isNamespaceExport(clause)) {
        set(clause.name.text, isTypeOnly ? 'type-only' : 'runtime');
        continue;
      }
      const from = this._moduleOf(statement);
      for (const element of clause.elements) {
        const name = (element.propertyName ?? element.name).text;
        const use = from === undefined ? localUse(name) : useIn(from, name);
        set(element.name.text, isTypeOnly || element.isTypeOnly ? 'type-only' : use);
      }
    }
  }

  /** The module an `export ... from` names. */
  private _moduleOf({ moduleSpecifier }: ts.ExportDeclaration): string | undefined {
    return moduleSpecifier !== undefined && ts.isStringLiteral(moduleSpecifier)
      ? moduleSpecifier.text
      : undefined;
  }

  /** The top-level names a file declares, exported or not; code wins over a type of the name. */
  private _declared(statements: readonly ts.Statement[]): ReadonlyMap<string, Use> {
    const found = new Map<string, Use>();
    for (const statement of statements) {
      for (const [name, use] of this._namesOf(statement)) {
        if (found.get(name) !== 'runtime') {
          found.set(name, use);
        }
      }
    }
    return found;
  }

  /** The names one statement declares; a class or a function without one is `default`. */
  private _namesOf(statement: ts.Statement): (readonly [string, Use])[] {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      return [[statement.name.text, 'type-only']];
    }
    if (ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) {
      return [[statement.name?.text ?? 'default', 'runtime']];
    }
    if (ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) {
      return [[statement.name.text, 'runtime']];
    }
    return ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.flatMap((d) => this._boundNames(d.name))
      : [];
  }

  /** The names a variable declares: its own, or those it takes out of an object or a list. */
  private _boundNames(name: ts.BindingName): (readonly [string, Use])[] {
    return ts.isIdentifier(name)
      ? [[name.text, 'runtime']]
      : name.elements.flatMap((e) => (ts.isBindingElement(e) ? this._boundNames(e.name) : []));
  }

  /** What a declaration is exported as: its name, `default`, or nothing. */
  private _exportedName(statement: ts.Statement, name: string): string | undefined {
    const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
    if (!modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      return undefined;
    }
    return modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : name;
  }

  /** What a file imports, by the name it uses. */
  private _importsOf(statements: readonly ts.Statement[]): ReadonlyMap<string, Imported> {
    const found = new Map<string, Imported>();
    for (const statement of statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.importClause === undefined
      ) {
        continue;
      }
      const from = statement.moduleSpecifier.text;
      const { name: byDefault, namedBindings, phaseModifier } = statement.importClause;
      const isTypeOnly = phaseModifier === ts.SyntaxKind.TypeKeyword;
      if (byDefault !== undefined) {
        found.set(byDefault.text, { from, name: 'default', isTypeOnly });
      }
      if (namedBindings !== undefined && ts.isNamespaceImport(namedBindings)) {
        found.set(namedBindings.name.text, { from, name: '*', isTypeOnly });
      } else if (namedBindings !== undefined) {
        for (const element of namedBindings.elements) {
          found.set(element.name.text, {
            from,
            name: (element.propertyName ?? element.name).text,
            isTypeOnly: isTypeOnly || element.isTypeOnly,
          });
        }
      }
    }
    return found;
  }
}

/** What the entry points of a package export, as types and as code. */
export const packageExports: PackageExports = new PackageExportsImpl();
