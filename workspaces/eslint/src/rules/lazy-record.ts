import fs from 'node:fs';
import path from 'node:path';
import type { Rule } from 'eslint';
import type { TSESTree } from '@typescript-eslint/types';
import { projectLayout } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { classShapes } from '../class-shape.ts';
import { packageSources } from '../package-sources.ts';
import { sourceFiles } from '../source-files.ts';

/**
 * `leyyo/lazy-record` (cli-1166): a class of `@Lazy()` has its record in a module `leyyo extract`
 * writes (`src/leyyo/gen/lazy.ts`, or `lazy.<entry>.ts`). The class loads only through that
 * record, so without it the start knows nothing of the class: its routes are a 404 and its jobs
 * never run, and neither `tsc` nor the start says a word. `leyyo build`, `npm run dev` and `npm
 * test` write the records; a build that calls `tsc` alone does not. Only a missing record is
 * found here; `leyyo extract --check` finds an old one too.
 */
export const lazyRecord: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Give every @Lazy() class its generated record', url: RULES_URL },
    schema: [],
    messages: {
      missing:
        '@Lazy() {{name}} has no record in {{module}}, so the start does not know it and nothing it holds runs; run leyyo extract (leyyo build runs it, tsc alone does not)',
    },
  },
  create(context) {
    const dir = sourceFiles.packageOf(context.filename);
    const file = sourceFiles.relativeOf(context.filename);
    if (dir === undefined || file === undefined || !sourceFiles.isShipped(context.filename)) {
      return {};
    }
    return {
      ClassDeclaration(node) {
        const cls = node as unknown as TSESTree.ClassDeclaration;
        const isLazy = cls.decorators.some((d) => {
          const found = classShapes.nameOf(context, d);
          return found?.name === 'Lazy' && found.from === '@leyyo/core';
        });
        const shape = isLazy ? classShapes.of(context, cls) : undefined;
        if (shape === undefined || hasRecord(dir, file, shape.name)) {
          return;
        }
        context.report({
          loc: shape.loc,
          messageId: 'missing',
          data: { name: shape.name, module: projectLayout.paths.lazy },
        });
      },
    };
  },
};

/** Whether a generated lazy module of the package has the record of a class of `file`. */
function hasRecord(dir: string, file: string, name: string): boolean {
  const folder = path.join(dir, path.dirname(projectLayout.paths.lazy));
  if (!fs.existsSync(folder)) {
    return false;
  }
  return fs
    .readdirSync(folder)
    .map((f) => path.join(folder, f))
    .filter((f) => projectLayout.isLazyModule(f.split(path.sep).join('/')))
    .some((f) => {
      const text = packageSources.textOf(f) ?? '';
      // With the quotes of the generator, or those of a project that formats the module.
      return (
        text.includes(`LazyEntry<${name}>`) &&
        (text.includes(`file: "${file}"`) || text.includes(`file: '${file}'`))
      );
    });
}
