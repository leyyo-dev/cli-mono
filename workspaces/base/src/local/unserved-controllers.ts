import fs from 'node:fs';
import path from 'node:path';
import { ts } from 'ts-morph';

/** A controller that nothing the application loads imports. */
interface UnservedController {
  /** The file of the class and its line, relative to the package: `src/orders.controller.ts:8`. */
  readonly file: string;
  /** The class: `OrderController`. */
  readonly name: string;
  readonly message: string;
}

/**
 * The `@Controller` classes of an application that its entry never loads, read statically for
 * `leyyo doctor` (cli-709). A controller is mounted once its file is loaded: `src/main.ts` imports
 * it, directly or through other files (a barrel, a lazy `import('./x.ts')` of a unit too). One
 * written by hand or moved, which nothing imports, is served nowhere while the checks pass.
 */
export interface UnservedControllers {
  /**
   * The controllers of `sources` (absolute `.ts` files of `src`) that `entry` does not reach over
   * runtime imports; `dir` is the package, which the files of the answer are relative to. Nothing
   * without the entry among the sources.
   */
  find(dir: string, sources: readonly string[], entry: string): UnservedController[];
}

/** A `@Controller` class of a file. */
interface ControllerClass {
  readonly name: string;
  readonly line: number;
}

/** What one file holds for the check: the files it loads and its controllers. */
interface ParsedFile {
  readonly imports: readonly string[];
  readonly controllers: readonly ControllerClass[];
}

class UnservedControllersImpl implements UnservedControllers {
  find(dir: string, sources: readonly string[], entry: string): UnservedController[] {
    const known = new Set(sources.map((f) => path.resolve(f)));
    const start = path.resolve(entry);
    if (!known.has(start)) {
      return [];
    }
    const files = new Map<string, ParsedFile>();
    for (const file of known) {
      files.set(file, this._parse(file, known));
    }
    const loaded = new Set([start]);
    const queue = [start];
    // The queue grows while it is walked; the array iterator reads the new items too.
    for (const current of queue) {
      for (const next of files.get(current)?.imports ?? []) {
        if (!loaded.has(next)) {
          loaded.add(next);
          queue.push(next);
        }
      }
    }
    const main = path.relative(dir, start);
    const found: UnservedController[] = [];
    for (const [file, parsed] of files) {
      if (loaded.has(file)) {
        continue;
      }
      const relative = path.relative(dir, file);
      for (const controller of parsed.controllers) {
        found.push({
          file: `${relative}:${String(controller.line)}`,
          name: controller.name,
          message: `${controller.name} is a @Controller, but nothing ${main} loads imports ${relative}: its routes are served nowhere. Import it where the application starts (import './${path.relative(path.dirname(start), file)}'; in ${main}), or delete the file.`,
        });
      }
    }
    return found;
  }

  /** The files of the package a file loads at run time, and its `@Controller` classes. */
  private _parse(file: string, known: ReadonlySet<string>): ParsedFile {
    const text = fs.readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const imports: string[] = [];
    const add = (specifier: string): void => {
      const target = this._resolve(file, specifier, known);
      if (target !== undefined) {
        imports.push(target);
      }
    };
    const decoratorNames = new Set<string>();
    const controllers: ControllerClass[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = node.importClause;
        if (clause?.phaseModifier !== ts.SyntaxKind.TypeKeyword && this._isRuntime(clause)) {
          add(node.moduleSpecifier.text);
          this._namesOf(clause, 'Controller').forEach((n) => decoratorNames.add(n));
        }
      } else if (
        ts.isExportDeclaration(node) &&
        !node.isTypeOnly &&
        node.moduleSpecifier !== undefined &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        add(node.moduleSpecifier.text);
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] !== undefined &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        // A lazy import (a unit's entry) loads the file too, later.
        add(node.arguments[0].text);
      } else if (ts.isClassDeclaration(node) && node.name !== undefined) {
        const isController = (ts.getDecorators(node) ?? []).some((d) => {
          const called = ts.isCallExpression(d.expression) ? d.expression.expression : d.expression;
          return ts.isIdentifier(called) && decoratorNames.has(called.text);
        });
        if (isController) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          controllers.push({ name: node.name.text, line: line + 1 });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return { imports, controllers };
  }

  /** Whether an import loads its module at run time: a bare import or a binding that is no type. */
  private _isRuntime(clause: ts.ImportClause | undefined): boolean {
    if (clause === undefined || clause.name !== undefined) {
      return true;
    }
    const bindings = clause.namedBindings;
    if (bindings === undefined || ts.isNamespaceImport(bindings)) {
      return true;
    }
    return bindings.elements.length === 0 || bindings.elements.some((e) => !e.isTypeOnly);
  }

  /** The local names of an imported export (`Controller`, `Controller as Ctl`). */
  private _namesOf(clause: ts.ImportClause | undefined, exported: string): string[] {
    const bindings = clause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) {
      return [];
    }
    return bindings.elements
      .filter((e) => !e.isTypeOnly && (e.propertyName ?? e.name).text === exported)
      .map((e) => e.name.text);
  }

  /** The file of the package a relative specifier names (`./x.ts`, `./x`, `./x/index.ts`). */
  private _resolve(
    file: string,
    specifier: string,
    known: ReadonlySet<string>,
  ): string | undefined {
    if (!specifier.startsWith('.')) {
      return undefined;
    }
    const base = path.resolve(path.dirname(file), specifier);
    const stem = base.replace(/\.(js|mjs|cjs|mts|cts)$/, '');
    return [base, `${stem}.ts`, `${stem}.mts`, path.join(base, 'index.ts')].find((f) =>
      known.has(f),
    );
  }
}

/** The controllers an application never loads; `leyyo doctor` warns about each. */
export const unservedControllers: UnservedControllers = new UnservedControllersImpl();
