import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { projectLint } from '@leyyo/build';

/** Stands in for ESLint: keeps the arguments of each run, says the first and ends as it is told. */
const ESLINT = `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync('runs.jsonl', JSON.stringify({ args, heap: process.execArgv }) + '\\n');
console.log('linted ' + args.join(' '));
if (args.includes('workspaces/w02')) process.exitCode = 1;
if (args.includes('workspaces/killed')) process.kill(process.pid, 'SIGKILL');
`;

interface Run {
  readonly args: readonly string[];
  readonly heap: readonly string[];
}

/** A project of these workspaces with the stand-in installed. */
function project(names: readonly string[], hasEslint = true): string {
  return fs.realpathSync(
    testKit.tempFolder({
      'package.json': JSON.stringify({
        name: 'acme-mono',
        workspaces: names.map((n) => `workspaces/${n}`),
      }),
      ...(hasEslint
        ? {
            'node_modules/eslint/package.json': JSON.stringify({
              name: 'eslint',
              bin: { eslint: './bin/eslint.js' },
            }),
            'node_modules/eslint/bin/eslint.js': ESLINT,
          }
        : {}),
    }).path,
  );
}

const names = (count: number): string[] =>
  Array.from({ length: count }, (_, i) => `w${String(i).padStart(2, '0')}`);

async function lint(
  root: string,
  isFix = false,
): Promise<{ readonly code: number; readonly text: string; readonly runs: readonly Run[] }> {
  let text = '';
  const out = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString();
      done();
    },
  });
  const code = await projectLint.run(root, { isFix, out });
  const file = path.join(root, 'runs.jsonl');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
  return { code, text, runs: lines.map((l) => JSON.parse(l) as Run) };
}

describe('leyyo-build lint', () => {
  test('[cli-t1149] a project of up to 16 workspaces is one ESLint over everything', async () => {
    const { code, text, runs } = await lint(project(names(16).filter((n) => n !== 'w02')), true);
    assert.equal(code, 0);
    assert.deepEqual(runs, [{ args: ['.', '--fix'], heap: ['--max-old-space-size=8192'] }]);
    assert.equal(text, 'linted . --fix\n');
  });

  test('[cli-t1150] a larger one is linted in parts, each workspace once, and its root alone', async () => {
    const all = names(40).map((n) => `workspaces/${n}`);
    const { code, text, runs } = await lint(project(names(40)));
    const root = runs.filter((r) => r.args[0] === '.');
    const parts = runs.filter((r) => r.args[0] !== '.');
    assert.equal(parts.length, 3);
    assert.deepEqual(parts.flatMap((r) => r.args.filter((a) => !a.startsWith('--'))).sort(), all);
    assert.ok(parts.every((r) => r.args.length <= 17));
    assert.deepEqual(
      root.map((r) => r.args),
      [['.', ...all.flatMap((f) => ['--ignore-pattern', `${f}/`])]],
    );
    // The errors of one part fail the whole, and the other parts still run.
    assert.equal(code, 1);
    assert.equal(text.match(/^linted /gm)?.length, 4);
  });

  test('[cli-t1151] a process that dies fails the lint and says the signal', async () => {
    const { code, text } = await lint(project([...names(16), 'killed']));
    assert.equal(code, 2);
    assert.match(text, /lint not finished: ended by SIGKILL/);
  });

  test('[cli-t1152] a project without ESLint is told to install it', async () => {
    const { code, text } = await lint(project(['a'], false));
    assert.equal(code, 2);
    assert.match(text, /eslint is not installed here\n {2}fix: npm install --save-dev eslint/);
  });
});
