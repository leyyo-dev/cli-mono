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
const noEnum = leyyo.rules?.['no-enum'];
const preferInterface = leyyo.rules?.['prefer-interface'];

/** A project with `@acme/kit` installed, whose manifest pairs `SlugToolImpl` with `SlugTool`. */
function project(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prefer-interface-'));
  const write = (file: string, json: unknown): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), JSON.stringify(json));
  };
  write('node_modules/@acme/kit/package.json', { name: '@acme/kit' });
  write('node_modules/@acme/kit/dist/leyyo.manifest.json', {
    entries: [],
    exports: {
      '@acme/kit': {
        typeOnly: ['SlugTool'],
        runtime: ['LoneImpl', 'SlugToolImpl'],
        interfaces: { SlugToolImpl: 'SlugTool' },
      },
      '@acme/kit/testing': { typeOnly: [], runtime: ['SlugToolImpl'] },
    },
  });
  // Built before the exports were in the manifest.
  write('node_modules/old-kit/package.json', { name: 'old-kit' });
  write('node_modules/old-kit/dist/leyyo.manifest.json', { entries: [] });
  fs.mkdirSync(path.join(root, 'src'));
  return root;
}

describe('leyyo/no-enum and leyyo/prefer-interface', () => {
  test('[cli-t1153] both rules are warnings of the recommended config', () => {
    const [config] = leyyo.configs.recommended;
    assert.equal(config?.rules?.['leyyo/no-enum'], 'warn');
    assert.equal(config.rules['leyyo/prefer-interface'], 'warn');
  });

  if (noEnum !== undefined) {
    const message = (name: string, values: string): string =>
      `${name} is an enum, which every importer loads as code; write a literal, whose type is erased: leyyo generate literal ${name} --values ${values}`;
    tester.run('[cli-t1154] an enum is reported with the literal to write', noEnum, {
      valid: [
        "// leyyo-define:literal\nconst ITEMS = ['a', 'b'] as const;\nexport type Kind = (typeof ITEMS)[number];",
        // It describes the code of somebody else.
        'declare enum Foreign { A }',
        { code: 'export enum Wire { A }', filename: '/app/src/gen/orders_pb.ts' },
        { code: 'export enum Wire { A }', filename: '/app/src/leyyo/gen/models.ts' },
      ],
      invalid: [
        {
          code: "export enum PaymentMethod { Card = 'credit-card', Bank = 'bank-transfer' }",
          errors: [{ message: message('PaymentMethod', 'credit-card,bank-transfer') }],
        },
        { code: 'enum Level { Low, High }', errors: [{ message: message('Level', '<a,b>') }] },
        { code: 'const enum Flag { On = 1 }', errors: [{ message: message('Flag', '<a,b>') }] },
        // A value with a space is no word of a command.
        { code: "enum Text { A = 'a b' }", errors: [{ message: message('Text', '<a,b>') }] },
      ],
    });
  }

  if (preferInterface !== undefined) {
    const root = project();
    afterAll(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });
    const filename = path.join(root, 'src/a.ts');
    const message =
      "SlugToolImpl is used as a type only, and @acme/kit exports its interface: import type { SlugTool } from '@acme/kit'";
    const valid = [
      // Used as a value.
      "import { SlugToolImpl } from '@acme/kit';\nexport class Mine extends SlugToolImpl {}",
      "import { SlugToolImpl } from '@acme/kit';\nexport const tool: SlugToolImpl = new SlugToolImpl();",
      "import type { SlugToolImpl } from '@acme/kit';\nexport let ctor: typeof SlugToolImpl;",
      "import type { SlugTool } from '@acme/kit';\nexport let tool: SlugTool;",
      // No interface with it, at this entry point or at all.
      "import type { LoneImpl } from '@acme/kit';\nexport let tool: LoneImpl;",
      "import type { SlugToolImpl } from '@acme/kit/testing';\nexport let tool: SlugToolImpl;",
      "import type { SlugToolImpl } from 'old-kit';\nexport let tool: SlugToolImpl;",
      "import type { SlugToolImpl } from 'not-installed';\nexport let tool: SlugToolImpl;",
      "import type { SlugToolImpl } from './slug-tool.ts';\nexport let tool: SlugToolImpl;",
      // Unused: the business of another rule.
      "import { SlugToolImpl } from '@acme/kit';",
    ];
    tester.run('[cli-t1155] a class used as a type is imported as its interface', preferInterface, {
      valid: valid.map((code) => ({ code, filename })),
      invalid: [
        "import { SlugToolImpl } from '@acme/kit';\nexport let tool: SlugToolImpl;",
        "import type { SlugToolImpl } from '@acme/kit';\nexport let tools: SlugToolImpl[];",
        "import { SlugToolImpl as S } from '@acme/kit';\nexport function run(tool: S): void {}",
      ].map((code) => ({ code, filename, errors: [{ message }] })),
    });
  }
});
