import path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { vitestKit } from '@leyyo/test/vitest';
import { limitWarnings, runBuild } from '@leyyo/build';

/** A shared to-do list: hot and other items, with the package named in several forms. */
const TODO = `# To-do

## common

- [common-12][hot] Finish the docs of \`@acme/orders\`:
  - the refund sentence is not true yet.
- [common-13][mid] Rework \`@acme/orders\` later.
- [common-14][hot] Fix the client of \`@acme/orders-client\` and of acme/orders-mono.
- [common-15][hot] A defect of the payments:
  - found in leyyo/orders while testing the refunds.
- [common-16][hot] Nothing about it.

## orders

Ordered by size; \`@acme/orders\` is named in this paragraph, outside any item.

- [orders-3][hot] Close the stream of \`@acme/orders/testing\` on stop.
`;

/** A package `@acme/orders` with the given extra files. */
const packageWith = (files: Readonly<Record<string, string>> = {}): string =>
  vitestKit.tempFolder({
    'package.json': JSON.stringify({
      name: '@acme/orders',
      version: '1.0.0',
      keywords: ['x-be-component'],
    }),
    'src/leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.orders');\n",
    ...files,
  }).path;

const todoFile = (text = TODO): string =>
  path.join(vitestKit.tempFolder({ 'docs/todo.md': text }).path, 'docs/todo.md');

describe('hot to-do items without limits.md', () => {
  afterEach(async () => {
    await testResets.$testRun();
  });

  test('[cli-t646] finds the open hot items that name the package, scoped or by its full name, in their details too', () => {
    testMatch.same(limitWarnings.itemsOf(TODO, '@acme/orders'), ['common-12', 'orders-3']);
    testMatch.same(
      limitWarnings.itemsOf(
        TODO.replace('leyyo/orders while', 'acme/orders while'),
        '@acme/orders',
      ),
      ['common-12', 'common-15', 'orders-3'],
    );
    testMatch.same(limitWarnings.itemsOf(TODO, '@acme/orders-client'), ['common-14']);
  });

  test('[cli-t650] an unscoped package counts only in backticks', () => {
    const text = '- [common-1][hot] Fix `orders` now.\n- [common-2][hot] The orders are late.\n';
    testMatch.same(limitWarnings.itemsOf(text, 'orders'), ['common-1']);
  });

  test('[cli-t647] warns with the item ids while the package has no limits.md; limits.md or docs/limits.md silences it', () => {
    const file = todoFile();
    testMatch.same(limitWarnings.of(packageWith(), file), [
      testMatch.text(
        /^warning: open hot to-do items common-12, orders-3 of .+ name @acme\/orders, which has no limits\.md; /,
      ),
    ]);
    testMatch.same(limitWarnings.of(packageWith({ 'limits.md': '# Limits\n' }), file), []);
    testMatch.same(limitWarnings.of(packageWith({ 'docs/limits.md': '# Limits\n' }), file), []);
    testMatch.same(
      limitWarnings.of(packageWith(), todoFile('- [common-1][low] `@acme/orders`\n')),
      [],
    );
  });

  test('[cli-t648] without a to-do list the check is skipped; a list that does not exist is said once', () => {
    const dir = packageWith();
    testMatch.same(limitWarnings.of(dir, undefined), []);
    testMatch.same(limitWarnings.of(dir, ''), []);
    const missing = path.join(dir, 'no/todo.md');
    testMatch.same(limitWarnings.of(dir, missing), [
      `warning: LEYYO_BUILD_TODO_FILE names ${missing}, which does not exist; the check of hot to-do items against limits.md is skipped.`,
    ]);
  });

  test('[cli-t649] leyyo-build manifest prints the warning from LEYYO_BUILD_TODO_FILE, relative to its folder, and still succeeds', () => {
    const dir = packageWith();
    const file = todoFile();
    const run = (): string => {
      let text = '';
      const out = new Writable({
        write(chunk: Buffer, _encoding, done) {
          text += chunk.toString();
          done();
        },
      });
      assert.equal(runBuild(['manifest'], dir, out), 0);
      return text;
    };
    config.load({ sources: [testTool.source({})] });
    assert.equal(run().includes('open hot to-do'), false);
    config.load({
      sources: [testTool.source({ LEYYO_BUILD_TODO_FILE: path.relative(dir, file) }, 'env')],
    });
    assert.ok(
      run().includes(
        `warning: open hot to-do items common-12, orders-3 of ${file} name @acme/orders, which has no limits.md;`,
      ),
    );
  });
});
