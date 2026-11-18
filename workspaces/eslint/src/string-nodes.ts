import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';

/** A string literal or a template literal without expressions: a string written as it is. */
export type StringNode = TSESTree.StringLiteral | TSESTree.TemplateLiteral;

/** Reads and rewrites the strings the rules check (keys, topics, FQNs). */
export interface StringNodes {
  /** Whether `node` is a string written as it is: `'a'`, `"a"` or `` `a` ``. */
  isString(node: TSESTree.Node | null | undefined): node is StringNode;
  /** The text of a string node. */
  valueOf(node: StringNode): string;
  /** A fix that writes `value` in place of `node`, with the same quotes. */
  replace(context: Rule.RuleContext, node: StringNode, value: string): Rule.ReportFixer;
}

class StringNodesImpl implements StringNodes {
  isString(node: TSESTree.Node | null | undefined): node is StringNode {
    return (
      (node?.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') ||
      (node?.type === AST_NODE_TYPES.TemplateLiteral && node.expressions.length === 0)
    );
  }

  valueOf(node: StringNode): string {
    return node.type === AST_NODE_TYPES.Literal ? node.value : (node.quasis[0]?.value.cooked ?? '');
  }

  replace(context: Rule.RuleContext, node: StringNode, value: string): Rule.ReportFixer {
    const quote = context.sourceCode.text[node.range[0]] ?? "'";
    const escaped = value.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`);
    return (fixer) => fixer.replaceTextRange(node.range, `${quote}${escaped}${quote}`);
  }
}

/** Reads and rewrites the strings the rules check. */
export const stringNodes: StringNodes = new StringNodesImpl();
