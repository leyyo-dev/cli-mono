import type { Rule } from 'eslint';
import type { TSESTree } from '@typescript-eslint/types';
import { RULES_URL } from '../constants.ts';
import { sourceFiles } from '../source-files.ts';
import { stringNodes } from '../string-nodes.ts';

/** Generated code (`src/gen/`, `src/leyyo/gen/`): nobody writes it by hand. */
const GENERATED = /(?:^|\/)gen\//;

/**
 * `leyyo/no-enum` (cli-790, cli-793): a list of values is a literal, not a TypeScript enum. The type
 * of a literal is erased, so who imports it loads no code of the package, a front end may use it,
 * and callers write the plain string. An ambient enum (`declare enum`) describes code of somebody
 * else and is left alone, and so is generated code. No fix: every use of `Status.Open` changes with it.
 */
export const noEnum: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Write a literal instead of a TypeScript enum',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      noEnum:
        '{{name}} is an enum, which every importer loads as code; write a literal, whose type is erased: leyyo generate literal {{name}} --values {{values}}',
    },
  },
  create(context) {
    if (GENERATED.test(sourceFiles.relativeOf(context.filename) ?? '')) {
      return {};
    }
    return {
      TSEnumDeclaration(node: Rule.Node) {
        const declaration = node as unknown as TSESTree.TSEnumDeclaration;
        if (declaration.declare) {
          return;
        }
        const values = declaration.body.members
          .map((m) => m.initializer)
          .filter((v) => stringNodes.isString(v))
          .map((v) => stringNodes.valueOf(v));
        // The values as written when each is a plain word, so the command can be copied.
        const isPlain =
          values.length > 0 &&
          values.length === declaration.body.members.length &&
          values.every((v) => /^[\w-]+$/.test(v));
        context.report({
          loc: declaration.id.loc,
          messageId: 'noEnum',
          data: { name: declaration.id.name, values: isPlain ? values.join(',') : '<a,b>' },
        });
      },
    };
  },
};
