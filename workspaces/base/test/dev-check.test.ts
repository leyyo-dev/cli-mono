import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli } from '@leyyo/cli';
import { devCheck } from '../src/local/dev-check.ts';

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

  test(
    '[cli-t1054] the type check reports a type error with its file, an empty list once it is fixed, and a file added since',
    { timeout: 120_000 },
    () => {
      const dir = testKit.tempFolder({
        'tsconfig.json': TSCONFIG,
        'src/bike.ts': "export const gears: number = 'three';\n",
      }).path;
      const checker = devCheck.typeChecker(dir);
      assert.ok(checker);
      testMatch.same(checker.check(), [
        {
          file: 'src/bike.ts:1:14',
          message: "Type 'string' is not assignable to type 'number'.",
          ts: 'TS2322',
        },
      ]);
      fs.writeFileSync(path.join(dir, 'src/bike.ts'), 'export const gears: number = 3;\n');
      testMatch.same(checker.check(), []);
      // A file added since the last check is in the next.
      fs.writeFileSync(path.join(dir, 'src/wheel.ts'), "export const size: number = '28';\n");
      testMatch.same(
        checker.check().map((p) => p.file),
        ['src/wheel.ts:1:14'],
      );
      assert.equal(devCheck.typeChecker(testKit.tempFolder({}).path), undefined);
    },
  );

  test(
    '[cli-t1055] --watch --run keeps the running command when a change leaves a syntax error',
    { timeout: 30_000 },
    async () => {
      const dir = testKit.tempFolder({
        'package.json': JSON.stringify({ name: 'my-api', version: '0.1.0' }, null, 2),
        'src/leyyo/namespace.ts':
          "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace();\n",
        // The command breaks a file and stays: a restart would stop it and start a second run.
        'run.cjs': `const fs = require('node:fs');
fs.appendFileSync('runs.txt', 'run\\n');
fs.writeFileSync('src/broken.ts', 'export const gears = [1, 2;\\n');
setTimeout(() => { fs.appendFileSync('runs.txt', 'kept\\n'); process.exit(0); }, 2000);
`,
      }).path;
      await cli.one(['extract', '--watch', '--run', 'node run.cjs', '--no-type-check'], dir);
      assert.equal(fs.readFileSync(path.join(dir, 'runs.txt'), 'utf8'), 'run\nkept\n');
    },
  );

  test('[cli-t1164] a save inside a method or a function is told from one of a signature, a decorator, a field, a new or a removed file', () => {
    const controller = (body: string, rest = ''): string =>
      `@Controller()\nexport class BikeController {\n  gears = 3;\n  list(): string {\n    ${body}\n  }\n${rest}}\n`;
    const dir = testKit.tempFolder({
      'src/bike.controller.ts': controller("return 'one';"),
      'src/size.ts': 'export function size(): number {\n  return 1;\n}\n',
    }).path;
    const bodies = devCheck.bodies(dir);
    const save = (file: string, text: string): boolean => {
      const full = path.join(dir, 'src', file);
      fs.writeFileSync(full, text);
      return bodies.isOnlyBodies([full]);
    };
    testMatch.same(
      {
        body: save('bike.controller.ts', controller("return 'two';")),
        function: save('size.ts', 'export function size(): number {\n  return 2;\n}\n'),
        signature: save('size.ts', 'export function size(): string {\n  return 2;\n}\n'),
        method: save('bike.controller.ts', controller("return 'two';", '  count() {}\n')),
        // Compared with the last save, not with the first.
        again: save('bike.controller.ts', controller("return 'one';", '  count() {}\n')),
        field: save(
          'bike.controller.ts',
          controller("return 'one';", '  count() {}\n').replace('gears = 3', 'gears = 4'),
        ),
        new: save('new.ts', 'export {};\n'),
      },
      {
        body: true,
        function: true,
        signature: false,
        method: false,
        again: true,
        field: false,
        new: false,
      },
    );
    fs.rmSync(path.join(dir, 'src/size.ts'));
    assert.equal(bodies.isOnlyBodies([path.join(dir, 'src/size.ts')]), false);
  });
});
