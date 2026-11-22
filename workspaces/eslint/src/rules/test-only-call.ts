import type { Rule } from 'eslint';
import { RULES_URL } from '../constants.ts';

/**
 * `leyyo/test-only-call` (`tst.1.5`): a `$test` method (`$testReset`, ...) is called by tests only.
 * A `$test` method may call others, and a package registers its resets with
 * `testResets.register(...)`; the recommended config turns the rule off for tests.
 */
export const testOnlyCall: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Call $test methods in tests only', url: RULES_URL },
    schema: [],
    messages: { call: 'Only tests call $test methods.' },
  },
  create(context) {
    const selector = [
      'CallExpression[callee.property.name=/^\\$test/]',
      ':not(',
      'MethodDefinition[key.name=/^\\$test/] CallExpression,',
      'Property[key.name=/^\\$test/] CallExpression,',
      "CallExpression[callee.object.name='testResets'][callee.property.name='register'] CallExpression",
      ')',
    ].join('');
    return {
      [selector](node: Rule.Node) {
        context.report({ node, messageId: 'call' });
      },
    };
  },
};
