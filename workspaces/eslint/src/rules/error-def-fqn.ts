import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { RULES_URL } from '../constants.ts';

/**
 * `leyyo/error-def-fqn`: the FQN of an error class comes first, `@ErrorDef(FQN, { message })`, like
 * `@Config(FQN, ...)` and `@Settings(FQN)`; the older `@ErrorDef({ fqn, message })` is rewritten.
 */
export const errorDefFqn: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: {
      description: 'Give @ErrorDef its FQN as the first argument',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      first: 'the FQN of @ErrorDef comes first: @ErrorDef({{fqn}}, { ... })',
    },
  },
  create(context) {
    const source = context.sourceCode;
    return {
      Decorator: (node: unknown) => {
        const call = (node as TSESTree.Decorator).expression;
        if (
          call.type !== AST_NODE_TYPES.CallExpression ||
          call.callee.type !== AST_NODE_TYPES.Identifier ||
          call.callee.name !== 'ErrorDef' ||
          call.arguments.length !== 1
        ) {
          return;
        }
        const [options] = call.arguments;
        if (options?.type !== AST_NODE_TYPES.ObjectExpression) {
          return;
        }
        const fqn = options.properties.find(
          (p): p is TSESTree.Property =>
            p.type === AST_NODE_TYPES.Property &&
            !p.computed &&
            p.key.type === AST_NODE_TYPES.Identifier &&
            p.key.name === 'fqn',
        );
        if (fqn === undefined) {
          return;
        }
        const fqnText = source.getText(fqn.value as never);
        const rest = options.properties.filter((p) => p !== fqn);
        context.report({
          loc: options.loc,
          messageId: 'first',
          data: { fqn: fqnText },
          fix: (fixer) => {
            const others = rest.map((p) => source.getText(p as never)).join(', ');
            const replacement = rest.length === 0 ? fqnText : `${fqnText}, { ${others} }`;
            return fixer.replaceTextRange(options.range, replacement);
          },
        });
      },
    };
  },
};
