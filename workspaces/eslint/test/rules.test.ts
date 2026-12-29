import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Linter, RuleTester } from 'eslint';
import parser from '@typescript-eslint/parser';
import { testMatch } from '@leyyo/core/testing';
import leyyo from '@leyyo/cli-eslint';

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});
const rules = leyyo.rules ?? {};
const maxMethods = rules['max-methods'];
const maxEndpoints = rules['max-endpoints'];

/** A class body with `count` methods `m1`... written by `line`. */
function methods(count: number, line: (i: number) => string): string {
  return Array.from({ length: count }, (_, i) => line(i + 1)).join('\n');
}

const service = (count: number, extra = ''): string =>
  `import { Injectable } from '@leyyo/core';\n@Injectable()\nexport class OrderService {\n${methods(count, (i) => `  m${String(i)}(): number { return ${String(i)}; }`)}\n${extra}}\n`;

const controller = (count: number): string =>
  `import { Get } from '@leyyo/common-http';\nimport { Controller } from '@leyyo/server';\n@Controller()\nexport class OrderController {\n${methods(count, (i) => `  @Get('/${String(i)}') g${String(i)}(): number { return ${String(i)}; }`)}\n}\n`;

describe('leyyo/max-methods', () => {
  test('[cli-t271] the plugin has both rules', () => {
    assert.ok(maxMethods !== undefined && maxEndpoints !== undefined);
  });

  if (maxMethods !== undefined) {
    tester.run('leyyo/max-methods', maxMethods, {
      valid: [
        service(10),
        // Accessors, static, private, protected, #x, _x and $test methods are not counted.
        service(
          10,
          '  get size(): number { return 0; }\n  set size(v: number) {}\n  static make(): number { return 0; }\n  private p(): number { return 0; }\n  protected q(): number { return 0; }\n  #r(): number { return 0; }\n  _s(): number { return 0; }\n  $testReset(): void {}\n',
        ),
        // Not a service: a plain class and a host (`*Host` with `@Injectable`).
        `export class Plain {\n${methods(12, (i) => `  m${String(i)}(): void {}`)}\n}\n`,
        service(11).replace('OrderService', 'OrderHost'),
        // The limit comes from the config.
        { code: service(12), options: [{ max: 12 }] },
      ],
      invalid: [
        {
          code: service(11),
          errors: [
            {
              message:
                'OrderService has 11 public methods, more than 10; split it into smaller classes, each with its own logger',
              line: 2,
            },
          ],
        },
        {
          // An aliased import is still `@Injectable`.
          code: service(3).replace(
            "import { Injectable } from '@leyyo/core';\n@Injectable()",
            "import { Injectable as Service } from '@leyyo/core';\n@Service()",
          ),
          options: [{ max: 2 }],
          errors: [{ messageId: 'tooMany' }],
        },
      ],
    });
  }
});

describe('leyyo/max-endpoints', () => {
  test('[cli-t272] a method with two routes is one endpoint', () => {
    const linter = new Linter();
    const two = controller(10).replace("@Get('/1')", "@Get('/1') @Get('/one')");
    const messages = linter.verify(two, {
      languageOptions: { parser },
      plugins: { leyyo },
      rules: { 'leyyo/max-endpoints': 'warn' },
    });
    assert.equal(messages.length, 0);
  });

  if (maxEndpoints !== undefined) {
    tester.run('leyyo/max-endpoints', maxEndpoints, {
      valid: [
        controller(10),
        // A listener of another package than @leyyo/broker is not the area's.
        `import { Listener, OnEvent } from 'other-lib';\n@Listener()\nexport class L {\n${methods(11, (i) => `  @OnEvent('e${String(i)}') h${String(i)}(): void {}`)}\n}\n`,
        { code: controller(11), options: [{ max: 11 }] },
      ],
      invalid: [
        {
          code: controller(11),
          errors: [
            {
              message:
                'OrderController has 11 endpoints, more than 10; move some into a child class, e.g. a child controller',
              line: 3,
            },
          ],
        },
        {
          code: `import { Listener, OnEvent } from '@leyyo/broker';\n@Listener()\nexport class L {\n${methods(3, (i) => `  @OnEvent('e${String(i)}') h${String(i)}(): void {}`)}\n}\n`,
          options: [{ max: 2 }],
          errors: [{ messageId: 'tooMany' }],
        },
        {
          code: `import { HttpApi, Get } from '@leyyo/common-http';\n@HttpApi('/x')\nexport class XApi {\n${methods(3, (i) => `  @Get('/${String(i)}') g${String(i)}(): void {}`)}\n}\n`,
          options: [{ max: 2 }],
          errors: [{ messageId: 'tooMany' }],
        },
      ],
    });
  }
});

describe('recommended config', () => {
  test('[cli-t273] the size rules warn with the defaults; tests leave out length and nesting', () => {
    const [main, tests] = leyyo.configs.recommended;
    assert.deepEqual(main?.rules, {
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
    });
    assert.deepEqual(tests?.files, ['**/*.test.ts', '**/*.spec.ts']);
    assert.deepEqual(tests.rules, {
      'max-lines-per-function': 'off',
      'max-lines': 'off',
      'max-nested-callbacks': 'off',
    });
  });

  test('[cli-t274] a project lints with it', () => {
    const linter = new Linter({ configType: 'flat' });
    const messages = linter.verify(
      service(11),
      [{ files: ['**/*.ts'], languageOptions: { parser } }, ...leyyo.configs.recommended],
      'src/order.service.ts',
    );
    assert.deepEqual(
      messages.map((m) => `${m.ruleId ?? m.message} ${String(m.severity)}`),
      ['leyyo/max-methods 1'],
    );
  });

  test('[cli-t275] a disable comment above the decorators silences it', () => {
    const linter = new Linter({ configType: 'flat' });
    const code = service(11).replace(
      '@Injectable()',
      '// eslint-disable-next-line leyyo/max-methods -- a facade\n@Injectable()',
    );
    const messages = linter.verify(
      code,
      [{ files: ['**/*.ts'], languageOptions: { parser } }, ...leyyo.configs.recommended],
      'src/order.service.ts',
    );
    assert.deepEqual(messages, []);
  });
});

describe('leyyo/no-native-error, leyyo/no-node-assert, leyyo/test-only-call', () => {
  test('[cli-t433] the error and test rules ship with the plugin; tests may create native errors, assert and call $test', () => {
    const linter = new Linter({ configType: 'flat' });
    const config = [
      {
        files: ['**/*.ts'],
        languageOptions: { parser, ecmaVersion: 'latest' as const, sourceType: 'module' as const },
      },
      ...leyyo.configs.recommended,
    ];
    const ids = (code: string, filename: string): string[] =>
      linter
        .verify(code, config, { filename })
        .map((m) => m.ruleId ?? '')
        .filter((id) => /^leyyo\/(no-native-error|no-node-assert|test-only-call)$/.test(id));
    const code = [
      "import { strict as assert } from 'node:assert';",
      "const e = new Error('x');",
      'class MyError extends TypeError {}',
      "export function f(): void { if (e) { throw 'plain'; } }",
      'export const p = Promise.reject({ a: 1 });',
      'registry.$testReset();',
      'export const g = { $testReset() { other.$testClear(); } };',
      'testResets.register(() => store.$testReset());',
      'assert.ok(MyError);',
    ].join('\n');
    testMatch.same(ids(code, 'src/a.ts'), [
      'leyyo/no-node-assert',
      'leyyo/no-native-error',
      'leyyo/no-native-error',
      'leyyo/no-native-error',
      'leyyo/no-native-error',
      'leyyo/test-only-call',
    ]);
    testMatch.same(ids(code, 'test/a.test.ts'), [
      'leyyo/no-native-error',
      'leyyo/no-native-error',
      'leyyo/no-native-error',
    ]);
    testMatch.same(ids(code, 'src/testing/suite.ts'), ids(code, 'test/a.test.ts'));
    testMatch.same(ids(code, 'workspaces/testing/src/suite.ts'), ids(code, 'test/a.test.ts'));
  });
});
