import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { RULES_URL } from '../constants.ts';
import { sourceFiles } from '../source-files.ts';

/** Whether a call is `defineNamespace(...)`, also through a namespace import (`core.defineNamespace`). */
function isDefineNamespace(call: TSESTree.CallExpression): boolean {
  const callee = call.callee;
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return callee.name === 'defineNamespace';
  }
  return (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    callee.property.name === 'defineNamespace'
  );
}

/**
 * `leyyo/one-namespace` (cli-724, the user, 2026-12-04): a workspace has one namespace, defined
 * once, in its `src/namespace.ts`. A `defineNamespace` call in another file of `src`, or a second
 * one in `src/namespace.ts`, is an error: a part of the package is a sub-namespace of the one
 * namespace (`FQN.sub('orders')`), never a namespace of its own. Tests and the `/testing` sources
 * are left out, since their fixtures define namespaces of their own; text that only mentions the
 * call (a template, a doc string) is not a call and is never reported.
 */
export const oneNamespace: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Define the namespace of a workspace once, in src/namespace.ts',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      elsewhere:
        "defineNamespace is called outside src/namespace.ts; a workspace has one namespace: import FQN from './namespace.ts' and use FQN.sub('{{part}}') for a part of it",
      twice:
        "defineNamespace is called again in src/namespace.ts; a workspace has one namespace: export one FQN and use FQN.sub('<part>') for a part of it",
    },
  },
  create(context) {
    const relative = sourceFiles.relativeOf(context.filename);
    if (
      relative === undefined ||
      sourceFiles.isTest(context.filename) ||
      relative.startsWith('src/testing/')
    ) {
      return {};
    }
    const isOwnFile = relative === 'src/namespace.ts';
    const part = relative.split('/').at(-2) ?? 'part';
    let count = 0;
    return {
      CallExpression: (node: unknown) => {
        const call = node as TSESTree.CallExpression;
        if (!isDefineNamespace(call)) {
          return;
        }
        if (!isOwnFile) {
          context.report({
            loc: call.loc,
            messageId: 'elsewhere',
            data: { part: part === 'src' ? 'part' : part },
          });
          return;
        }
        count++;
        if (count > 1) {
          context.report({ loc: call.loc, messageId: 'twice' });
        }
      },
    };
  },
};
