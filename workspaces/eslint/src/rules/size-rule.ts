import type { Rule } from 'eslint';
import { classShapes, type ClassShape } from '../class-shape.ts';

/** The default limit of `leyyo/max-methods` and `leyyo/max-endpoints`. */
const DEFAULT_MAX = 10;

/** What a size rule counts in a class, and how it says it. */
interface SizeSpec {
  readonly description: string;
  readonly message: string;
  /** The names it counts; `undefined` when the class is not one it checks. */
  count(shape: ClassShape): readonly string[] | undefined;
}

/** Makes a size rule: `{ max }` as its option, a warning on the class above the limit. */
export function sizeRule(spec: SizeSpec): Rule.RuleModule {
  return {
    meta: {
      type: 'suggestion',
      docs: { description: spec.description },
      schema: [
        {
          type: 'object',
          properties: { max: { type: 'integer', minimum: 0 } },
          additionalProperties: false,
        },
      ],
      messages: { tooMany: spec.message },
    },
    create(context) {
      const options = context.options[0] as { readonly max?: number } | undefined;
      const max = options?.max ?? DEFAULT_MAX;
      const check = (node: unknown): void => {
        const shape = classShapes.of(context, node);
        const counted = shape === undefined ? undefined : spec.count(shape);
        if (shape === undefined || counted === undefined || counted.length <= max) {
          return;
        }
        context.report({
          loc: shape.loc,
          messageId: 'tooMany',
          data: { name: shape.name, count: String(counted.length), max: String(max) },
        });
      };
      return { ClassDeclaration: check, ClassExpression: check };
    },
  };
}
