import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { cli, idCounter } from '@leyyo/cli';
import { testKit } from '@leyyo/test';

/** Writes files under a new temp folder; answers the folder. */
function org(files: Readonly<Record<string, string>>): string {
  const root = testKit.tempFolder({}).path;
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

describe('leyyo id', () => {
  test('[cli-t471] takes ids from the docs/ids.json of the org, at its root or in one of its repositories', async () => {
    const own = org({ 'docs/ids.json': '{}\n', 'iam-mono/package.json': '{}' });
    const file = idCounter.find(path.join(own, 'iam-mono'));
    assert.equal(file, path.join(own, 'docs', 'ids.json'));
    testMatch.same(idCounter.take(file, 'iam', 2, 't'), ['iam-t1', 'iam-t2']);
    testMatch.same(idCounter.take(file, 'iam', 1, ''), ['iam-3']);
    const kept = org({
      'common-mono/docs/ids.json': '{ "server": 4 }\n',
      'common-mono/package.json': '{}',
      'server-mono/package.json': '{}',
    });
    const inRepo = idCounter.find(path.join(kept, 'server-mono'));
    assert.equal(inRepo, path.join(kept, 'common-mono', 'docs', 'ids.json'));
    await cli.one(['id', 'server', '2', '--kind', 'u'], path.join(kept, 'server-mono'));
    testMatch.same(JSON.parse(fs.readFileSync(inRepo, 'utf8')), { server: 6 });
    for (const [project, count, kind] of [
      ['Iam', 1, 't'],
      ['iam', 0, 't'],
      ['iam', 1, 'x'],
    ] as const) {
      assert.throws(() => idCounter.take(file, project, count, kind), /Not a/);
    }
  });

  /** Split from the ids, so the org's own id check does not read the fixtures as real test ids. */
  const IAM = 'iam';

  test('[cli-t472] check finds ids above their counter, numbers used twice and use cases naming no test', () => {
    const root = org({
      'docs/ids.json': '{ "iam": 3 }\n',
      'docs/todo.md': '- [iam-1][low] Do a thing.\n',
      'iam-mono/docs/use-cases.md': '**iam-u2** iam-t3, iam-t9 — a use case\n',
      'iam-mono/test/a.test.ts': `test('[${IAM}-t3] works', () => {});\ntest('[${IAM}-t1] twice', () => {});\ntest('[${IAM}-t7] above', () => {});\n`,
    });
    const result = idCounter.check(path.join(root, 'docs', 'ids.json'));
    assert.equal(result.tests, 3);
    testMatch.same(
      result.problems.map((p) => p.replace(/^[^:]+:\d+: /, '')),
      testMatch.someOf([
        'number iam-1 is used twice (iam-t1, also iam-1 at docs/todo.md:1)',
        'iam-t7 is above the counter of iam (3)',
        'iam-t9 names no test',
      ]),
    );
    assert.equal(result.problems.length, 3);
  });
});
