import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { doctor, newProject, type Shell } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

/** Runs nothing; every question fails, as outside a git repository. */
const quiet: Shell = {
  capture: () => {
    throw new RangeError('not a git repository');
  },
  run: () => undefined,
};

/** A controller class in a file of its own. */
function controller(name: string, route: string): string {
  return [
    "import { Output } from '@leyyo/core';",
    "import { Get } from '@leyyo/common-http';",
    "import { Controller } from '@leyyo/server';",
    '',
    `@Controller({ path: '${route}' })`,
    `export class ${name} {`,
    '  @Get()',
    "  @Output('string')",
    '  list(): string {',
    "    return 'ok';",
    '  }',
    '}',
    '',
  ].join('\n');
}

describe('doctor on controllers nothing loads (cli-709)', { timeout: 30_000 }, () => {
  test('[cli-t763] warns about a @Controller the entry never loads; an import, a barrel and a lazy import serve it', () => {
    const parent = testKit.tempFolder({}).path;
    const root = newProject(parent, 'sales', {
      shell: quiet,
      scope: '@leyyo',
      github: 'leyyo-dev',
      isGitInit: false,
      core: '^4.1.44',
    }).dir;
    const src = path.join(root, 'src');
    const main = path.join(src, 'main.ts');
    assert.ok(fs.existsSync(main));
    const write = (file: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
      fs.writeFileSync(path.join(src, file), text);
    };
    const unserved = () =>
      doctor(root).problems.filter((p) => p.rule === 'leyyo.cli.controller-unserved');
    testMatch.same(unserved(), []);
    write('orders/order.controller.ts', controller('OrderController', '/orders'));
    write('orders/index.ts', "export { OrderController } from './order.controller.ts';\n");
    write('bikes.controller.ts', controller('BikeController', '/bikes'));
    write('reports.controller.ts', controller('ReportController', '/reports'));
    // A type import loads nothing.
    write(
      'typed.ts',
      "import type { BikeController } from './bikes.controller.ts';\nexport type T = BikeController;\n",
    );
    const found = unserved();
    testMatch.same(found.map((p) => p.file).sort(), [
      'src/bikes.controller.ts:5',
      'src/orders/order.controller.ts:5',
      'src/reports.controller.ts:5',
    ]);
    assert.ok(found.every((p) => p.isWarning === true && !p.isFixable));
    assert.match(
      found.find((p) => p.file.startsWith('src/orders/'))?.message ?? '',
      /OrderController is a @Controller.*import '\.\/orders\/order\.controller\.ts';/,
    );
    // Through a barrel, a bare import and a lazy import.
    fs.appendFileSync(
      main,
      [
        '',
        "import './orders/index.ts';",
        "import './bikes.controller.ts';",
        "export const lazy = (): Promise<unknown> => import('./reports.controller.ts');",
        '',
      ].join('\n'),
    );
    testMatch.same(unserved(), []);
  });
});
