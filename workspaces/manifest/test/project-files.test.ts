import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { projectFiles } from '@leyyo/cli-manifest';

describe('project files', () => {
  test('[cli-t1093] every project gets the same files, front-end packages without Node types', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@leyyo/sample-mono', workspaces: ['workspaces/*'] }),
      'workspaces/base/package.json': JSON.stringify({ keywords: ['x-be-component'] }),
      'workspaces/types/package.json': JSON.stringify({ keywords: ['x-js-component'] }),
      '.prettierrc.json': '{}\n',
    }).path;
    assert.ok(projectFiles.problems(dir).some((p) => p.file === '.prettierrc.json'));
    projectFiles.write(dir);
    testMatch.same(projectFiles.problems(dir), []);
    const read = (file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');
    assert.ok(read('tsconfig.base.json').includes('"@leyyo/sample-mono"'));
    assert.ok(!read('workspaces/base/tsconfig.json').includes('"types"'));
    assert.ok(read('workspaces/types/tsconfig.json').includes('"types": []'));
    fs.chmodSync(path.join(dir, '.githooks/pre-commit'), 0o644);
    testMatch.same(
      projectFiles.problems(dir).map((p) => p.file),
      ['.githooks/pre-commit'],
    );
  });

  test('[cli-t1094] a project outside the leyyo scope keeps its own files', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/shop-mono' }),
    }).path;
    testMatch.same(projectFiles.problems(dir), []);
  });
});
