import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { RuleTester } from 'eslint';
import parser from '@typescript-eslint/parser';
import leyyo from '@leyyo/cli-eslint';

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});
const rule = leyyo.rules?.['decorator-target'];

/** A project with an installed package `@acme/web` whose manifest defines three decorators. */
function project(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'decorator-target-'));
  const pkg = path.join(root, 'node_modules/@acme/web');
  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"@acme/web"}');
  fs.writeFileSync(
    path.join(pkg, 'dist/leyyo.manifest.json'),
    JSON.stringify({
      entries: [
        { name: 'Get', kind: 'decorator', targets: ['method'] },
        { name: 'Field', kind: 'decorator', targets: ['field'] },
        { name: 'Trim', kind: 'pipe' },
        { name: 'Audit', kind: 'interceptor' },
        { name: 'Anywhere', kind: 'decorator' },
      ],
    }),
  );
  fs.mkdirSync(path.join(root, 'src'));
  return root;
}

describe('leyyo/decorator-target', () => {
  test('[cli-t744] ships with the plugin and is on in the recommended config', () => {
    assert.ok(rule !== undefined);
    const rules = Object.assign(
      {},
      ...leyyo.configs.recommended.map((c) => c.rules ?? {}),
    ) as Record<string, unknown>;
    assert.equal(rules['leyyo/decorator-target'], 'error');
  });

  if (rule !== undefined) {
    const root = project();
    afterAll(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });
    const filename = path.join(root, 'src/a.ts');
    const head =
      "import { Get, Field, Trim, Audit, Anywhere } from '@acme/web';\nimport { Get as Other } from './local.ts';\n";
    tester.run(
      '[cli-t745] a decorator of a package stands only on the targets of its manifest',
      rule,
      {
        valid: [
          {
            filename,
            code: `${head}@Audit() class A { @Get('/x') list() {} @Field() @Trim() name = ''; @Audit() run() {} }`,
          },
          // A decorator whose definition names no targets, of the project, or on a parameter.
          {
            filename,
            code: `${head}@Anywhere() class A { @Other() x = 1; find(@Field() body: unknown) {} }`,
          },
          // A package without a manifest judges nothing.
          { filename, code: "import { Get } from '@acme/other';\n@Get() class A {}" },
        ],
        invalid: [
          {
            filename,
            code: `${head}@Get('/x') class A {}`,
            errors: [{ message: '@Get of @acme/web is for: method; here it is on the class' }],
          },
          {
            filename,
            code: `${head}class A { @Get() name = ''; @Field() get value() { return 1; } @Trim() run() {} @Audit() accessor x = 1; }`,
            errors: [
              { message: '@Get of @acme/web is for: method; here it is on the field' },
              { message: '@Field of @acme/web is for: field; here it is on the getter' },
              { message: '@Trim of @acme/web is for: field; here it is on the method' },
              { message: '@Audit of @acme/web is for: class, method; here it is on the accessor' },
            ],
          },
        ],
      },
    );
  }
});
