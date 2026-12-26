import type ts from 'typescript';
import { fqnSites } from './fqn-sites.ts';
import { sourcePackages } from './source-packages.ts';
import type { TypeScript } from './types.ts';

/** A name in a type expression or an FQN string: `velo.shop.Extra` of `'velo.shop.Extra[]'`. */
const NAME = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g;

/** A class that an FQN names, and the place of its name. */
interface FqnClass {
  readonly fqn: string;
  readonly declaration: ts.ClassDeclaration;
  /** The file and the position of the class name, where the language service is asked. */
  readonly fileName: string;
  readonly position: number;
}

/** A place that names an FQN in a string. */
export interface FqnUse {
  readonly fileName: string;
  readonly textSpan: ts.TextSpan;
}

/**
 * The references of a class named by its FQN in strings (nvl-1039): `@Field('velo.shop.Extra[]')`,
 * `@Input('velo.shop.Extra')`, `FQN.of('Extra')`. TypeScript sees a string there, so "find all
 * references" of the class misses them, and "go to definition" from the string finds nothing.
 */
export interface FqnReferences {
  /**
   * The class at `position`: its name, a reference to it, or a full FQN inside a string that the
   * class has (`@Fqn`, `@Entity`, `@Config`, ... of the project's sources); `undefined` elsewhere.
   */
  classAt(
    ts: TypeScript,
    program: ts.Program,
    fileName: string,
    position: number,
  ): FqnClass | undefined;
  /**
   * Whether `position` is inside a string of `fileName`: there the class is found by its FQN, not
   * by the language service.
   */
  isInString(ts: TypeScript, program: ts.Program, fileName: string, position: number): boolean;
  /** The strings of the project's sources that name `fqn`, as a whole name. */
  usesOf(ts: TypeScript, program: ts.Program, fqn: string): FqnUse[];
}

class FqnReferencesImpl implements FqnReferences {
  classAt(
    ts: TypeScript,
    program: ts.Program,
    fileName: string,
    position: number,
  ): FqnClass | undefined {
    const sourceFile = program.getSourceFile(fileName);
    const node = sourceFile === undefined ? undefined : this._nodeAt(ts, sourceFile, position);
    if (sourceFile === undefined || node === undefined) {
      return undefined;
    }
    if (ts.isStringLiteralLike(node)) {
      const offset = position - node.getStart(sourceFile) - 1;
      const name = [...node.text.matchAll(NAME)].find(
        (m) => m.index <= offset && offset <= m.index + m[0].length,
      )?.[0];
      return name === undefined ? undefined : this._classOfFqn(ts, program, name);
    }
    if (!ts.isIdentifier(node)) {
      return undefined;
    }
    const checker = program.getTypeChecker();
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
      symbol = checker.getAliasedSymbol(symbol);
    }
    const declaration = symbol?.declarations?.find((d) => ts.isClassDeclaration(d));
    return declaration === undefined || !ts.isClassDeclaration(declaration)
      ? undefined
      : this._fqnClassOf(ts, program, declaration);
  }

  isInString(ts: TypeScript, program: ts.Program, fileName: string, position: number): boolean {
    const sourceFile = program.getSourceFile(fileName);
    const node = sourceFile === undefined ? undefined : this._nodeAt(ts, sourceFile, position);
    return node !== undefined && ts.isStringLiteralLike(node);
  }

  usesOf(ts: TypeScript, program: ts.Program, fqn: string): FqnUse[] {
    const uses: FqnUse[] = [];
    for (const file of this._sources(program)) {
      if (!file.text.includes(fqn.slice(fqn.lastIndexOf('.') + 1))) {
        continue;
      }
      const prefix = sourcePackages.of(file.fileName, program)?.fqnPrefix;
      // `FQN.of('Extra')`: the name alone, the prefix from the namespace of the package.
      const ofSites = new Set<ts.Node>();
      for (const site of fqnSites.of(ts, file, prefix)) {
        if (site.form === 'of' && site.fqn === fqn) {
          ofSites.add(site.node);
          uses.push({
            fileName: file.fileName,
            textSpan: { start: site.node.getStart(file) + 1, length: site.text?.length ?? 0 },
          });
        }
      }
      const visit = (node: ts.Node): void => {
        if (ts.isStringLiteralLike(node) && !ofSites.has(node)) {
          for (const match of node.text.matchAll(NAME)) {
            if (match[0] === fqn) {
              uses.push({
                fileName: file.fileName,
                textSpan: { start: node.getStart(file) + 1 + match.index, length: fqn.length },
              });
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    return uses;
  }

  /** The class of the project's sources that has `fqn`. */
  private _classOfFqn(ts: TypeScript, program: ts.Program, fqn: string): FqnClass | undefined {
    for (const file of this._sources(program)) {
      const prefix = sourcePackages.of(file.fileName, program)?.fqnPrefix;
      for (const site of fqnSites.of(ts, file, prefix)) {
        const declaration = this._classAround(ts, site.definer);
        if (site.fqn === fqn && site.owner?.isClass === true && declaration !== undefined) {
          return this._located(fqn, declaration);
        }
      }
    }
    return undefined;
  }

  /** The FQN a class declaration is given by a decorator of its own. */
  private _fqnClassOf(
    ts: TypeScript,
    program: ts.Program,
    declaration: ts.ClassDeclaration,
  ): FqnClass | undefined {
    const file = declaration.getSourceFile();
    if (file.isDeclarationFile) {
      return undefined;
    }
    const prefix = sourcePackages.of(file.fileName, program)?.fqnPrefix;
    const site = fqnSites
      .of(ts, file, prefix)
      .find(
        (s) =>
          s.owner?.isClass === true &&
          s.fqn !== undefined &&
          this._classAround(ts, s.definer) === declaration,
      );
    return site?.fqn === undefined ? undefined : this._located(site.fqn, declaration);
  }

  private _located(fqn: string, declaration: ts.ClassDeclaration): FqnClass {
    const file = declaration.getSourceFile();
    const at = declaration.name ?? declaration;
    return { fqn, declaration, fileName: file.fileName, position: at.getStart(file) };
  }

  /** The class whose decorator `node` is, or is inside. */
  private _classAround(ts: TypeScript, node: ts.Node | undefined): ts.ClassDeclaration | undefined {
    let at = node;
    while (at !== undefined && !ts.isClassDeclaration(at) && !ts.isSourceFile(at)) {
      at = at.parent;
    }
    return at !== undefined && ts.isClassDeclaration(at) ? at : undefined;
  }

  /** The source files of the program, outside `node_modules` and without declaration files. */
  private _sources(program: ts.Program): ts.SourceFile[] {
    return program
      .getSourceFiles()
      .filter((f) => !f.isDeclarationFile && !f.fileName.includes('/node_modules/'));
  }

  /** The innermost node at `position`. */
  private _nodeAt(
    ts: TypeScript,
    sourceFile: ts.SourceFile,
    position: number,
  ): ts.Node | undefined {
    let found: ts.Node | undefined;
    const visit = (node: ts.Node): void => {
      if (node.getStart(sourceFile) <= position && position < node.end) {
        found = node;
        ts.forEachChild(node, visit);
      }
    };
    ts.forEachChild(sourceFile, visit);
    return found;
  }
}

/** The references of classes named by their FQN in strings. */
export const fqnReferences: FqnReferences = new FqnReferencesImpl();
