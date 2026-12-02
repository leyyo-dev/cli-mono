import fs from 'node:fs';
import path from 'node:path';
import { ConnectionDirectionItems, type ConnectionDirection } from '@leyyo/core';
import { Node, Project, type ClassDeclaration, type SourceFile } from 'ts-morph';

/** What a class says of its direction: a literal, or a `static direction` that is not one. */
type DirectionFound =
  | { readonly kind: 'literal'; readonly value: ConnectionDirection }
  | {
      readonly kind: 'other';
      /** The class that declares it, as written. */
      readonly owner: string;
      /** Its text (`ConnectionDirection` without a value, `isPush ? 'mixed' : 'outbound'`). */
      readonly text: string;
    };

/** A `static direction` that cannot be read statically, for a warning of `leyyo gen`. */
interface DirectionNote {
  readonly class: string;
  readonly line: number;
  readonly text: string;
}

/**
 * The direction of a driver class (`ConnectionDirection` of `@leyyo/core`), read statically from
 * its `static direction` (broker-308): its own, else the one of the class it extends, in the
 * package or in an installed package (its `src` when it is linked, else the `.js` of its `dist`).
 */
export interface DriverDirection {
  /**
   * A reader of directions for one reading of a package: it keeps the files of the installed
   * packages it read, so a later reading sees their changes.
   */
  reader(): DirectionReader;
  /** The classes of `file` whose own `static direction` is not one of the literals. */
  notes(file: SourceFile): DirectionNote[];
}

/** Reads the directions of the classes of one package (`DriverDirection.reader`). */
export interface DirectionReader {
  /**
   * The direction of `cls` of the package in `dir`; `undefined` when neither it nor a class it
   * extends declares a `static direction`. A `static direction` that is not one of the literals
   * stops the search: `other`, so the class gets none and its own is not guessed from a base.
   */
  of(cls: ClassDeclaration, dir: string): DirectionFound | undefined;
}

/** How many classes up the search goes. */
const MAX_DEPTH = 8;

class DriverDirectionImpl implements DriverDirection {
  reader(): DirectionReader {
    return new DirectionReaderImpl();
  }

  notes(file: SourceFile): DirectionNote[] {
    return file.getClasses().flatMap((c) => {
      const found = ownDirection.of(c);
      const line = c.getStaticProperty('direction')?.getStartLineNumber() ?? 0;
      return found?.kind === 'other' ? [{ class: found.owner, line, text: found.text }] : [];
    });
  }
}

/** The `static direction` a class declares itself. */
class OwnDirection {
  of(cls: ClassDeclaration): DirectionFound | undefined {
    const declaration = cls.getStaticProperty('direction');
    if (declaration === undefined) {
      return undefined;
    }
    const owner = cls.getName() ?? 'class';
    let value = Node.isPropertyDeclaration(declaration) ? declaration.getInitializer() : undefined;
    while (
      value !== undefined &&
      (Node.isAsExpression(value) ||
        Node.isSatisfiesExpression(value) ||
        Node.isParenthesizedExpression(value))
    ) {
      value = value.getExpression();
    }
    const text =
      value !== undefined &&
      (Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value))
        ? value.getLiteralText()
        : undefined;
    if (text !== undefined && (ConnectionDirectionItems as readonly string[]).includes(text)) {
      return { kind: 'literal', value: text as ConnectionDirection };
    }
    return { kind: 'other', owner, text: (value ?? declaration).getText() };
  }
}

const ownDirection = new OwnDirection();

class DirectionReaderImpl implements DirectionReader {
  /** The projects of installed packages, by their real folder: only the files that were needed. */
  private readonly _packages = new Map<string, Project>();

  of(cls: ClassDeclaration, dir: string): DirectionFound | undefined {
    return this._of(cls, dir, 0);
  }

  private _of(cls: ClassDeclaration, dir: string, depth: number): DirectionFound | undefined {
    const own = ownDirection.of(cls);
    if (own !== undefined || depth >= MAX_DEPTH) {
      return own;
    }
    const parent = cls.getExtends()?.getExpression();
    if (parent === undefined || !Node.isIdentifier(parent)) {
      return undefined;
    }
    const file = cls.getSourceFile();
    const imported = this._importOf(file, parent.getText());
    if (imported === undefined || imported.from.startsWith('.')) {
      const name = imported?.name ?? parent.getText();
      const local = file.getClass(name) ?? this._findClass(file.getProject(), name);
      return local === undefined || local === cls ? undefined : this._of(local, dir, depth + 1);
    }
    const other = this._packageDir(dir, imported.from);
    const base = other === undefined ? undefined : this._classIn(other, imported.name);
    return other === undefined || base === undefined ? undefined : this._of(base, other, depth + 1);
  }

  /** The import of `local` in `file`: its exported name and its module. */
  private _importOf(file: SourceFile, local: string): { name: string; from: string } | undefined {
    for (const declaration of file.getImportDeclarations()) {
      for (const named of declaration.getNamedImports()) {
        if ((named.getAliasNode()?.getText() ?? named.getName()) === local) {
          return { name: named.getName(), from: declaration.getModuleSpecifierValue() };
        }
      }
    }
    return undefined;
  }

  private _findClass(project: Project, name: string): ClassDeclaration | undefined {
    for (const file of project.getSourceFiles()) {
      const found = file.getClass(name);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  /** The real folder of the package of `specifier` (`@leyyo/broker/testing`), as Node finds it. */
  private _packageDir(dir: string, specifier: string): string | undefined {
    const parts = specifier.split('/');
    const name = (specifier.startsWith('@') ? parts.slice(0, 2) : parts.slice(0, 1)).join('/');
    for (let at = path.resolve(dir); ; at = path.dirname(at)) {
      const candidate = path.join(at, 'node_modules', name);
      if (fs.existsSync(path.join(candidate, 'package.json'))) {
        return fs.realpathSync(candidate);
      }
      if (path.dirname(at) === at) {
        return undefined;
      }
    }
  }

  /**
   * The class `name` of the installed package in `dir`: in its `src` when it has one (a link of
   * the monorepo), else in the `.js` of its `dist`; only the files that name the class are read.
   */
  private _classIn(dir: string, name: string): ClassDeclaration | undefined {
    let project = this._packages.get(dir);
    if (project === undefined) {
      project = new Project({
        skipAddingFilesFromTsConfig: true,
        skipFileDependencyResolution: true,
        compilerOptions: { allowJs: true },
      });
      this._packages.set(dir, project);
    }
    const found = this._findClass(project, name);
    if (found !== undefined) {
      return found;
    }
    const src = path.join(dir, 'src');
    const isSource = fs.existsSync(src);
    const root = isSource ? src : path.join(dir, 'dist');
    const pattern = `class ${name}`;
    for (const file of this._filesOf(root, isSource ? '.ts' : '.js')) {
      if (
        project.getSourceFile(file) === undefined &&
        fs.readFileSync(file, 'utf8').includes(pattern)
      ) {
        const cls = project.addSourceFileAtPath(file).getClass(name);
        if (cls !== undefined) {
          return cls;
        }
      }
    }
    return undefined;
  }

  /** The files of `root` with `extension`, without tests, declarations and assets. */
  private _filesOf(root: string, extension: string): string[] {
    if (!fs.existsSync(root)) {
      return [];
    }
    return fs
      .readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith(extension))
      .map((f) => path.join(f.parentPath, f.name))
      .filter((f) => {
        const parts = path.relative(root, f).split(path.sep);
        return (
          !f.endsWith('.test.ts') &&
          !f.endsWith('.d.ts') &&
          !parts.includes('assets') &&
          !parts.includes('node_modules')
        );
      })
      .sort();
  }
}

/** Reads the directions of driver classes statically (broker-308). */
export const driverDirection: DriverDirection = new DriverDirectionImpl();
