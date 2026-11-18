import type { Rule } from 'eslint';
import { sourceNames } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { fileEntries } from '../file-entries.ts';
import { sourceFiles } from '../source-files.ts';

/**
 * `leyyo/file-name` (`g:fil.1.1`): a file whose one class has a stereotype with a suffix (a
 * service, a DTO, a controller, ...) is named `<name>.<suffix>.ts`; so is a file of context fields
 * (`*.ctx.ts`). A class next to the main class of its file, a file of several classes of one kind
 * and the test helpers of `src/testing/` are left alone. No fix: it is a rename.
 */
export const fileName: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Name the file of a class after its stereotype (*.service.ts, *.dto.ts, ...)',
      url: RULES_URL,
    },
    schema: [],
    messages: { suffix: 'the {{kind}} {{name}} lives in a file named *.{{suffix}}.ts' },
  },
  create(context) {
    const relative = sourceFiles.relativeOf(context.filename);
    if (relative === undefined || sourceFiles.isTest(context.filename)) {
      return {};
    }
    return {
      'Program:exit'() {
        const { content, nodes } = fileEntries.of(context, relative);
        for (const p of sourceNames.fileProblems(content)) {
          const node = nodes.get(p.name);
          if (p.rule === 'g:fil.1.1' && node !== undefined) {
            context.report({
              loc: node.loc,
              messageId: 'suffix',
              data: { kind: p.kind, name: p.name, suffix: p.suffix },
            });
          }
        }
      },
    };
  },
};
