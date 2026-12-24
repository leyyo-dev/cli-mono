import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { RULES_URL } from '../constants.ts';

/** The decorators that keep a value from others, by the package they come from. */
const PRIVATE_MARKS: Readonly<Record<string, readonly string[]>> = {
  '@leyyo/core': ['Pii', 'Secret'],
  '@leyyo/entity': ['Encrypted'],
};

/**
 * `leyyo/in-event-field`: an `@InEvent` field of `@leyyo/entity` goes to every subscriber of the
 * lifecycle events in clear, so it is never `@Pii`, `@Secret` or `@Encrypted`. The entity layer
 * refuses it at the first use of the repository (`leyyo.entity.in-event-field`), also with a mark
 * this rule cannot see (a decorator of the project that adds `@Pii`); here it is found while
 * writing. No fix: which mark is wrong is the developer's to say.
 */
export const inEventField: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Never put a private value in the lifecycle events', url: RULES_URL },
    schema: [],
    messages: {
      private:
        '{{field}} is {{marks}} and goes in the lifecycle events in clear with @InEvent: remove @InEvent, its name still goes in `fields`',
    },
  },
  create(context) {
    /** The decorator each imported name stands for, by its local name: `leyyo/entity`'s `InEvent`. */
    const marks = new Map<string, string>();
    return {
      ImportDeclaration(node: Rule.Node) {
        const declaration = node as unknown as TSESTree.ImportDeclaration;
        const from = declaration.source.value;
        const names = [
          ...(PRIVATE_MARKS[from] ?? []),
          ...(from === '@leyyo/entity' ? ['InEvent'] : []),
        ];
        for (const specifier of declaration.specifiers) {
          if (
            specifier.type === AST_NODE_TYPES.ImportSpecifier &&
            specifier.imported.type === AST_NODE_TYPES.Identifier &&
            names.includes(specifier.imported.name)
          ) {
            marks.set(specifier.local.name, specifier.imported.name);
          }
        }
      },
      PropertyDefinition(node: Rule.Node) {
        const property = node as unknown as TSESTree.PropertyDefinition;
        const found = property.decorators.flatMap((d) => {
          const callee =
            d.expression.type === AST_NODE_TYPES.CallExpression
              ? d.expression.callee
              : d.expression;
          const mark =
            callee.type === AST_NODE_TYPES.Identifier ? marks.get(callee.name) : undefined;
          return mark === undefined ? [] : [{ mark, decorator: d }];
        });
        const inEvent = found.find((f) => f.mark === 'InEvent');
        const others = found.filter((f) => f.mark !== 'InEvent').map((f) => `@${f.mark}`);
        if (inEvent !== undefined && others.length > 0) {
          context.report({
            loc: inEvent.decorator.loc,
            messageId: 'private',
            data: {
              field: context.sourceCode.getText(property.key as never),
              marks: others.join(', '),
            },
          });
        }
      },
    };
  },
};
