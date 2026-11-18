import type { ESLint, Linter } from 'eslint';
import { maxEndpoints } from './rules/max-endpoints.ts';
import { maxMethods } from './rules/max-methods.ts';

/** The files whose length and nesting are not limited: tests. */
const TEST_FILES = ['**/*.test.ts', '**/*.spec.ts'];

/** The ESLint plugin of the Leyyo rules, with its `recommended` config. */
export interface LeyyoPlugin extends ESLint.Plugin {
  readonly configs: { readonly recommended: Linter.Config[] };
}

const rules = { 'max-methods': maxMethods, 'max-endpoints': maxEndpoints };

/**
 * The plugin: `leyyo/max-methods` and `leyyo/max-endpoints`. `configs.recommended` turns them on
 * with the size rules of ESLint itself, all `warn`, and leaves out the length and nesting of
 * tests. A project changes a limit in its own `eslint.config`, after the recommended config.
 */
export const plugin: LeyyoPlugin = {
  meta: { name: '@leyyo/cli-eslint' },
  rules,
  configs: { recommended: [] },
};

plugin.configs.recommended.push(
  {
    name: 'leyyo/recommended',
    plugins: { leyyo: plugin },
    rules: {
      'leyyo/max-methods': ['warn', { max: 10 }],
      'leyyo/max-endpoints': ['warn', { max: 10 }],
      'max-params': ['warn', 4],
      'max-lines-per-function': ['warn', { max: 60, skipBlankLines: true, skipComments: true }],
      complexity: ['warn', 15],
      'max-depth': ['warn', 4],
      'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }],
      'max-nested-callbacks': ['warn', 3],
    },
  },
  {
    name: 'leyyo/recommended/tests',
    files: TEST_FILES,
    rules: {
      'max-lines-per-function': 'off',
      'max-lines': 'off',
      'max-nested-callbacks': 'off',
    },
  },
);
