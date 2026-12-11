import fs from 'node:fs';
import path from 'node:path';
import { ts } from 'ts-morph';

/** An `@Inject(X)` that an import cycle may run before `X` exists. */
interface InjectCycle {
  /** The file of the `@Inject` and its line, relative to the package: `src/orders.service.ts:12`. */
  readonly file: string;
  /** The class it names: `PaymentsService`. */
  readonly target: string;
  /** The files of the cycle, relative to the package, from the file of the `@Inject` back to it. */
  readonly cycle: readonly string[];
  readonly message: string;
}

/**
 * The `@Inject(X)` decorators of a package that an import cycle can break, read statically for
 * `leyyo doctor` (common-1715). A decorator's argument is read while its file loads; when the
 * module `X` comes from imports that file back (directly or through others, a barrel too), Node
 * stops the import with its own `ReferenceError` ("Cannot access 'X' before initialization") in
 * whichever file of the cycle loads second, before `@leyyo/core` can name it. The fix is
 * `@Inject(lazyRef(() => X))` on both sides; `import type` and `lazyRef` are no edges.
 */
export interface InjectCycles {
  /**
   * The eager `@Inject` of `sources` (absolute `.ts` files of `src`) inside an import cycle;
   * `dir` is the package, which the files of the answer are relative to.
   */
  find(dir: string, sources: readonly string[]): InjectCycle[];
}

/** An `@Inject(X)` of a file: the class and the module it is imported from. */
interface InjectUse {
  readonly target: string;
  readonly from: string;
  readonly line: number;
}

/** What one file holds for the check: its runtime imports and its eager `@Inject` uses. */
interface ParsedFile {
  readonly imports: readonly string[];
  readonly uses: readonly InjectUse[];
}

class InjectCyclesImpl implements InjectCycles {
  find(dir: string, sources: readonly string[]): InjectCycle[] {
    const known = new Set(sources.map((f) => path.resolve(f)));
    const files = new Map<string, ParsedFile>();
    for (const file of known) {
      files.set(file, this._parse(file, known));
    }
    const found: InjectCycle[] = [];
    for (const [file, parsed] of files) {
      for (const use of parsed.uses) {
        const back = this._path(use.from, file, files);
        if (back === undefined) {
          continue;
        }
        const cycle = [file, ...back].map((f) => path.relative(dir, f));
        found.push({
          file: `${path.relative(dir, file)}:${String(use.line)}`,
          target: use.target,
          cycle,
          message: `@Inject(${use.target}) is read while ${cycle[0] ?? ''} loads, and the module of ${use.target} imports it back (${cycle.join(' -> ')}); the file that loads second stops with "ReferenceError: Cannot access '${use.target}' before initialization". Write @Inject(lazyRef(() => ${use.target})) here and on the other side of the cycle.`,
        });
      }
    }
    return found;
  }

  /** The files from `start` to `goal` over runtime imports, both included; none when unreachable. */
  private _path(
    start: string,
    goal: string,
    files: ReadonlyMap<string, ParsedFile>,
  ): string[] | undefined {
    const previous = new Map<string, string | undefined>([[start, undefined]]);
    const queue = [start];
    // The queue grows while it is walked; the array iterator reads the new items too.
    for (const current of queue) {
      if (current === goal) {
        const route: string[] = [];
        for (let at: string | undefined = current; at !== undefined; at = previous.get(at)) {
          route.unshift(at);
        }
        return route;
      }
      for (const next of files.get(current)?.imports ?? []) {
        if (!previous.has(next)) {
          previous.set(next, current);
          queue.push(next);
        }
      }
    }
    return undefined;
  }

  /** The runtime imports (files of the package) and the eager `@Inject` uses of a file. */
  private _parse(file: string, known: ReadonlySet<string>): ParsedFile {
    const text = fs.readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const imports: string[] = [];
    /** Imported names of the file by their local name: the module they come from. */
    const origins = new Map<string, string>();
    const injectNames = new Set<string>();
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const specifier = statement.moduleSpecifier.text;
        const clause = statement.importClause;
        if (specifier === '@leyyo/core') {
          this._namesOf(clause, 'Inject').forEach((n) => injectNames.add(n));
        }
        const target = this._resolve(file, specifier, known);
        if (
          target === undefined ||
          clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          !this._isRuntime(clause)
        ) {
          continue;
        }
        imports.push(target);
        for (const name of this._localNames(clause)) {
          origins.set(name, target);
        }
      } else if (
        ts.isExportDeclaration(statement) &&
        !statement.isTypeOnly &&
        statement.moduleSpecifier !== undefined &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        const target = this._resolve(file, statement.moduleSpecifier.text, known);
        if (target !== undefined) {
          imports.push(target);
        }
      }
    }
    const uses: InjectUse[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isDecorator(node) &&
        ts.isCallExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        injectNames.has(node.expression.expression.text)
      ) {
        const [argument] = node.expression.arguments;
        const from =
          argument !== undefined && ts.isIdentifier(argument)
            ? origins.get(argument.text)
            : undefined;
        if (argument !== undefined && ts.isIdentifier(argument) && from !== undefined) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          uses.push({ target: argument.text, from, line: line + 1 });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return { imports, uses };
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
    // `import { type A } from` is erased; `import {} from` still loads the module.
    return bindings.elements.length === 0 || bindings.elements.some((e) => !e.isTypeOnly);
  }

  /** The local names an import binds as values. */
  private _localNames(clause: ts.ImportClause | undefined): string[] {
    const bindings = clause?.namedBindings;
    const named =
      bindings !== undefined && ts.isNamedImports(bindings)
        ? bindings.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text)
        : [];
    return [...(clause?.name === undefined ? [] : [clause.name.text]), ...named];
  }

  /** The local names of an imported export (`Inject`, `Inject as In`). */
  private _namesOf(clause: ts.ImportClause | undefined, exported: string): string[] {
    const bindings = clause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) {
      return [];
    }
    return bindings.elements
      .filter((e) => (e.propertyName ?? e.name).text === exported)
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

/** The import cycles of eager `@Inject` decorators; `leyyo doctor` warns about each. */
export const injectCycles: InjectCycles = new InjectCyclesImpl();
