import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { cli } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

/** A package with one DTO whose fields are given. */
function makePackage(fields: string): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/orders', version: '1.0.0' }, null, 2),
    'src/order.dto.ts': `import { Field } from '@leyyo/core';\nexport class OrderDto {\n${fields}\n}\n`,
  }).path;
}

describe('fill', () => {
  test(
    '[cli-t156] --check and --dry-run write nothing; fill writes the types',
    { timeout: 30_000 },
    async () => {
      const dir = makePackage('  @Field() totals!: Record<string, Array<number>>;');
      const file = path.join(dir, 'src/order.dto.ts');
      const before = fs.readFileSync(file, 'utf8');
      await assert.rejects(
        cli.one(['fill', '--check'], dir),
        testMatch.error({
          code: 'leyyo.cli.fill.open',
        }),
      );
      await cli.one(['fill', '--dry-run'], dir);
      assert.equal(fs.readFileSync(file, 'utf8'), before);
      await cli.one(['fill'], dir);
      assert.ok(
        fs.readFileSync(file, 'utf8').includes("@Field('Record<string, Array<number>>') totals"),
      );
      await cli.one(['fill', '--check'], dir);
    },
  );

  test('[cli-t157] a type it cannot write fails the command', async () => {
    const dir = makePackage('  @Field() run!: () => void;');
    await assert.rejects(cli.one(['fill'], dir), testMatch.error({ code: 'leyyo.cli.fill.open' }));
  });

  test(
    '[cli-t158] --check fails on a written type that does not fit; fill only warns',
    { timeout: 30_000 },
    async () => {
      const dir = makePackage("  @Field('text') total!: number;");
      await assert.rejects(
        cli.one(['fill', '--check'], dir),
        testMatch.error({ code: 'leyyo.cli.fill.open', params: { count: 0, mismatches: 1 } }),
      );
      await cli.one(['fill'], dir);
      await cli.one(['fill', '--update'], dir);
      assert.ok(
        fs
          .readFileSync(path.join(dir, 'src/order.dto.ts'), 'utf8')
          .includes("@Field('number') total"),
      );
      await cli.one(['fill', '--check'], dir);
    },
  );
});

describe('gen', () => {
  test('[cli-t159] --check fails until gen writes types.json; then it passes', async () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/orders', version: '1.0.0' }, null, 2),
      'src/order.dto.ts': `import { Fqn, Infer } from '@leyyo/core';
@Infer()
@Fqn('velo.orders.OrderDto')
export class OrderDto {
  total!: number;
}
`,
    }).path;
    await assert.rejects(
      cli.one(['extract', '--check'], dir),
      testMatch.error({ code: 'leyyo.cli.extract.open' }),
    );
    await cli.one(['extract', '--dry-run'], dir);
    assert.equal(fs.existsSync(path.join(dir, 'src/assets/leyyo/types.json')), false);
    await cli.one(['extract'], dir);
    const written = JSON.parse(
      fs.readFileSync(path.join(dir, 'src/assets/leyyo/types.json'), 'utf8'),
    ) as { types: Record<string, unknown> };
    testMatch.same(Object.keys(written.types), ['velo.orders.OrderDto']);
    await cli.one(['extract', '--check'], dir);
  });

  test('[cli-t426] --watch --run writes the types and the lock, runs the command, starts it again after a change and ends when it ends with 0', async () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: 'my-api', version: '0.1.0' }, null, 2),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace();\n",
      'src/hello.controller.ts': `import { Controller, Fqn, Get } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Controller()
@Fqn(FQN.of('HelloController'))
export class HelloController {
  @Get('/hello')
  hello(): string {
    return 'Hello';
  }
}
`,
      // The first run fails (as a server whose code is broken); the run after the change ends
      // with 0. Each run sees the types already written.
      'run.cjs': `const fs = require('node:fs');
if (!fs.existsSync('src/assets/leyyo/types.json')) process.exit(4);
fs.appendFileSync('runs.txt', 'run\\n');
if (!fs.existsSync('src/later.ts')) {
  fs.writeFileSync('src/later.ts', 'export const later = 1;\\n');
  process.exit(1);
}
`,
    }).path;
    await cli.one(['extract', '--watch', '--run', 'node run.cjs'], dir);
    assert.equal(fs.readFileSync(path.join(dir, 'runs.txt'), 'utf8'), 'run\nrun\n');
    const written = JSON.parse(
      fs.readFileSync(path.join(dir, 'src/assets/leyyo/types.json'), 'utf8'),
    ) as { handlers: Record<string, unknown> };
    testMatch.same(written.handlers, { 'myapi.HelloController.hello': { output: 'string' } });
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      leyyo?: unknown;
    };
    assert.deepEqual(json.leyyo, { namespace: { prefix: 'myapi', derivedFrom: 'my-api' } });
  });

  test(
    '[cli-t692] --watch writes its lazy module again on a change of src and never reacts to that write',
    { timeout: 30_000 },
    async () => {
      const job = (pattern: string): string => `import { Fqn, Lazy } from '@leyyo/core';
import { Scheduler } from '@leyyo/scheduler';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN.of('ReportScheduler'))
@Lazy()
@Scheduler({ pattern: '${pattern}' })
export class ReportScheduler {}
`;
      const dir = testKit.tempFolder({
        'package.json': JSON.stringify({ name: 'my-api', version: '0.1.0' }, null, 2),
        'src/leyyo/namespace.ts':
          "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace();\n",
        'src/report.scheduler.ts': job('0 3 * * *'),
        // The first run changes the job, so the watch writes a new lazy module; the second run
        // stays a while: a watch that reacted to its own module would start it a third time.
        'run.cjs': `const fs = require('node:fs');
fs.appendFileSync('runs.txt', 'run\\n');
if (fs.readFileSync('src/report.scheduler.ts', 'utf8').includes('0 3 * * *')) {
  fs.writeFileSync('src/report.scheduler.ts', ${JSON.stringify(job('0 4 * * *'))});
  process.exit(1);
}
setTimeout(() => process.exit(0), 1500);
`,
      }).path;
      await cli.one(['extract', '--watch', '--run', 'node run.cjs'], dir);
      assert.equal(fs.readFileSync(path.join(dir, 'runs.txt'), 'utf8'), 'run\nrun\n');
      assert.ok(
        fs.readFileSync(path.join(dir, 'src/leyyo/gen/lazy.ts'), 'utf8').includes('0 4 * * *'),
      );
    },
  );

  test('[cli-t474] --run states DEPLOY_ENV=development when neither the shell nor .env states the environment', async () => {
    const saved = { DEPLOY_ENV: process.env['DEPLOY_ENV'], NODE_ENV: process.env['NODE_ENV'] };
    onTestFinished(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          Reflect.deleteProperty(process.env, key);
        } else {
          process.env[key] = value;
        }
      }
    });
    Reflect.deleteProperty(process.env, 'DEPLOY_ENV');
    Reflect.deleteProperty(process.env, 'NODE_ENV');
    const files = {
      'package.json': JSON.stringify({ name: 'my-api', version: '0.1.0' }, null, 2),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace();\n",
      'run.cjs': "require('node:fs').writeFileSync('env.txt', String(process.env.DEPLOY_ENV));\n",
    };
    const bare = testKit.tempFolder(files).path;
    await cli.one(['extract', '--watch', '--run', 'node run.cjs'], bare);
    assert.equal(fs.readFileSync(path.join(bare, 'env.txt'), 'utf8'), 'development');
    const stated = testKit.tempFolder({ ...files, '.env': 'DEPLOY_ENV=staging\n' }).path;
    await cli.one(['extract', '--watch', '--run', 'node run.cjs'], stated);
    // The .env of the project is the developer's; the dev server reads it (--env-file).
    assert.equal(fs.readFileSync(path.join(stated, 'env.txt'), 'utf8'), 'undefined');
  });
});

describe('codemod', () => {
  test('[cli-t431] codemod formats runs by its name; an unknown codemod fails', async () => {
    const dir = makePackage("  @Field('integer') total!: number;");
    await cli.one(['codemod', 'formats', '--dry-run'], dir);
    assert.ok(
      fs.readFileSync(path.join(dir, 'src/order.dto.ts'), 'utf8').includes("@Field('integer')"),
    );
    await cli.one(['codemod', 'formats'], dir);
    assert.ok(
      fs
        .readFileSync(path.join(dir, 'src/order.dto.ts'), 'utf8')
        .includes("@Field('leyyo.core.Integer')"),
    );
    await assert.rejects(
      cli.one(['codemod', 'other'], dir),
      testMatch.error({ code: 'leyyo.cli.codemod.unknown', params: { codemod: 'other' } }),
    );
  });
});
