import type { Rule } from 'eslint';
import { sizeRule } from './size-rule.ts';

/**
 * `leyyo/max-methods`: a service (`@Injectable` and its aliases, the stereotype `service`) has at
 * most `max` public methods (10 by default); accessors, static, private, protected, `_x` and
 * `$test` methods are not counted. Beyond it, split the service into smaller classes, each with
 * its own named logger.
 */
export const maxMethods: Rule.RuleModule = sizeRule({
  description: 'Limit the public methods of a Leyyo service',
  message:
    '{{name}} has {{count}} public methods, more than {{max}}; split it into smaller classes, each with its own logger',
  count: (shape) => (shape.kind === 'service' ? shape.methods : undefined),
});
