import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { transportNames, type TopicProblem } from '@leyyo/cli-manifest/names';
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

/** The class decorator whose `purpose` names the readers of a host (`g:nam.9.6`), by its kind. */
const PURPOSE_DECORATORS: Readonly<Record<string, string>> = { listener: 'Listener' };

/**
 * `leyyo/topic-name` (`g:nam.9`, `nam.2`, `nam.9.1`): the names a transport takes, by the rule of
 * its transport (`transportNames` of `@leyyo/cli-manifest/names`; the logical name, never a
 * driver's wire form). The topics of `@OnEvent` and `@Publish`, the channels of `@OnChannel` and
 * `@Emit` and the queues of `@OnJob` and `@Enqueue` are `<domain>.<name>` in kebab-case; a topic
 * carries no version but a last `v2`, `v3`, ..., is never Leyyo's (`leyyo.`), and only a listener
 * names a `.dlq`. MQTT filters and topics (`@OnTopic`, `@PublishTopic`) are
 * `<domain>/<segment>/...` with a kebab-case domain. The `purpose` of `@Listener` (the consumer
 * group, the subscription of Pub/Sub) and the `group` of `@OnTopic` are one kebab-case name. A
 * suggestion gives the right form when it can be derived; never a fix, since a name is a contract
 * with other services.
 */
export const topicName: Rule.RuleModule = {
  meta: {
    type: 'problem',
    hasSuggestions: true,
    docs: {
      description: 'Name topics, channels, queues and their groups by the rule of their transport',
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
    /** The string an option of the object at `index` of a decorator's arguments is written as. */
    const optionOf = (
      decorator: TSESTree.Decorator,
      index: number,
      option: string,
    ): StringNode | undefined => {
      const argument =
        decorator.expression.type === AST_NODE_TYPES.CallExpression
          ? decorator.expression.arguments[index]
          : undefined;
      if (argument?.type !== AST_NODE_TYPES.ObjectExpression) {
        return undefined;
      }
      const value = argument.properties.find(
        (p): p is TSESTree.Property =>
          p.type === AST_NODE_TYPES.Property &&
          !p.computed &&
          p.key.type === AST_NODE_TYPES.Identifier &&
          p.key.name === option,
      )?.value;
      return stringNodes.isString(value) ? value : undefined;
    };
    const report = (
      literal: StringNode,
      owner: string,
      problem: TopicProblem | undefined,
    ): void => {
      if (problem === undefined) {
        return;
      }
      const suggestion = problem.suggestion;
      context.report({
        loc: literal.loc,
        messageId: 'name',
        data: {
          what: problem.what,
          name: stringNodes.valueOf(literal),
          owner,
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
    };
    const check = (node: unknown): void => {
      const shape = classShapes.of(context, node);
      if (shape?.kind === undefined || !HOSTS.has(shape.kind)) {
        return;
      }
      const decorator = PURPOSE_DECORATORS[shape.kind];
      const host =
        decorator === undefined
          ? undefined
          : (node as TSESTree.ClassDeclaration).decorators.find(
              (d) => classShapes.nameOf(context, d)?.name === decorator,
            );
      const purpose = host === undefined ? undefined : optionOf(host, 0, 'purpose');
      if (purpose !== undefined) {
        report(
          purpose,
          shape.name,
          transportNames.groupProblem('purpose', stringNodes.valueOf(purpose)),
        );
      }
      for (const handler of shape.handlers) {
        const owner = `${shape.name}.${handler.member}`;
        for (const literal of namesOf(handler.kind, handler.decorator)) {
          report(
            literal,
            owner,
            transportNames.topicProblem(handler.kind, stringNodes.valueOf(literal)),
          );
        }
        // The shared subscription of an MQTT filter: @OnTopic('a/+/b', { group: 'writers' }).
        const shared =
          handler.kind === 'topic' ? optionOf(handler.decorator, 1, 'group') : undefined;
        if (shared !== undefined) {
          report(shared, owner, transportNames.groupProblem('group', stringNodes.valueOf(shared)));
        }
      }
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
};
