import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { readManifest } from '@leyyo/cli-manifest';

/** A package with these sources under `src`; `json` is added to its package.json. */
function makePackage(
  files: Readonly<Record<string, string>>,
  json: Readonly<Record<string, unknown>> = {},
): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({
      name: '@acme/kit',
      version: '1.0.0',
      keywords: ['x-be-component'],
      exports: { '.': './dist/index.js', './testing': './dist/testing/index.js' },
      ...json,
    }),
    ...Object.fromEntries(Object.entries(files).map(([file, text]) => [`src/${file}`, text])),
  }).path;
}

describe('the exports of a manifest', () => {
  test('[cli-t1156] tells the types of each entry point from its code, and a class from its interface', () => {
    const dir = makePackage({
      'order-status.ts':
        "// leyyo-define:literal\nconst ITEMS = ['open'] as const;\nexport type OrderStatus = (typeof ITEMS)[number];\nexport const OrderStatusItems: readonly OrderStatus[] = ITEMS;\n",
      'types.ts': 'export interface SlugTool { create(): string }\nexport type Options = object;\n',
      'slug-tool.ts':
        "import type { SlugTool } from './types.ts';\nexport class SlugToolImpl implements SlugTool { create(): string { return ''; } }\nexport const slugTool: SlugTool = new SlugToolImpl();\nexport class LoneImpl {}\n",
      'index.ts': [
        "export type { SlugTool } from './types.ts';",
        "export { SlugToolImpl, slugTool, LoneImpl } from './slug-tool.ts';",
        "export { type OrderStatus, OrderStatusItems } from './order-status.ts';",
        'export enum Level { Low }',
        'export function run(): void {}',
        'export const { a, b: [c] } = { a: 1, b: [2] };',
        '',
      ].join('\n'),
      'testing/index.ts': "export { slugTool as tool } from '../slug-tool.ts';\n",
      'hidden.ts': 'export const hidden = 1;\n',
    });
    testMatch.same(readManifest(dir).exports, {
      '@acme/kit': {
        typeOnly: ['OrderStatus', 'SlugTool'],
        runtime: [
          'Level',
          'LoneImpl',
          'OrderStatusItems',
          'SlugToolImpl',
          'a',
          'c',
          'run',
          'slugTool',
        ],
        interfaces: { SlugToolImpl: 'SlugTool' },
      },
      '@acme/kit/testing': { typeOnly: [], runtime: ['tool'] },
    });
  });

  test('[cli-t1157] follows imports, renames, defaults and export *, and guesses nothing of another package', () => {
    const dir = makePackage(
      {
        'a.ts':
          "export * from './b.ts';\nexport interface Both {}\nexport const Both = 1;\nexport default class {}\nexport const mine = 1;\n",
        // The two files export each other's names.
        'b.ts':
          "export * from './a.ts';\nexport interface Shape {}\nexport type mine = string;\nexport const value = 1;\n",
        'index.ts': [
          "import { value, type Shape } from './b.ts';",
          "import * as all from './a.ts';",
          "import { Foreign } from '@acme/other';",
          "import type { Kind } from '@acme/other';",
          'export { value as renamed, Shape, all, Foreign, Kind };',
          "export * from './a.ts';",
          "export * from '@acme/other';",
          "export { Other } from '@acme/other';",
          "export type { Named } from '@acme/other';",
          "export * as space from '@acme/other';",
          "export type * as types from './b.ts';",
          'export default value;',
          '',
        ].join('\n'),
      },
      { exports: './dist/index.js' },
    );
    testMatch.same(readManifest(dir).exports, {
      '@acme/kit': {
        typeOnly: ['Kind', 'Named', 'Shape', 'types'],
        runtime: ['Both', 'all', 'default', 'mine', 'renamed', 'space', 'value'],
      },
    });
  });

  test('[cli-t1158] an application without an entry point has none', () => {
    const dir = makePackage(
      { 'main.ts': 'export const started = true;\n' },
      { exports: undefined, keywords: ['x-bare-app'] },
    );
    assert.equal('exports' in readManifest(dir), false);
  });
});
