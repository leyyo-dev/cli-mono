import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { DEFINER_KINDS, type FileContent } from '@leyyo/cli-manifest/names';
import { classShapes } from './class-shape.ts';

/** What a file holds, with the node of each entry to report on. */
interface FileEntries {
  readonly content: FileContent;
  /** The node of each entry, by its name: the class name or the definer call. */
  readonly nodes: ReadonlyMap<string, TSESTree.Node>;
}

/**
 * Reads what a file holds as the manifest reader does: its classes with their stereotype and its
 * definitions (`defineLiteral(...)`, `const IsEven = defineValidator(...)`, ...) at the top level.
 */
export interface FileEntriesReader {
  /** The entries of the file of `context`; `relative` is its path below the package. */
  of(context: Rule.RuleContext, relative: string): FileEntries;
}

interface Entry {
  readonly kind: string;
  readonly name: string;
}

class FileEntriesReaderImpl implements FileEntriesReader {
  of(context: Rule.RuleContext, relative: string): FileEntries {
    const program = context.sourceCode.ast as unknown as TSESTree.Program;
    const classes: Entry[] = [];
    const definitions: Entry[] = [];
    const nodes = new Map<string, TSESTree.Node>();
    let count = 0;
    for (const statement of program.body) {
      const declaration =
        statement.type === AST_NODE_TYPES.ExportNamedDeclaration ||
        statement.type === AST_NODE_TYPES.ExportDefaultDeclaration
          ? statement.declaration
          : statement;
      if (declaration === null) {
        continue;
      }
      if (declaration.type === AST_NODE_TYPES.ClassDeclaration) {
        count++;
        const shape = classShapes.of(context, declaration);
        if (shape?.stereotype !== undefined) {
          classes.push({ kind: shape.stereotype, name: shape.name });
          nodes.set(shape.name, declaration.id ?? declaration);
        }
      } else if (declaration.type === AST_NODE_TYPES.VariableDeclaration) {
        for (const d of declaration.declarations) {
          if (d.init?.type === AST_NODE_TYPES.CallExpression) {
            const name = d.id.type === AST_NODE_TYPES.Identifier ? d.id.name : undefined;
            this._definition(context, d.init, name, definitions, nodes);
          }
        }
      } else if (
        declaration.type === AST_NODE_TYPES.ExpressionStatement &&
        declaration.expression.type === AST_NODE_TYPES.CallExpression
      ) {
        this._definition(context, declaration.expression, undefined, definitions, nodes);
      }
    }
    return {
      content: { file: relative, classes: count, entries: [...classes, ...definitions] },
      nodes,
    };
  }

  /** Adds the entry a definer call makes, as `readManifest` reads it. */
  private _definition(
    context: Rule.RuleContext,
    call: TSESTree.CallExpression,
    name: string | undefined,
    entries: Entry[],
    nodes: Map<string, TSESTree.Node>,
  ): void {
    const callee = this._textOf(context, call.callee);
    // `builtin('fqn', () => registry.define(...))` defines once per process: read the inner call.
    if (callee === 'builtin') {
      const create = call.arguments[1];
      if (
        create?.type === AST_NODE_TYPES.ArrowFunctionExpression &&
        create.body.type === AST_NODE_TYPES.CallExpression
      ) {
        this._definition(context, create.body, name, entries, nodes);
      }
      return;
    }
    const definer = /^\w+\.alias$/.test(callee)
      ? { kind: 'decorator', isNamed: true }
      : DEFINER_KINDS[callee];
    if (definer === undefined || (definer.isNamed && name === undefined)) {
      return;
    }
    const entryName = name ?? this._textOf(context, call.arguments[0] ?? call);
    entries.push({ kind: definer.kind, name: entryName });
    nodes.set(entryName, call);
  }

  private _textOf(context: Rule.RuleContext, node: TSESTree.Node): string {
    return context.sourceCode.text.slice(node.range[0], node.range[1]);
  }
}

/** Reads what a file holds as the manifest reader does. */
export const fileEntries: FileEntriesReader = new FileEntriesReaderImpl();
