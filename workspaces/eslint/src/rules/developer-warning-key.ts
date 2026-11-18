import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { sourceNames } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { coreCalls } from '../core-calls.ts';
import { stringNodes } from '../string-nodes.ts';

/**
 * `leyyo/developer-warning-key` (`err.9.2`, `err.9.3`): the key of a developer warning
 * (`developerWarnings.warn(key, ...)`, `new DeveloperWarning(key, ...)`, `@Suppress(key, reason)`)
 * is a plain string literal in dot case, as `DeveloperWarning.isKey` of `@leyyo/core` checks:
 * lowercase words joined by `.`, no `-`, `_` or capital letter (`leyyo.core.settings.unmatched`).
 * `-` written for `.` is fixed; other forms get a suggestion. Core throws on a wrong key when the
 * code runs; the rule says it while typing.
 */
export const developerWarningKey: Rule.RuleModule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    hasSuggestions: true,
    docs: {
      description: 'Write the key of a developer warning as a dot-case string literal',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      notLiteral:
        'the key of a developer warning is a plain string literal, never a variable or a template literal',
      invalid:
        "the key '{{key}}' of a developer warning is not dot case: lowercase words joined by '.' (leyyo.core.settings.unmatched)",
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
        context.report({ loc: key.loc, messageId: 'notLiteral' });
        return;
      }
      const value = stringNodes.valueOf(key);
      if (sourceNames.isWarningKey(value)) {
        return;
      }
      const { fix, suggestion } = sourceNames.warningKeyFix(value);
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
        if (coreCalls.isCore(context, call.callee, 'DeveloperWarning')) {
          check(call.arguments[0]);
        }
      },
      CallExpression(node) {
        const call = node as unknown as TSESTree.CallExpression;
        const member = coreCalls.memberOf(call.callee);
        const isWarn =
          member?.property === 'warn' &&
          call.callee.type === AST_NODE_TYPES.MemberExpression &&
          coreCalls.isCore(context, call.callee.object, 'developerWarnings');
        if (isWarn || coreCalls.isCore(context, call.callee, 'Suppress')) {
          check(call.arguments[0]);
        }
      },
    };
  },
};
