import type { Rule } from 'eslint';
import { RULES_URL } from '../constants.ts';

/** The modules of `node:assert`. */
const ASSERT_MODULES = new Set(['assert', 'assert/strict', 'node:assert', 'node:assert/strict']);

/**
 * `leyyo/no-node-assert`: `node:assert` throws native errors (`AssertionError`), so only tests
 * import it; the recommended config turns the rule off for them.
 */
export const noNodeAssert: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Import node:assert in tests only', url: RULES_URL },
    schema: [],
    messages: { assert: 'node:assert throws native errors; only tests use it.' },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (typeof node.source.value === 'string' && ASSERT_MODULES.has(node.source.value)) {
          context.report({ node, messageId: 'assert' });
        }
      },
    };
  },
};
