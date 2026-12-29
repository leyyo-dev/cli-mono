import fs from 'node:fs';
import path from 'node:path';
import js from '@eslint/js';
import vitest from '@vitest/eslint-plugin';
import type { Linter } from 'eslint';
import prettier from 'eslint-config-prettier';
import jsdoc from 'eslint-plugin-jsdoc';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import tseslint from 'typescript-eslint';
import { plugin } from './plugin.ts';

/** Never linted, though git holds them: files shipped as they are, generated code and commands. */
const IGNORED = [
  '**/dist/',
  '**/coverage/',
  '**/src/assets/',
  '**/src/gen/',
  '**/.lambda/',
  '**/test/fixture/client*/',
  'commands/',
  'workspaces/*/bin/',
  'plugins/*/bin/',
];
/** A test title of a leyyo project starts with its id: `[server-t12] ...`. */
const TEST_ID = '^\\[[a-z0-9]+-t\\d+\\] ';

/**
 * The whole ESLint config of a Leyyo monorepo: every project has the same `eslint.config.ts`, which
 * only calls this with its folder. The sources, the tests and the rules of Leyyo
 * (`configs.recommended`), those of names as errors.
 */
export function projectConfig(root: string): Linter.Config[] {
  const { name } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    name?: string;
  };
  const gitignore = path.join(root, '.gitignore');
  // The tests of an application or a library outside leyyo have no numbers (cli-1087).
  const isNumbered = name?.startsWith('@leyyo/') === true;
  return defineConfig(
    // What git ignores is never linted (`_backup/`): ESLint does not read `.gitignore` itself.
    fs.existsSync(gitignore) ? includeIgnoreFile(gitignore) : [],
    { ignores: IGNORED },
    js.configs.recommended,
    tseslint.configs.strictTypeChecked,
    tseslint.configs.stylisticTypeChecked,
    {
      languageOptions: {
        // Rules that need type information use the nearest tsconfig.json.
        parserOptions: { projectService: true, tsconfigRootDir: root },
      },
      rules: {
        // Type imports with `import type`; with verbatimModuleSyntax the output stays explicit.
        '@typescript-eslint/consistent-type-imports': 'error',
        '@typescript-eslint/consistent-type-exports': 'error',
        '@typescript-eslint/no-import-type-side-effects': 'error',
        // Catches missing cases in switches over unions.
        '@typescript-eslint/switch-exhaustiveness-check': 'error',
        // Empty classes that carry decorators (@Injectable) are legitimate.
        '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
      },
    },
    plugin.configs.recommended,
    {
      rules: {
        'leyyo/decorator-own-line': 'error',
        'leyyo/prefer-fqn-of': 'error',
        'leyyo/fqn-short-form': 'error',
        'leyyo/error-def-fqn': 'error',
        'leyyo/value-form': 'error',
        'leyyo/no-enum': 'error',
        'leyyo/prefer-interface': 'error',
      },
    },
    {
      // Every exported declaration of library and app sources needs JSDoc.
      files: ['workspaces/*/src/**/*.ts'],
      ...jsdoc.configs['flat/recommended-typescript-error'],
      rules: {
        ...jsdoc.configs['flat/recommended-typescript-error'].rules,
        'jsdoc/require-jsdoc': [
          'error',
          {
            publicOnly: true,
            require: {
              FunctionDeclaration: true,
              ClassDeclaration: true,
              MethodDefinition: true,
              ArrowFunctionExpression: true,
            },
            contexts: [
              'TSInterfaceDeclaration',
              'TSTypeAliasDeclaration',
              'TSEnumDeclaration',
              'ExportNamedDeclaration > VariableDeclaration',
            ],
            checkConstructors: false,
          },
        ],
        // Types come from TypeScript; @param/@returns only where they add information.
        'jsdoc/require-param': 'off',
        'jsdoc/require-returns': 'off',
      },
    },
    {
      // Tests make classes, errors and literals of invented packages, right and wrong ones.
      files: ['**/test/**/*.ts', '**/bench/**/*.ts'],
      rules: {
        'leyyo/config-folder': 'off',
        'leyyo/decorator-target': 'off',
        'leyyo/developer-error-key': 'off',
        'leyyo/error-def-fqn': 'off',
        'leyyo/in-event-field': 'off',
        'leyyo/lazy-record': 'off',
        'leyyo/max-endpoints': 'off',
        'leyyo/max-methods': 'off',
        'leyyo/route-param': 'off',
        'leyyo/text-key': 'off',
        'leyyo/topic-name': 'off',
        'leyyo/type-name': 'off',
        'leyyo/value-form': 'off',
        'leyyo/no-enum': 'off',
      },
    },
    { files: ['**/test/**/*.ts'], ...vitest.configs.recommended },
    {
      files: ['**/test/**/*.ts'],
      rules: {
        // Tests assert with node:assert and the test kits; the last ones are shared suites.
        'vitest/expect-expect': [
          'error',
          {
            assertFunctionNames: [
              'assert',
              'assert.*',
              'testMatch.*',
              'testKit.assert*',
              'expectTypeOf',
              'migrateCheck',
              'roundTrip',
              'shared',
            ],
          },
        ],
        'vitest/consistent-test-it': ['error', { fn: 'test', withinDescribe: 'test' }],
        // The second argument is the message shown on failure.
        'vitest/valid-expect': ['error', { maxArgs: 2 }],
        'vitest/valid-title': [
          'error',
          {
            mustMatch: {
              describe: ['^[^[]', 'A describe title carries no id'],
              ...(isNumbered
                ? {
                    it: [TEST_ID, 'Start the title with its id, e.g. [server-t12]'],
                    test: [TEST_ID, 'Start the title with its id, e.g. [server-t12]'],
                  }
                : {}),
            },
          },
        ],
      },
    },
    {
      // Config files work with loosely typed external libraries.
      files: ['**/*.config.ts', 'vitest.shared.ts'],
      rules: {
        '@typescript-eslint/no-unsafe-assignment': 'off',
        '@typescript-eslint/no-unsafe-member-access': 'off',
      },
    },
    // BaseError, the base of every error class, extends the native Error.
    name === '@leyyo/common-mono'
      ? [
          {
            files: ['workspaces/core/src/errors/*.ts', 'workspaces/core/test/errors.test.ts'],
            rules: { 'leyyo/no-native-error': 'off' },
          },
          {
            // The core builds the namespaces: its modules load before an FQN of its own exists.
            files: ['workspaces/core/src/**/*.ts'],
            rules: {
              'leyyo/prefer-fqn-of': 'off',
              'leyyo/fqn-short-form': 'off',
              'leyyo/error-def-fqn': 'off',
            },
          },
        ]
      : [],
    // The test kit is test code itself: it calls $test methods and stands in for native errors.
    name === '@leyyo/test-mono'
      ? {
          files: ['workspaces/base/src/**/*.ts'],
          rules: {
            'leyyo/no-native-error': ['error', { allowCreate: true }],
            'leyyo/no-node-assert': 'off',
            'leyyo/test-only-call': 'off',
          },
        }
      : [],
    prettier,
  );
}
