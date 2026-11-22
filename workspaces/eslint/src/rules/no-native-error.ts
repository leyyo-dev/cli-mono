import type { Rule } from 'eslint';
import { RULES_URL } from '../constants.ts';

/** The built-in error classes of JavaScript. */
const NATIVE_ERROR =
  '/^(Error|TypeError|RangeError|SyntaxError|ReferenceError|EvalError|URIError|AggregateError)$/';
/** A value that is no error: a literal, a template, an object or an array. */
const PLAIN_VALUE = ':matches(Literal, TemplateLiteral, ObjectExpression, ArrayExpression)';

/**
 * `leyyo/no-native-error` (`err.1`): errors are told apart by their class, so the code creates and
 * throws the error classes of `@leyyo/core` (`DeveloperError`, `BaseError` and its subclasses):
 * never `new Error(...)` or another built-in error class, never a class extending one, never a
 * plain value thrown or rejected. With `allowCreate` (tests, which stand in for third-party code)
 * creating a native error is allowed; the rest is not.
 */
export const noNativeError: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Create, extend, throw and reject the error classes of @leyyo/core only',
      url: RULES_URL,
    },
    schema: [
      {
        type: 'object',
        properties: { allowCreate: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    messages: {
      create: 'Never create native errors; use DeveloperError or an error class of @leyyo/core.',
      extend: 'Extend BaseError or an HTTP error class of @leyyo/core, never a native error.',
      throwPlain: 'Throw an error of @leyyo/core, never a plain value.',
      rejectPlain: 'Reject with an error of @leyyo/core, never a plain value.',
    },
  },
  create(context) {
    const options = (context.options[0] ?? {}) as { readonly allowCreate?: boolean };
    const report =
      (messageId: string) =>
      (node: Rule.Node): void => {
        context.report({ node, messageId });
      };
    return {
      ...(options.allowCreate === true
        ? {}
        : {
            [`:matches(NewExpression, CallExpression)[callee.name=${NATIVE_ERROR}]`]:
              report('create'),
          }),
      [`:matches(ClassDeclaration, ClassExpression)[superClass.name=${NATIVE_ERROR}]`]:
        report('extend'),
      [`ThrowStatement > ${PLAIN_VALUE}`]: report('throwPlain'),
      [`CallExpression[callee.object.name='Promise'][callee.property.name='reject'] > ${PLAIN_VALUE}`]:
        report('rejectPlain'),
    };
  },
};
