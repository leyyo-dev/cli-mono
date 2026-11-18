import type { Rule } from 'eslint';
import { sourceNames } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { fileEntries } from '../file-entries.ts';
import { sourceFiles } from '../source-files.ts';

/**
 * `leyyo/config-folder` (`env.3.1`): a config section (`@Config`) lives in `src/config/`, in its
 * own file `<area>.config.ts`. No fix: it is a move.
 */
export const configFolder: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Keep the config sections (@Config) in src/config/', url: RULES_URL },
    schema: [],
    messages: { folder: 'the config section {{name}} lives in src/config/' },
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
          if (p.rule === 'env.3.1' && node !== undefined) {
            context.report({ loc: node.loc, messageId: 'folder', data: { name: p.name } });
          }
        }
      },
    };
  },
};
