import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { RULES_URL } from '../constants.ts';

/** The class decorators whose first argument names the class: the namespace adds the class name. */
const CLASS_NAMERS: ReadonlySet<string> = new Set([
  'Fqn',
  'ErrorDef',
  'Config',
  'Settings',
  'Entity',
]);

/**
 * `leyyo/fqn-short-form`: `@Fqn(FQN.of('OrderService'))` on the class `OrderService` is written
 * `@Fqn(FQN)`, and so is the first argument of `@ErrorDef`, `@Config`, `@Settings` and `@Entity`; the namespace adds the class name itself (`fqn.of(context.name)` of `@leyyo/core`).
 * `FQN.of(...)` stays for another name than the class's (a renamed class, a sub-namespace). The fix
 * rewrites it.
 */
export const fqnShortForm: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: {
      description: "Write @Fqn(FQN) when the FQN's name is the class name",
      url: RULES_URL,
    },
    schema: [],
    messages: {
      short:
        "FQN.of('{{name}}') of @{{decorator}} on the class {{name}} is FQN; the class name is added",
    },
  },
  create(context) {
    const check = (node: TSESTree.ClassDeclaration | TSESTree.ClassExpression): void => {
      const name = node.id?.name;
      if (name === undefined) {
        return;
      }
      for (const decorator of node.decorators) {
        const call = decorator.expression;
        if (
          call.type !== AST_NODE_TYPES.CallExpression ||
          call.callee.type !== AST_NODE_TYPES.Identifier ||
          !CLASS_NAMERS.has(call.callee.name) ||
          call.arguments.length === 0
        ) {
          continue;
        }
        const [argument] = call.arguments;
        const decoratorName = call.callee.name;
        if (
          argument?.type !== AST_NODE_TYPES.CallExpression ||
          argument.callee.type !== AST_NODE_TYPES.MemberExpression ||
          argument.callee.object.type !== AST_NODE_TYPES.Identifier ||
          argument.callee.property.type !== AST_NODE_TYPES.Identifier ||
          argument.callee.property.name !== 'of' ||
          argument.arguments.length !== 1
        ) {
          continue;
        }
        const [given] = argument.arguments;
        if (given?.type !== AST_NODE_TYPES.Literal || given.value !== name) {
          continue;
        }
        const namespace = argument.callee.object.name;
        context.report({
          loc: argument.loc,
          messageId: 'short',
          data: { name, decorator: decoratorName },
          fix: (fixer) => fixer.replaceTextRange(argument.range, namespace),
        });
      }
    };
    return {
      ClassDeclaration: (node: unknown) => {
        check(node as TSESTree.ClassDeclaration);
      },
      ClassExpression: (node: unknown) => {
        check(node as TSESTree.ClassExpression);
      },
    };
  },
};
