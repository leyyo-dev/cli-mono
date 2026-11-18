import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { classShapes } from './class-shape.ts';

/** The package the error and warning classes of the key rules come from. */
const CORE = '@leyyo/core';

/**
 * Tells whether a name in a file is the one of `@leyyo/core`: imported from it, from a file of the
 * project (a re-export) or not imported (core itself). A name imported from another package is not.
 */
export interface CoreCalls {
  /** Whether `node` (an identifier) names `name` of `@leyyo/core`. */
  isCore(context: Rule.RuleContext, node: TSESTree.Node, name: string): boolean;
  /** The `object.property` of a member callee (`developerWarnings.warn`), if it is one. */
  memberOf(node: TSESTree.Node): { readonly object: string; readonly property: string } | undefined;
}

class CoreCallsImpl implements CoreCalls {
  isCore(context: Rule.RuleContext, node: TSESTree.Node, name: string): boolean {
    if (node.type !== AST_NODE_TYPES.Identifier) {
      return false;
    }
    const found = classShapes.nameOf(context, node);
    return (
      found?.name === name &&
      (found.from === undefined || found.from.startsWith('.') || found.from.startsWith(CORE))
    );
  }

  memberOf(
    node: TSESTree.Node,
  ): { readonly object: string; readonly property: string } | undefined {
    if (
      node.type === AST_NODE_TYPES.MemberExpression &&
      node.object.type === AST_NODE_TYPES.Identifier &&
      node.property.type === AST_NODE_TYPES.Identifier &&
      !node.computed
    ) {
      return { object: node.object.name, property: node.property.name };
    }
    return undefined;
  }
}

/** Tells whether a name in a file is the one of `@leyyo/core`. */
export const coreCalls: CoreCalls = new CoreCallsImpl();
