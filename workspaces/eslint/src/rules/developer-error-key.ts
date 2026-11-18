import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { sourceNames } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { coreCalls } from '../core-calls.ts';
import { stringNodes } from '../string-nodes.ts';

/**
 * `leyyo/developer-error-key` (`err.2.2`, `err.2.4`): the key of a `DeveloperError` (its first
 * argument, or `$code` of `DeveloperError.from(e, message, { $code })`) is a plain string literal
 * of dotted kebab-case segments, the package first (`leyyo.core.dto.no-type`). A key that differs
 * only in case is fixed; one whose words have to be split (`leyyo.core.NoType`) gets a suggestion,
 * since callers may compare the key. A template literal without expressions is fixed to quotes.
 */
export const developerErrorKey: Rule.RuleModule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    hasSuggestions: true,
    docs: {
      description: 'Write the key of a DeveloperError as a dotted kebab-case string literal',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      notLiteral:
        'the key of a DeveloperError is a plain string literal, never a variable or a template literal',
      invalid:
        "the key '{{key}}' of a DeveloperError is not dotted kebab-case starting with the package (leyyo.core.dto.no-type)",
      rename: "Rename it '{{key}}'",
    },
  },
  create(context) {
    const check = (key: TSESTree.Node | undefined): void => {
      if (key === undefined || key.type === AST_NODE_TYPES.SpreadElement) {
        return;
      }
      // `isX ? 'a.b' : 'a.c'`: each branch is a literal of its own.
      if (key.type === AST_NODE_TYPES.ConditionalExpression) {
        check(key.consequent);
        check(key.alternate);
        return;
      }
      if (!stringNodes.isString(key) || key.type === AST_NODE_TYPES.TemplateLiteral) {
        const value = stringNodes.isString(key) ? stringNodes.valueOf(key) : undefined;
        context.report({
          loc: key.loc,
          messageId: 'notLiteral',
          ...(value !== undefined && sourceNames.isErrorKey(value) && stringNodes.isString(key)
            ? {
                fix: (fixer) =>
                  fixer.replaceTextRange(key.range, `'${value.replaceAll("'", "\\'")}'`),
              }
            : {}),
        });
        return;
      }
      const value = stringNodes.valueOf(key);
      if (sourceNames.isErrorKey(value)) {
        return;
      }
      const { fix, suggestion } = sourceNames.errorKeyFix(value);
      context.report({
        loc: key.loc,
        messageId: 'invalid',
        data: { key: value },
        ...(fix === undefined ? {} : { fix: stringNodes.replace(context, key, fix) }),
        ...(suggestion === undefined
          ? {}
          : {
              suggest: [
                {
                  messageId: 'rename',
                  data: { key: suggestion },
                  fix: stringNodes.replace(context, key, suggestion),
                },
              ],
            }),
      });
    };
    return {
      NewExpression(node) {
        const call = node as unknown as TSESTree.NewExpression;
        if (coreCalls.isCore(context, call.callee, 'DeveloperError')) {
          check(call.arguments[0]);
        }
      },
      CallExpression(node) {
        const call = node as unknown as TSESTree.CallExpression;
        const member = coreCalls.memberOf(call.callee);
        if (
          member?.property !== 'from' ||
          call.callee.type !== AST_NODE_TYPES.MemberExpression ||
          !coreCalls.isCore(context, call.callee.object, 'DeveloperError')
        ) {
          return;
        }
        for (const arg of call.arguments) {
          if (arg.type !== AST_NODE_TYPES.ObjectExpression) {
            continue;
          }
          for (const p of arg.properties) {
            if (
              p.type === AST_NODE_TYPES.Property &&
              !p.computed &&
              ((p.key.type === AST_NODE_TYPES.Identifier && p.key.name === '$code') ||
                (p.key.type === AST_NODE_TYPES.Literal && p.key.value === '$code'))
            ) {
              check(p.value);
            }
          }
        }
      },
    };
  },
};
