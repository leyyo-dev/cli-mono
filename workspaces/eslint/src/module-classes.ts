import path from 'node:path';
import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { classShapes } from './class-shape.ts';
import { packageSources } from './package-sources.ts';
import { stringNodes } from './string-nodes.ts';

/** A class and the file it stands in. */
export interface ModuleClass {
  readonly node: TSESTree.ClassDeclaration;
  readonly program: TSESTree.Program;
  /** The file, absolute. */
  readonly file: string;
}

/** A place a name is read in: a program and its file. */
interface Module {
  readonly program: TSESTree.Program;
  readonly file: string;
}

/** What a parser of ESLint has; the project's own is asked, so other files read as the linted one. */
interface FileParser {
  parseForESLint?(text: string, options: object): { readonly ast: unknown };
}

/** A parsed file, kept while its text stays. */
interface CachedProgram {
  readonly text: string;
  readonly program: TSESTree.Program | undefined;
}

/** The class decorators whose first argument is the FQN of the class. */
const CLASS_NAMERS: ReadonlySet<string> = new Set([
  'Fqn',
  'Config',
  'Settings',
  'Entity',
  'ErrorDef',
]);
/** How many re-exports and base classes are followed. */
const MAX_DEPTH = 8;

/**
 * Finds the classes a file names, from the syntax alone: declared in the file, or in a file of the
 * same package it imports by a relative path. A class of another package is not found.
 */
export interface ModuleClasses {
  /** The linted file as a place names are read in. */
  linted(context: Rule.RuleContext): Module;
  /** The class `name` stands for in `module`; `undefined` when the syntax does not say. */
  find(context: Rule.RuleContext, module: Module, name: string): ModuleClass | undefined;
  /** The FQN a decorator gives the class, with the FQN prefix of its package. */
  fqnOf(cls: ModuleClass, prefix: string): string | undefined;
  /**
   * The FQN an argument says: a string, `FQN.of('Name')`, or `FQN` alone on the class
   * `className`; `undefined` for anything else.
   */
  fqnIn(node: TSESTree.Node | undefined, prefix: string, className?: string): string | undefined;
}

class ModuleClassesImpl implements ModuleClasses {
  private readonly _programs = new Map<string, CachedProgram>();

  linted(context: Rule.RuleContext): Module {
    return {
      program: context.sourceCode.ast as unknown as TSESTree.Program,
      file: path.resolve(context.filename),
    };
  }

  find(context: Rule.RuleContext, module: Module, name: string): ModuleClass | undefined {
    return this._find(context, module, name, 0);
  }

  fqnOf(cls: ModuleClass, prefix: string): string | undefined {
    for (const decorator of cls.node.decorators) {
      const call = decorator.expression;
      if (
        call.type === AST_NODE_TYPES.CallExpression &&
        CLASS_NAMERS.has(classShapes.nameIn(cls.program, decorator)?.name ?? '')
      ) {
        const fqn = this.fqnIn(call.arguments[0], prefix, cls.node.id?.name);
        if (fqn !== undefined) {
          return fqn;
        }
      }
    }
    return undefined;
  }

  fqnIn(node: TSESTree.Node | undefined, prefix: string, className?: string): string | undefined {
    if (stringNodes.isString(node)) {
      return stringNodes.valueOf(node);
    }
    if (node?.type === AST_NODE_TYPES.Identifier && node.name === 'FQN') {
      return className === undefined ? undefined : `${prefix}.${className}`;
    }
    if (
      node?.type === AST_NODE_TYPES.CallExpression &&
      node.callee.type === AST_NODE_TYPES.MemberExpression &&
      node.callee.object.type === AST_NODE_TYPES.Identifier &&
      node.callee.object.name === 'FQN' &&
      node.callee.property.type === AST_NODE_TYPES.Identifier &&
      node.callee.property.name === 'of'
    ) {
      const [name] = node.arguments;
      return stringNodes.isString(name) ? `${prefix}.${stringNodes.valueOf(name)}` : undefined;
    }
    return undefined;
  }

  private _find(
    context: Rule.RuleContext,
    module: Module,
    name: string,
    depth: number,
  ): ModuleClass | undefined {
    if (depth > MAX_DEPTH) {
      return undefined;
    }
    for (const statement of module.program.body) {
      const declaration =
        statement.type === AST_NODE_TYPES.ExportNamedDeclaration
          ? statement.declaration
          : statement;
      if (declaration?.type === AST_NODE_TYPES.ClassDeclaration && declaration.id?.name === name) {
        return { ...module, node: declaration };
      }
      // `import { Extra } from './extra.ts'`, `export { Extra } from './extra.ts'`.
      const source =
        statement.type === AST_NODE_TYPES.ImportDeclaration ||
        statement.type === AST_NODE_TYPES.ExportNamedDeclaration
          ? statement.source?.value
          : undefined;
      if (source?.startsWith('.') !== true) {
        continue;
      }
      const real = this._realName(statement, name);
      const next = real === undefined ? undefined : this._read(context, module.file, source);
      if (real !== undefined && next !== undefined) {
        return this._find(context, next, real, depth + 1);
      }
    }
    return undefined;
  }

  /** The name `name` has in the module an import or a re-export takes it from. */
  private _realName(statement: TSESTree.ProgramStatement, name: string): string | undefined {
    const textOf = (node: TSESTree.Identifier | TSESTree.StringLiteral): string =>
      node.type === AST_NODE_TYPES.Identifier ? node.name : node.value;
    if (statement.type === AST_NODE_TYPES.ImportDeclaration) {
      const found = statement.specifiers.find((s) => s.local.name === name);
      return found?.type === AST_NODE_TYPES.ImportSpecifier ? textOf(found.imported) : undefined;
    }
    if (statement.type === AST_NODE_TYPES.ExportNamedDeclaration) {
      const found = statement.specifiers.find((s) => textOf(s.exported) === name);
      return found === undefined ? undefined : textOf(found.local);
    }
    return undefined;
  }

  /** The module a relative specifier of `from` names, parsed; `undefined` when it cannot be read. */
  private _read(context: Rule.RuleContext, from: string, specifier: string): Module | undefined {
    const named = path.resolve(path.dirname(from), specifier);
    const places = [
      named.replace(/\.([cm]?)js$/, '.$1ts'),
      `${named}.ts`,
      path.join(named, 'index.ts'),
    ];
    for (const file of places) {
      const text = /\.[cm]?ts$/.test(file) ? packageSources.textOf(file) : undefined;
      if (text !== undefined) {
        const program = this._parse(context, file, text);
        return program === undefined ? undefined : { program, file };
      }
    }
    return undefined;
  }

  private _parse(
    context: Rule.RuleContext,
    file: string,
    text: string,
  ): TSESTree.Program | undefined {
    const cached = this._programs.get(file);
    if (cached?.text === text) {
      return cached.program;
    }
    let program: TSESTree.Program | undefined;
    try {
      const parser = context.languageOptions.parser as FileParser | undefined;
      program = parser?.parseForESLint?.(text, {
        filePath: file,
        ecmaVersion: 'latest',
        sourceType: 'module',
        range: true,
        loc: true,
      }).ast as TSESTree.Program | undefined;
    } catch {
      // A file with a syntax error says nothing; its own lint run reports the error.
    }
    this._programs.set(file, { text, program });
    return program;
  }
}

/** Finds the classes a file names, from the syntax alone. */
export const moduleClasses: ModuleClasses = new ModuleClassesImpl();
