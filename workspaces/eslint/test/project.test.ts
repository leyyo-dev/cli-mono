import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { projectConfig } from '../src/project.ts';

/** A project with the shared config; `files` are written into it. */
function makeProject(name: string, files: Readonly<Record<string, string>>): ESLint {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-')));
  for (const [file, text] of Object.entries({
    'package.json': JSON.stringify({ name }),
    ...files,
  })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: projectConfig(root),
  });
}

describe('projectConfig', () => {
  test('[cli-t1104] what .gitignore ignores is never linted; the rest is', async () => {
    const eslint = makeProject('@leyyo/bikes-mono', {
      '.gitignore': '# backups\n/_backup/\nold-copy/\n*.draft.ts\n!kept.draft.ts\n',
    });
    for (const [file, isIgnored] of [
      ['_backup/2026/a.ts', true],
      ['workspaces/base/old-copy/a.ts', true],
      ['workspaces/base/src/a.draft.ts', true],
      ['workspaces/base/dist/a.js', true],
      ['workspaces/base/src/kept.draft.ts', false],
      ['workspaces/base/src/a.ts', false],
      // Anchored at the root in `.gitignore`: a folder of that name elsewhere is linted.
      ['workspaces/base/src/_backup/a.ts', false],
    ] as const) {
      assert.equal(await eslint.isPathIgnored(file), isIgnored, file);
    }
  });

  test('[cli-t1105] a project without .gitignore is linted as before', async () => {
    const eslint = makeProject('@leyyo/bikes-mono', {});
    assert.equal(await eslint.isPathIgnored('workspaces/base/src/a.ts'), false);
    assert.equal(await eslint.isPathIgnored('workspaces/base/dist/a.js'), true);
  });

  test('[cli-t1106] only the tests of a leyyo project need a number in their title', async () => {
    const titlesOf = async (name: string): Promise<unknown> => {
      const config = (await makeProject(name, {}).calculateConfigForFile(
        'workspaces/base/test/a.test.ts',
      )) as { rules: Record<string, [number, { mustMatch: Record<string, unknown> }]> };
      return Object.keys(config.rules['vitest/valid-title']?.[1].mustMatch ?? {});
    };
    assert.deepEqual(await titlesOf('@leyyo/bikes-mono'), ['describe', 'it', 'test']);
    assert.deepEqual(await titlesOf('@acme/bikes-mono'), ['describe']);
  });
});
