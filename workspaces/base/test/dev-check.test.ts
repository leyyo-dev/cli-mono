import fs from 'node:fs';
import path from 'node:path';
import { describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli } from '@leyyo/cli';
import { devCheck, type DevProblem } from '../src/local/dev-check.ts';

const TSCONFIG = JSON.stringify({
  compilerOptions: { strict: true, noEmit: true, types: [], target: 'ES2022', module: 'ESNext' },
  include: ['src'],
});

describe('the checks of the watch loop (nvl-1057)', () => {
  test('[cli-t1053] a syntax error of a saved file is found alone, with file, line and column; a good or missing file has none', () => {
    const dir = testKit.tempFolder({
      'src/bike.controller.ts': 'export const gears = [1, 2;\n',
      'src/good.ts': 'export const ok: number = 1;\n',
      'src/notes.md': '# not code [',
    }).path;
    const problems = devCheck.syntaxErrors(dir, [
      path.join(dir, 'src/bike.controller.ts'),
      path.join(dir, 'src/good.ts'),
      path.join(dir, 'src/notes.md'),
      path.join(dir, 'src/gone.ts'),
    ]);
    testMatch.same(problems, [
      { file: 'src/bike.controller.ts:1:27', message: "',' expected.", ts: 'TS1005' },
    ]);
  });

  test('[cli-t1054] the type watch reports a type error with its file, and an empty pass once it is fixed', async () => {
    const dir = testKit.tempFolder({
      'tsconfig.json': TSCONFIG,
      'src/bike.ts': "export const gears: number = 'three';\n",
    }).path;
    const passes: DevProblem[][] = [];
    const stop = devCheck.watchTypes(dir, (problems) => passes.push(problems));
    assert.ok(stop);
    onTestFinished(stop);
    await testTool.until(() => passes.length >= 1, { timeoutMs: 20_000 });
    testMatch.same(passes[0], [
      {
        file: 'src/bike.ts:1:14',
        message: "Type 'string' is not assignable to type 'number'.",
        ts: 'TS2322',
      },
    ]);
    fs.writeFileSync(path.join(dir, 'src/bike.ts'), 'export const gears: number = 3;\n');
    await testTool.until(() => passes.at(-1)?.length === 0, { timeoutMs: 20_000 });
    assert.equal(
      devCheck.watchTypes(testKit.tempFolder({}).path, () => undefined),
      undefined,
    );
  });

  test(
    '[cli-t1055] --watch --run keeps the running command when a change leaves a syntax error',
    { timeout: 30_000 },
    async () => {
      const dir = testKit.tempFolder({
        'package.json': JSON.stringify({ name: 'my-api', version: '0.1.0' }, null, 2),
        'src/namespace.ts':
          "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace();\n",
        // The command breaks a file and stays: a restart would stop it and start a second run.
        'run.cjs': `const fs = require('node:fs');
fs.appendFileSync('runs.txt', 'run\\n');
fs.writeFileSync('src/broken.ts', 'export const gears = [1, 2;\\n');
setTimeout(() => { fs.appendFileSync('runs.txt', 'kept\\n'); process.exit(0); }, 2000);
`,
      }).path;
      await cli.one(['gen', '--watch', '--run', 'node run.cjs', '--no-type-check'], dir);
      assert.equal(fs.readFileSync(path.join(dir, 'runs.txt'), 'utf8'), 'run\nkept\n');
    },
  );
});
