import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { sourceNames } from '@leyyo/cli-manifest/names';
import { classShapes } from '../class-shape.ts';
import { RULES_URL } from '../constants.ts';
import { stringNodes, type StringNode } from '../string-nodes.ts';

/** The class kinds whose handlers the manifest reads (the transport hosts). */
const HOSTS = new Set([
  'listener',
  'producer',
  'subscriber',
  'publisher',
  'mqtt-subscriber',
  'mqtt-publisher',
  'worker',
  'dispatcher',
  'ws-controller',
  'grpc-controller',
]);

/**
 * `leyyo/topic-name` (`g:nam.9.1`, `nam.2.1`): the topics of `@OnEvent` and `@Publish`, the
 * channels of `@OnChannel` and `@Emit` and the queues of `@OnJob` and `@Enqueue` are
 * `<domain>.<name>` in kebab-case (never `.dlq`, which only the broker library makes); MQTT
 * filters and topics (`@OnTopic`, `@PublishTopic`) are `<domain>/<segment>/...` with a kebab-case
 * domain. A suggestion gives the kebab-case form when it can be derived; never a fix, since a
 * topic is a contract with other services.
 */
export const topicName: Rule.RuleModule = {
  meta: {
    type: 'problem',
    hasSuggestions: true,
    docs: {
      description: 'Name topics, channels and queues <domain>.<name> in kebab-case',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      name: "the {{what}} '{{name}}' of {{owner}} is not {{expected}}",
      rename: "Rename it '{{suggestion}}'",
    },
  },
  create(context) {
    /**
     * The string arguments of a handler decorator that name its topics, as the manifest reads
     * them. A name given by a variable is not known here and is left alone.
     */
    const namesOf = (kind: string, decorator: TSESTree.Decorator): StringNode[] => {
      const args =
        decorator.expression.type === AST_NODE_TYPES.CallExpression
          ? decorator.expression.arguments
          : [];
      const [first] = args;
      if (kind === 'event' || kind === 'channel') {
        return args.filter((a) => stringNodes.isString(a));
      }
      if (kind === 'topic' && first?.type === AST_NODE_TYPES.ArrayExpression) {
        return first.elements.filter((e) => stringNodes.isString(e));
      }
      return stringNodes.isString(first) ? [first] : [];
    };
    const check = (node: unknown): void => {
      const shape = classShapes.of(context, node);
      if (shape?.kind === undefined || !HOSTS.has(shape.kind)) {
        return;
      }
      for (const handler of shape.handlers) {
        for (const literal of namesOf(handler.kind, handler.decorator)) {
          const name = stringNodes.valueOf(literal);
          const problem = sourceNames.topicProblem(handler.kind, name);
          if (problem === undefined) {
            continue;
          }
          const suggestion = problem.suggestion;
          context.report({
            loc: literal.loc,
            messageId: 'name',
            data: {
              what: problem.what,
              name,
              owner: `${shape.name}.${handler.member}`,
              expected: problem.expected,
            },
            ...(suggestion === undefined
              ? {}
              : {
                  suggest: [
                    {
                      messageId: 'rename',
                      data: { suggestion },
                      fix: stringNodes.replace(context, literal, suggestion),
                    },
                  ],
                }),
          });
        }
      }
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
};
