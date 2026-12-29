import type { ESLint, Linter } from 'eslint';
import { configFolder } from './rules/config-folder.ts';
import { decoratorOwnLine } from './rules/decorator-own-line.ts';
import { decoratorTarget } from './rules/decorator-target.ts';
import { developerErrorKey } from './rules/developer-error-key.ts';
import { developerWarningKey } from './rules/developer-warning-key.ts';
import { fileName } from './rules/file-name.ts';
import { inEventField } from './rules/in-event-field.ts';
import { hookImport } from './rules/hook-import.ts';
import { lazyRecord } from './rules/lazy-record.ts';
import { maxEndpoints } from './rules/max-endpoints.ts';
import { maxMethods } from './rules/max-methods.ts';
import { noEnum } from './rules/no-enum.ts';
import { noNativeError } from './rules/no-native-error.ts';
import { noNodeAssert } from './rules/no-node-assert.ts';
import { preferInterface } from './rules/prefer-interface.ts';
import { preferFqnOf } from './rules/prefer-fqn-of.ts';
import { fqnShortForm } from './rules/fqn-short-form.ts';
import { namespacePrivate } from './rules/namespace-private.ts';
import { oneNamespace } from './rules/one-namespace.ts';
import { errorDefFqn } from './rules/error-def-fqn.ts';
import { routeParam } from './rules/route-param.ts';
import { testOnlyCall } from './rules/test-only-call.ts';
import { textKey } from './rules/text-key.ts';
import { topicName } from './rules/topic-name.ts';
import { typeName } from './rules/type-name.ts';
import { valueForm } from './rules/value-form.ts';

/** The files whose length and nesting are not limited: tests. */
const TEST_FILES = ['**/*.test.ts', '**/*.spec.ts'];
/**
 * The sources of tests, helpers included, which may use node:assert and $test methods: the test
 * files, their folders, the `/testing` entry points and the `testing` workspace of a monorepo
 * (`@leyyo/<name>-testing`, its shared suites on Vitest).
 */
const TEST_SOURCES = [
  ...TEST_FILES,
  '**/test/**/*.ts',
  '**/src/testing/**/*.ts',
  '**/workspaces/testing/src/**/*.ts',
];

/** The ESLint plugin of the Leyyo rules, with its `recommended` config. */
export interface LeyyoPlugin extends ESLint.Plugin {
  readonly configs: { readonly recommended: Linter.Config[] };
}

const rules = {
  'max-methods': maxMethods,
  'max-endpoints': maxEndpoints,
  'file-name': fileName,
  'config-folder': configFolder,
  'hook-import': hookImport,
  'topic-name': topicName,
  'value-form': valueForm,
  'no-enum': noEnum,
  'prefer-interface': preferInterface,
  'developer-error-key': developerErrorKey,
  'developer-warning-key': developerWarningKey,
  'prefer-fqn-of': preferFqnOf,
  'fqn-short-form': fqnShortForm,
  'namespace-private': namespacePrivate,
  'one-namespace': oneNamespace,
  'error-def-fqn': errorDefFqn,
  'no-native-error': noNativeError,
  'no-node-assert': noNodeAssert,
  'test-only-call': testOnlyCall,
  'decorator-own-line': decoratorOwnLine,
  'decorator-target': decoratorTarget,
  'in-event-field': inEventField,
  'type-name': typeName,
  'route-param': routeParam,
  'lazy-record': lazyRecord,
  'text-key': textKey,
};

/**
 * The plugin: the size rules (`leyyo/max-methods`, `leyyo/max-endpoints`) and the naming rules of
 * single files (`leyyo/file-name`, `leyyo/config-folder`, `leyyo/hook-import`, `leyyo/topic-name`, `leyyo/value-form`,
 * `leyyo/developer-error-key`, `leyyo/developer-warning-key`, `leyyo/prefer-fqn-of`,
 * `leyyo/fqn-short-form`, `leyyo/namespace-private`, `leyyo/one-namespace`, `leyyo/error-def-fqn`) and the
 * rules of errors and tests (`leyyo/no-native-error`, `leyyo/no-node-assert`,
 * `leyyo/test-only-call`, cli-33: until then every repository wrote them in its own config) and
 * the rules of what an import costs (`leyyo/no-enum`, `leyyo/prefer-interface`), the rules of names
 * the compiler does not follow (`leyyo/type-name`, `leyyo/route-param`, `leyyo/lazy-record`,
 * `leyyo/text-key`) and
 * the layout rule `leyyo/decorator-own-line` (cli-672), which a project turns on in its own config.
 * `configs.recommended` turns them on with the size rules of ESLint itself: the size rules and
 * `value-form`, `no-enum`, `prefer-interface`, `prefer-fqn-of`, `fqn-short-form`, `error-def-fqn` and
 * `text-key` `warn`, the others `error`; it leaves out the length and nesting of tests, and
 * lets tests create native errors, import node:assert and call $test methods. A
 * project changes a limit or a level in its own `eslint.config`, after the recommended config.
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
      'leyyo/file-name': 'error',
      'leyyo/config-folder': 'error',
      'leyyo/hook-import': 'error',
      'leyyo/topic-name': 'error',
      'leyyo/value-form': 'warn',
      'leyyo/no-enum': 'warn',
      'leyyo/prefer-interface': 'warn',
      'leyyo/developer-error-key': 'error',
      'leyyo/developer-warning-key': 'error',
      'leyyo/prefer-fqn-of': 'warn',
      'leyyo/fqn-short-form': 'warn',
      'leyyo/namespace-private': 'error',
      'leyyo/one-namespace': 'error',
      'leyyo/error-def-fqn': 'warn',
      'leyyo/no-native-error': 'error',
      'leyyo/no-node-assert': 'error',
      'leyyo/test-only-call': 'error',
      'leyyo/decorator-target': 'error',
      'leyyo/in-event-field': 'error',
      'leyyo/type-name': 'error',
      'leyyo/route-param': 'error',
      'leyyo/lazy-record': 'error',
      'leyyo/text-key': 'warn',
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
  {
    name: 'leyyo/recommended/test-sources',
    files: TEST_SOURCES,
    rules: {
      'leyyo/no-native-error': ['error', { allowCreate: true }],
      'leyyo/no-node-assert': 'off',
      'leyyo/test-only-call': 'off',
    },
  },
);
