import type { Rule } from 'eslint';
import { sizeRule } from './size-rule.ts';

/**
 * `leyyo/max-endpoints`: a class that holds endpoints (a controller, an `@HttpApi` contract, a
 * listener, a resolver, a gRPC controller, ...) has at most `max` of them (10 by default); a
 * method with several routes is one endpoint. Beyond it, move some into a child class.
 */
export const maxEndpoints: Rule.RuleModule = sizeRule({
  description: 'Limit the endpoints of a Leyyo class that holds them',
  message:
    '{{name}} has {{count}} endpoints, more than {{max}}; move some into a child class, e.g. a child controller',
  count: (shape) => (shape.endpoints.length > 0 ? shape.endpoints : undefined),
});
