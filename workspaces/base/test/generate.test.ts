import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli, generate, generateKinds } from '@leyyo/cli';
import { listOf, readManifest } from '@leyyo/cli-manifest';
import { inlineDecorators } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
});

const keyOf = (e: unknown): unknown => (e as DeveloperError).params['$code'];

/**
 * A package with `src/index.ts` and, when `hasFqn`, `src/leyyo/namespace.ts` of `velo.sales`; `deps`
 * are the other fields of its package.json (`dependencies`, ...).
 */
function makePackage(
  keywords: readonly string[] = ['x-be-component'],
  hasFqn = true,
  deps: Readonly<Record<string, Record<string, string>>> = {},
): string {
  const dir = testKit.tempFolder({}).path;
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@acme/sales', version: '1.0.0', keywords, dependencies: {}, ...deps }),
  );
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/index.ts'), "import './guard.ts';\n");
  if (hasFqn) {
    generate(dir, 'fqn', 'velo.sales');
  }
  return dir;
}

/** Writes a test whose title has a number, which makes the repository one that numbers its tests. */
function numberedTest(dir: string): void {
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'test/first.test.ts'), `test('[sales-t1] loads', () => {});\n`);
}

const read = (dir: string, file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');

describe('generate', () => {
  test('[cli-t160] fqn writes src/leyyo/namespace.ts and refuses a malformed prefix', () => {
    const dir = makePackage();
    assert.ok(
      read(dir, 'src/leyyo/namespace.ts').includes(
        "export const FQN = defineNamespace('velo.sales');",
      ),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(makePackage(undefined, false), 'fqn', 'Not Valid'))),
      'leyyo.core.fqn.invalid',
    );
  });

  test('[cli-t1072] a package with src/namespace.ts keeps it: the generated files import it, and fqn names it instead of writing a second one', () => {
    const dir = makePackage(undefined, false);
    fs.writeFileSync(
      path.join(dir, 'src/namespace.ts'),
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
    );
    generate(dir, 'service', 'pricing');
    assert.ok(
      read(dir, 'src/pricing.service.ts').includes("import { FQN } from './namespace.ts';"),
    );
    const refused = testTool.errorOf(() => generate(dir, 'fqn', 'velo.other')) as DeveloperError;
    assert.equal(refused.params['$code'], 'leyyo.cli.generate.exists');
    assert.match(String(refused.params['fix']), /in src\/namespace\.ts by hand/);
    assert.equal(fs.existsSync(path.join(dir, 'src/leyyo')), false);
  });

  test('[cli-t752] --dir stays inside src: .., an absolute path and a symbolic link out of it are refused', () => {
    const dir = makePackage();
    const ok = generate(dir, 'error', 'order-locked', { flags: { dir: 'orders/errors' } });
    assert.ok(
      ok.files.some((f) => f.file === path.join(dir, 'src/orders/errors/order-locked.error.ts')),
    );
    const outside = testKit.tempFolder({}).path;
    fs.symlinkSync(outside, path.join(dir, 'src/out'));
    for (const target of ['../../x', outside, 'out', 'out/deeper']) {
      assert.equal(
        keyOf(
          testTool.errorOf(() => generate(dir, 'error', 'order-gone', { flags: { dir: target } })),
        ),
        'leyyo.cli.generate.dir-outside',
        target,
      );
    }
    assert.equal(fs.readdirSync(outside).length, 0);
  });

  test('[cli-t161] error: the class with its params, export, text and test', () => {
    const dir = makePackage();
    const result = generate(dir, 'error', 'order-locked', {
      flags: { parent: 'conflict', params: 'orderId:integer,lockedBy' },
    });
    testMatch.same(
      result.files.map((f) => path.relative(dir, f.file)),
      [
        'src/errors/order-locked.error.ts',
        'src/index.ts',
        'src/assets/i18n/en.json',
        'test/order-locked.error.test.ts',
      ],
    );
    const code = read(dir, 'src/errors/order-locked.error.ts');
    assert.ok(code.includes("import { ConflictError, ErrorDef } from '@leyyo/core';"));
    assert.ok(code.includes("import { FQN } from '../leyyo/namespace.ts';"));
    assert.ok(
      code.includes("@ErrorDef(FQN, { message: 'Order locked: {{orderId}}, {{lockedBy}}' })"),
    );
    assert.ok(code.includes('export class OrderLockedError extends ConflictError {'));
    assert.ok(code.includes('constructor(orderId: number, lockedBy: string) {'));
    assert.ok(code.includes('get lockedBy(): string {'));
    assert.equal(
      read(dir, 'src/index.ts'),
      "import './guard.ts';\n\nexport { OrderLockedError } from './errors/order-locked.error.ts';\n",
    );
    testMatch.same(JSON.parse(read(dir, 'src/assets/i18n/en.json')), {
      'velo.sales.error': { OrderLockedError: 'Order locked: {{orderId}}, {{lockedBy}}' },
    });
    const test = read(dir, 'test/order-locked.error.test.ts');
    assert.ok(test.includes("import { OrderLockedError } from '@acme/sales';"));
    assert.ok(test.includes("describe('OrderLockedError', () => {"));
    // No test of the project has a number, so neither has the generated one (cli-1087).
    assert.match(test, /\n {2}test\('[^[]/);
    assert.ok(test.includes("const e = new OrderLockedError(1, 'x');"));
  });

  test('[cli-t162] exports stay in path order and tests take the next free number', () => {
    const dir = makePackage();
    // A repository that numbers its tests: the generated ones go on from its highest number.
    numberedTest(dir);
    generate(dir, 'error', 'PaymentFailedError', { flags: { message: "Can't pay" } });
    generate(dir, 'config', 'Orders', {
      flags: {
        fields: 'baseUrl:text,timeoutMs:integer=3000,token:text?',
        secret: 'token',
        url: 'baseUrl',
      },
    });
    testMatch.same(
      read(dir, 'src/index.ts')
        .split('\n')
        .filter((l) => l.startsWith('export')),
      [
        "export { OrdersConfig } from './config/orders.config.ts';",
        "export { PaymentFailedError } from './errors/payment-failed.error.ts';",
      ],
    );
    assert.ok(
      read(dir, 'src/errors/payment-failed.error.ts').includes("message: 'Can\\'t pay' })"),
    );
    const config = read(dir, 'src/config/orders.config.ts');
    assert.ok(config.includes("@Config(FQN, { prefix: 'ORDERS' })"));
    assert.ok(config.includes('/** `ORDERS_TIMEOUT_MS`. */'));
    assert.ok(config.includes("@Field('leyyo.core.PlainText')\n  @Url()\n  baseUrl!: string;"));
    assert.ok(config.includes("@Field('leyyo.core.Integer')\n  timeoutMs = 3000;"));
    assert.ok(
      config.includes("@Field('leyyo.core.PlainText | undefined')\n  @Secret()\n  token?: string;"),
    );
    const errorTest = read(dir, 'test/payment-failed.error.test.ts');
    const configTest = read(dir, 'test/orders.config.test.ts');
    assert.ok(configTest.includes("describe('OrdersConfig'"));
    // The config's ids follow the highest id of the tests written before.
    const numbers = (text: string): number[] =>
      [...text.matchAll(/test\('\[sales-t(\d+)\] /g)].map((m) => Number(m[1]));
    const before = Math.max(...numbers(errorTest));
    assert.equal(numbers(configTest)[0], before + 1);
  });

  test('[cli-t163] dto: fields, generics and the derived ones', () => {
    const dir = makePackage();
    generate(dir, 'dto', 'CreateUser', { flags: { fields: 'name:text,age:integer=18' } });
    generate(dir, 'dto', 'UpdateUserDto', { flags: { from: 'CreateUser', partial: 'true' } });
    generate(dir, 'dto', 'NameOnly', { flags: { from: 'create-user', pick: 'name,age' } });
    generate(dir, 'dto', 'Public', { flags: { from: 'CreateUserDto', omit: 'age' } });
    generate(dir, 'dto', 'Page', { flags: { generic: 'T', fields: 'items:T[]' } });
    assert.ok(
      read(dir, 'src/create-user.dto.ts').includes(
        // No annotation a literal already gives (no-inferrable-types, cli-33).
        "@Field('leyyo.core.Integer')\n  age = 18;",
      ),
    );
    const update = read(dir, 'src/update-user.dto.ts');
    assert.ok(update.includes("import { Dto, Fqn, PartialType } from '@leyyo/core';"));
    assert.ok(update.includes("import { CreateUserDto } from './create-user.dto.ts';"));
    assert.ok(update.includes('export class UpdateUserDto extends PartialType(CreateUserDto) {}'));
    assert.ok(
      read(dir, 'src/name-only.dto.ts').includes(
        "extends PickType(CreateUserDto, ['name', 'age']) {}",
      ),
    );
    assert.ok(
      read(dir, 'src/public.dto.ts').includes("extends OmitType(CreateUserDto, ['age']) {}"),
    );
    const page = read(dir, 'src/page.dto.ts');
    assert.ok(page.includes("@Dto({ params: ['T'] })"));
    assert.ok(page.includes('export class PageDto<T> {'));
    assert.ok(page.includes("@Field('T[]')\n  items!: T[];"));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'dto', 'X', { flags: { from: 'Missing' } }))),
      'leyyo.cli.generate.not-found',
    );
  });

  test('[cli-t676] every decorator of a generated class or member stands on its own line (cli-672)', () => {
    const dir = makePackage();
    generate(dir, 'config', 'Orders', {
      flags: {
        fields: 'baseUrl:text,timeoutMs:integer=3000,token:text?',
        secret: 'token',
        url: 'baseUrl',
      },
    });
    generate(dir, 'dto', 'Page', { flags: { generic: 'T', fields: 'items:T[],note:text?' } });
    generate(dir, 'validator', 'is-even', { flags: { option: 'integer' } });
    generate(dir, 'preset', 'Title', { flags: { parts: "Field('leyyo.core.PlainText'),Pii()" } });
    generate(dir, 'contract', 'Order', {
      flags: { routes: 'list,one,create,update,remove', fields: 'note:text?' },
    });
    generate(dir, 'controller', 'OrderController');
    generate(dir, 'remote', 'Order', { flags: { timeout: '3000' } });
    generate(dir, 'service', 'Price', { flags: { hooks: 'ready,shutdown' } });
    generate(dir, 'settings', 'Worker', { flags: { fields: 'batchSize:integer=500' } });
    generate(dir, 'listener', 'Order', {
      flags: { events: 'orders.order-created', dto: 'OrderCreated' },
    });
    generate(dir, 'resolver', 'OrderResolver');
    const files = ['src', 'test'].flatMap((folder) =>
      fs
        .readdirSync(path.join(dir, folder), { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ts'))
        .map((f) => path.join(folder, f)),
    );
    assert.ok(files.length > 20, String(files.length));
    for (const file of files) {
      testMatch.same(inlineDecorators(read(dir, file)), [], file);
    }
    // The layout itself: the decorators of a path field, one per line at the member's indentation.
    assert.ok(
      read(dir, 'src/order.api.ts').includes(
        "  @Path()\n  @Field('leyyo.core.PlainText')\n  orderId!: string;",
      ),
    );
  });

  test('[cli-t880] a remote extends remoteContract.of(<Name>Api) and asks for the @leyyo/http that has it', () => {
    const dir = makePackage();
    generate(dir, 'contract', 'Order', { flags: { routes: 'list,one' } });
    const made = generate(dir, 'remote', 'Order');
    const remote = read(dir, 'src/order.remote.ts');
    assert.ok(remote.includes("import { Remote, remoteContract } from '@leyyo/http';"), remote);
    assert.ok(remote.includes("import { OrderApi } from './order.api.ts';"), remote);
    assert.ok(
      remote.includes('export class OrderRemote extends remoteContract.of(OrderApi) {}'),
      remote,
    );
    assert.ok(!remote.includes('extends OrderApi'));
    assert.ok(
      made.notes.includes('add the dependency @leyyo/http: npm i @leyyo/http@^2.0.66'),
      made.notes.join('\n'),
    );
    // A range that accepts a version without remoteContract is raised; one that does not, a link
    // of a monorepo (*) and a specifier that is no version range are left as they are.
    const noteOf = (range: string, section = 'dependencies'): string[] => {
      const other = makePackage(['x-be-component'], true, { [section]: { '@leyyo/http': range } });
      generate(other, 'contract', 'Order', { flags: { routes: 'list' } });
      return generate(other, 'remote', 'Order').notes.filter((n) => n.includes('@leyyo/http@'));
    };
    for (const range of ['^2.0.52', '~2.0.0', '>=2', '2.0.65', '^2.0.66 || ^1.9.0']) {
      for (const section of ['dependencies', 'peerDependencies', 'devDependencies']) {
        testMatch.same(
          noteOf(range, section),
          [
            `raise the dependency @leyyo/http to ^2.0.66 (its range ${range} accepts versions without what the new code imports): npm i @leyyo/http@^2.0.66`,
          ],
          `${section} ${range}`,
        );
      }
    }
    for (const range of [
      '^2.0.66',
      '2.0.66',
      '~2.1.0',
      '>=2.0.70 <3',
      '^3.0.0',
      '*',
      'workspace:*',
    ]) {
      testMatch.same(noteOf(range), [], range);
    }
  });

  test('[cli-t164] validator: the definition, its text and a test with a probe', () => {
    const dir = makePackage();
    generate(dir, 'validator', 'is-even', { flags: { option: 'integer' } });
    const code = read(dir, 'src/validators/is-even.ts');
    assert.ok(code.includes('export const IsEven = defineValidator<number>({'));
    assert.ok(code.includes("message: 'Must be even',"));
    testMatch.same(JSON.parse(read(dir, 'src/assets/i18n/en.json')), {
      'velo.sales.error': { IsEven: 'Must be even' },
    });
    assert.ok(
      read(dir, 'test/is-even.test.ts').includes(
        "@Field('unknown')\n  @IsEven(1)\n  value: unknown;",
      ),
    );
  });

  test('[cli-t432] a contract gets its FQN, so lists and remotes name it; without a namespace it fails', () => {
    const dir = makePackage();
    generate(dir, 'contract', 'Order', { flags: { routes: 'one' } });
    const api = read(dir, 'src/order.api.ts');
    assert.ok(api.includes("@HttpApi('/orders')\n@Fqn(FQN)\nexport class OrderApi {"));
    assert.ok(api.includes("import { FQN } from './leyyo/namespace.ts';"));
    assert.ok(api.includes("import { Field, Fqn, Input, Output } from '@leyyo/core';"));
    const listing = listOf('contracts', [readManifest(dir)]);
    testMatch.same(
      listing?.rows.map((r) => r[(listing.columns as string[]).indexOf('fqn')]),
      ['velo.sales.OrderApi'],
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(makePackage(['x-be-component'], false), 'contract', 'Order'),
        ),
      ),
      'leyyo.cli.generate.no-fqn',
    );
  });

  test('[cli-t1077] the update of a contract is a PATCH of a partial DTO, as NestJS writes it (nvl-1029)', () => {
    const dir = makePackage();
    generate(dir, 'contract', 'Order', { flags: { routes: 'update' } });
    const api = read(dir, 'src/order.api.ts');
    assert.ok(api.includes("@Patch('/:orderId')\n  @Input(OrderPatchDto)"), api);
    assert.ok(api.includes('export class OrderPatchDto extends PartialType(NewOrderDto) {'), api);
    assert.ok(api.includes('PartialType'));
    assert.ok(!api.includes('@Put('));
    assert.ok(read(dir, 'src/index.ts').includes('OrderPatchDto'));
  });

  test('[cli-t165] contract, controller and remote of one resource', () => {
    const dir = makePackage();
    const contract = generate(dir, 'contract', 'Order', { flags: { routes: 'list,one,remove' } });
    testMatch.same(contract.notes, [
      'add the dependency @leyyo/common-http: npm i @leyyo/common-http',
    ]);
    const api = read(dir, 'src/order.api.ts');
    assert.ok(api.includes("@HttpApi('/orders')"));
    assert.ok(api.includes('list(input: OrderQuery): Promise<HttpList<OrderDto>> {'));
    assert.ok(api.includes("@Get('/:orderId')"));
    assert.ok(api.includes('/** Removes an order. */'));
    assert.ok(!api.includes('NewOrderDto'));
    assert.ok(
      read(dir, 'src/order.dto.ts').includes("@Field('leyyo.core.PlainText')\n  id!: string;"),
    );
    assert.ok(
      read(dir, 'src/index.ts').includes(
        "export { OrderApi, OrderIdDto, OrderQuery } from './order.api.ts';",
      ),
    );

    generate(dir, 'controller', 'OrderController');
    const controller = read(dir, 'src/order.controller.ts');
    assert.ok(controller.includes("import type { HttpList } from '@leyyo/common-http';"));
    assert.ok(controller.includes("import type { OrderDto } from './order.dto.ts';"));
    assert.ok(controller.includes('export class OrderController extends OrderApi {'));
    assert.ok(controller.includes('override list(): Promise<HttpList<OrderDto>> {'));
    assert.ok(controller.includes("'velo.sales.order.not-implemented'"));

    generate(dir, 'remote', 'Order', { flags: { timeout: '3000' } });
    const remote = read(dir, 'src/order.remote.ts');
    assert.ok(
      remote.includes(
        '@Remote({ baseUrl: () => config.get(OrderRemoteConfig).baseUrl, timeoutMs: 3000 })',
      ),
    );
    assert.ok(
      remote.includes("import { OrderRemoteConfig } from './config/order-remote.config.ts';"),
    );
    assert.ok(read(dir, 'src/config/order-remote.config.ts').includes("prefix: 'ORDER_REMOTE'"));

    generate(dir, 'controller', 'Health', { flags: { path: '/health' } });
    assert.ok(read(dir, 'src/health.controller.ts').includes("@Controller({ path: '/health' })"));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'remote', 'Invoice'))),
      'leyyo.cli.generate.not-found',
    );
  });

  test('[cli-t166] nothing is overwritten and a dry run writes nothing', () => {
    const dir = makePackage();
    generate(dir, 'error', 'Gone');
    const index = read(dir, 'src/index.ts');
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'error', 'GoneError'))),
      'leyyo.cli.generate.exists',
    );
    assert.equal(read(dir, 'src/index.ts'), index);
    const result = generate(dir, 'dto', 'Order', { isDryRun: true });
    assert.ok(result.files.length > 0);
    assert.equal(fs.existsSync(path.join(dir, 'src/order.dto.ts')), false);
  });

  test('[cli-t753] g fqn on a project with its prefix names that prefix and how to change it', () => {
    const dir = makePackage();
    const before = read(dir, 'src/leyyo/namespace.ts');
    const error = testTool.errorOf(() => generate(dir, 'fqn', 'velo.fleet'));
    assert.equal(keyOf(error), 'leyyo.cli.generate.exists');
    testMatch.like(error, {
      params: {
        hint: testMatch.text(/has its FQN prefix already \([a-z.]+\), in src\/leyyo\/namespace.ts/),
        fix: testMatch.text(/defineNamespace\('velo\.fleet'\)/),
      },
    });
    assert.equal(read(dir, 'src/leyyo/namespace.ts'), before);
  });

  test('[cli-t693] test ids come from the docs/ids.json of the org, which a dry run never moves', () => {
    // The counter in a repository of the org, one level down, so no other package of this file
    // finds it.
    const org = testKit.tempFolder({}).path;
    const counter = path.join(org, 'common-mono/docs/ids.json');
    fs.mkdirSync(path.dirname(counter), { recursive: true });
    fs.writeFileSync(counter, '{ "sales": 40 }\n');
    const dir = path.join(org, 'sales-mono');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: '@acme/sales', version: '1.0.0', keywords: ['x-be-component'] }),
    );
    fs.writeFileSync(path.join(dir, 'src/index.ts'), "import './guard.ts';\n");
    generate(dir, 'fqn', 'velo.sales');
    numberedTest(dir);
    const idsOf = (text: string): number[] =>
      [...text.matchAll(/'\[sales-t(\d+)\] /g)].map((m) => Number(m[1]));
    const testOf = (files: readonly { file: string; content: string }[]): string =>
      files.find((f) => f.file.endsWith('.test.ts'))?.content ?? '';
    const dry = generate(dir, 'error', 'Gone', { isDryRun: true });
    testMatch.same(idsOf(testOf(dry.files)), [2]);
    assert.equal(fs.readFileSync(counter, 'utf8'), '{ "sales": 40 }\n');
    const written = generate(dir, 'error', 'Gone');
    testMatch.same(idsOf(testOf(written.files)), [41]);
    testMatch.same(JSON.parse(fs.readFileSync(counter, 'utf8')), { sales: 41 });
    fs.rmSync(org, { recursive: true, force: true });
  });

  test('[cli-t167] an app imports in tests by path and exports nothing', () => {
    const dir = makePackage(['x-bare-app']);
    const result = generate(dir, 'error', 'Gone', { flags: { parent: 'gone' } });
    assert.ok(!result.files.map((f) => path.relative(dir, f.file)).includes('src/index.ts'));
    assert.ok(
      read(dir, 'test/gone.error.test.ts').includes(
        "import { GoneError } from '../src/errors/gone.error.ts';",
      ),
    );
  });

  test('[cli-t769] error and validator texts go to en.json only in a component or an app that uses the i18n packages', () => {
    const textsOf = (dir: string): unknown => {
      const file = path.join(dir, 'src/assets/i18n/en.json');
      return fs.existsSync(file) ? JSON.parse(read(dir, 'src/assets/i18n/en.json')) : undefined;
    };
    const written = {
      'velo.sales.error': { GoneError: 'Gone', IsEven: 'Must be even' },
    };
    const cases: readonly [Readonly<Record<string, Record<string, string>>>, unknown][] = [
      [{}, undefined],
      // A development dependency is not there when the service runs.
      [{ devDependencies: { '@leyyo/common-i18n': '^2.0.0' } }, undefined],
      [{ dependencies: { '@leyyo/i18nx': '^2.0.0' } }, undefined],
      [{ dependencies: { '@leyyo/common-i18n': '^2.0.0' } }, written],
      [{ peerDependencies: { '@leyyo/i18n-client': '^2.0.0' } }, written],
    ];
    for (const [deps, texts] of cases) {
      const dir = makePackage(['x-bare-app'], true, deps);
      const error = generate(dir, 'error', 'Gone');
      const validator = generate(dir, 'validator', 'is-even');
      testMatch.same(textsOf(dir), texts, JSON.stringify(deps));
      // The message stays in the code either way.
      assert.ok(
        read(dir, 'src/errors/gone.error.ts').includes("@ErrorDef(FQN, { message: 'Gone' })"),
      );
      const notes = [...error.notes, ...validator.notes].filter((n) =>
        n.includes('stays in the code'),
      );
      assert.equal(notes.length, texts === undefined ? 2 : 0, JSON.stringify(deps));
    }
    // A component keeps them without the i18n packages: the applications that use it read them.
    const component = makePackage(['x-js-component']);
    generate(component, 'error', 'Gone');
    testMatch.same(textsOf(component), { 'velo.sales.error': { GoneError: 'Gone' } });
  });

  test('[cli-t708] an app imports a generated controller in its entry, so it is served; without one a note says so', () => {
    const dir = makePackage(['x-bare-app']);
    fs.writeFileSync(
      path.join(dir, 'src/main.ts'),
      "import { app } from '@leyyo/app';\nimport './hello.controller.ts';\n\nawait app.start();\n",
    );
    const result = generate(dir, 'resource', 'Bike', {
      flags: { routes: 'list', 'no-remote': 'true' },
    });
    assert.equal(
      read(dir, 'src/main.ts'),
      "import { app } from '@leyyo/app';\nimport './hello.controller.ts';\nimport './bike.controller.ts';\n\nawait app.start();\n",
    );
    assert.ok(!result.notes.some((n) => n.includes('never served')));
    // Again: the entry is not changed twice.
    generate(dir, 'controller', 'Health', { flags: { path: '/health' } });
    assert.equal(read(dir, 'src/main.ts').match(/bike\.controller/g)?.length, 1);
    const bare = makePackage(['x-bare-app']);
    const notes = generate(bare, 'controller', 'Health', { flags: { path: '/health' } }).notes;
    assert.ok(
      notes.some((n) => n.includes('never served')),
      notes.join('\n'),
    );
  });

  test('[cli-t711] --public opens a generated controller with @Public(); without it a note says its routes are closed', () => {
    const dir = makePackage(['x-bare-app']);
    const open = generate(dir, 'controller', 'Health', {
      flags: { path: '/health', public: 'true' },
    });
    const text = read(dir, 'src/health.controller.ts');
    assert.ok(text.includes("import { Public } from '@leyyo/security';"), text);
    assert.ok(text.includes("@Controller({ path: '/health' })\n@Public()\n"), text);
    assert.ok(!open.notes.some((n) => n.includes('closed in production')));
    const closed = generate(dir, 'resource', 'Bike', {
      flags: { routes: 'list', 'no-remote': 'true' },
    });
    assert.ok(!read(dir, 'src/bike.controller.ts').includes('\n@Public()\n'));
    assert.ok(
      closed.notes.some((n) => n.includes('BikeController are closed in production')),
      closed.notes.join('\n'),
    );
  });

  test('[cli-t714] a controller without --public keeps a TODO line above its class; --public writes none', () => {
    const dir = makePackage(['x-bare-app']);
    const todo = '// TODO(leyyo): say who may call these routes: @Public() or a security rule\n';
    generate(dir, 'controller', 'Health', { flags: { path: '/health' } });
    const closed = read(dir, 'src/health.controller.ts');
    assert.ok(closed.includes(`${todo}/** The endpoints of \`/health\`. */\n`), closed);
    generate(dir, 'resource', 'Bike', { flags: { routes: 'list', 'no-remote': 'true' } });
    const served = read(dir, 'src/bike.controller.ts');
    assert.ok(served.includes(`${todo}/** Serves \`BikeApi\`. */\n`), served);
    generate(dir, 'controller', 'Status', { flags: { path: '/status', public: 'true' } });
    assert.ok(!read(dir, 'src/status.controller.ts').includes('TODO(leyyo)'));
  });

  test('[cli-t168] wrong input fails with its key', () => {
    const plain = makePackage(undefined, false);
    assert.equal(
      keyOf(testTool.errorOf(() => generate(plain, 'error', 'X'))),
      'leyyo.cli.generate.no-fqn',
    );
    const dir = makePackage();
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'widget', 'X'))),
      'leyyo.cli.generate.unknown-kind',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'error', ' '))),
      'leyyo.cli.generate.no-name',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'error', 'X', { flags: { parent: 'nope' } }))),
      'leyyo.cli.generate.unknown-parent',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'dto', 'X', { flags: { fields: '1bad' } }))),
      'leyyo.cli.generate.invalid-field',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'contract', 'X', { flags: { routes: 'patch' } }))),
      'leyyo.cli.generate.unknown-route',
    );
  });

  test('[cli-t169] a monorepo root needs -w', () => {
    const root = testKit.tempFolder({}).path;
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'mono', workspaces: ['workspaces/sales'] }),
    );
    const dir = path.join(root, 'workspaces/sales');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/sales' }));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(root, 'fqn', 'velo.sales'))),
      'leyyo.cli.generate.no-workspace',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(root, 'fqn', 'x.y', { flags: { workspace: 'nope' } }))),
      'leyyo.cli.generate.unknown-workspace',
    );
    generate(root, 'fqn', 'velo.sales', { flags: { workspace: 'sales' } });
    assert.equal(fs.existsSync(path.join(dir, 'src/leyyo/namespace.ts')), true);
  });

  test('[cli-t713] leyyo generate writes the type records of the new classes, so the check needs no leyyo extract', async () => {
    const dir = makePackage();
    await cli.one(['g', 'dto', 'Order', '--fields', 'total:integer'], dir);
    assert.ok(fs.existsSync(path.join(dir, 'src/order.dto.ts')));
    // What `npm run check` runs: nothing is out of date after the generate.
    await cli.one(['extract', '--check'], dir);
    assert.ok(fs.existsSync(path.join(dir, 'src/assets/leyyo/types.json')));
  });

  test('[cli-t170] leyyo generate reads the flags of the command line', async () => {
    const dir = makePackage();
    await cli.one(['g', 'error', 'Locked', '--parent', 'locked', '--params=id:integer'], dir);
    await cli.one(['generate', 'dto', 'Order', '--dry-run'], dir);
    await cli.one(['generate'], dir);
    assert.ok(read(dir, 'src/errors/locked.error.ts').includes('extends LockedError'));
    assert.equal(fs.existsSync(path.join(dir, 'src/order.dto.ts')), false);
    testMatch.same(Object.keys(generateKinds()), [
      'fqn',
      'error',
      'dto',
      'config',
      'validator',
      'literal',
      'asl',
      'enum',
      'type',
      'view',
      'group',
      'decorator',
      'pipe',
      'rule',
      'preset',
      'middleware',
      'service',
      'settings',
      'overrider',
      'unit',
      'command',
      'area',
      'provider',
      'contract',
      'controller',
      'remote',
      'resource',
      'listener',
      'producer',
      'subscriber',
      'publisher',
      'mqtt-subscriber',
      'mqtt-publisher',
      'worker',
      'dispatcher',
      'scheduler',
      'socket',
      'grpc',
      'grpc-api',
      'resolver',
      'graphql',
      'policy',
      'security-provider',
      'migration',
      'seed',
      'test',
      'workspace',
    ]);
  });

  test('[cli-t171] literal: its own file, the registration, the texts in value order and a test', () => {
    const dir = makePackage();
    generate(dir, 'literal', 'order-status', { flags: { values: 'draft,in-progress,closed' } });
    assert.equal(
      read(dir, 'src/order-status.ts'),
      [
        '// leyyo-define:literal',
        "const ITEMS = ['draft', 'in-progress', 'closed'] as const;",
        '/** Order status. */',
        'export type OrderStatus = (typeof ITEMS)[number];',
        '/** Every value of `OrderStatus`. */',
        'export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;',
        '',
      ].join('\n'),
    );
    assert.ok(
      read(dir, 'src/literals.ts').includes(
        "defineLiteral(OrderStatusItems, FQN.of('OrderStatus'));",
      ),
    );
    assert.equal(
      read(dir, 'src/index.ts'),
      [
        "import './guard.ts';",
        "import './literals.ts';",
        '',
        "export { type OrderStatus, OrderStatusItems } from './order-status.ts';",
        '',
      ].join('\n'),
    );
    const texts = JSON.parse(read(dir, 'src/assets/i18n/en.json')) as Record<string, object>;
    testMatch.same(Object.keys(texts['velo.sales.OrderStatus'] ?? {}), [
      'draft',
      'in-progress',
      'closed',
    ]);
    assert.ok(
      read(dir, 'test/order-status.test.ts').includes(
        "assert.equal(getFqn(OrderStatusItems), 'velo.sales.OrderStatus');",
      ),
    );
  });

  test('[cli-t1043] values of another form than kebab-case need a reason, written as a comment above them', () => {
    const dir = makePackage();
    const flags = { values: 'P1,in_review', reason: 'the codes\nof the ticket system' };
    const line = '// leyyo-define:value-form -- the codes of the ticket system';
    generate(dir, 'literal', 'TicketState', { flags });
    assert.ok(
      read(dir, 'src/ticket-state.ts').startsWith(
        [line, '// leyyo-define:literal', "const ITEMS = ['P1', 'in_review'] as const;"].join('\n'),
      ),
    );
    generate(dir, 'literal', 'TicketRank', { flags: { ...flags, 'no-type': 'true' } });
    assert.ok(read(dir, 'src/constants.ts').includes(`${line}\n// leyyo-define:literal\n`));
    generate(dir, 'enum', 'TicketKind', { flags });
    const code = read(dir, 'src/ticket-kind.ts');
    assert.ok(code.includes(`${line}\n/** Ticket kind. */\nexport enum TicketKind {`));
    assert.ok(code.includes("  InReview = 'in_review',"));
    // A reason for kebab-case values has nothing to explain.
    generate(dir, 'literal', 'Plain', { flags: { values: 'a,b', reason: 'x' } });
    assert.ok(!read(dir, 'src/plain.ts').includes('value-form'));
  });

  test('[cli-t1044] without a reason, or with characters no value may have, other forms are refused', () => {
    const dir = makePackage();
    for (const kind of ['literal', 'enum']) {
      for (const flags of [
        { values: 'P1' },
        { values: 'P1', reason: ' ' },
        { values: 'P1', reason: 'true' },
        { values: "it's", reason: 'why' },
      ]) {
        const error = testTool.errorOf(() => generate(dir, kind, 'State', { flags }));
        assert.equal(keyOf(error), 'leyyo.cli.generate.invalid-value', JSON.stringify(flags));
      }
    }
  });

  test('[cli-t172] literal --no-type: lists in src/constants.ts, one import and one export line', () => {
    const dir = makePackage();
    generate(dir, 'literal', 'Priority', { flags: { values: 'low,high', 'no-type': 'true' } });
    generate(dir, 'literal', 'Channel', { flags: { values: 'web,mobile', 'no-type': 'true' } });
    const constants = read(dir, 'src/constants.ts');
    assert.ok(constants.includes("export const PriorityItems = ['low', 'high'] as const;"));
    assert.equal(constants.split('// leyyo-define:literal').length, 3);
    assert.ok(
      read(dir, 'src/literals.ts').includes(
        "import { ChannelItems, PriorityItems } from './constants.ts';",
      ),
    );
    assert.ok(
      read(dir, 'src/index.ts').includes(
        "export { ChannelItems, PriorityItems } from './constants.ts';",
      ),
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'literal', 'Priority', { flags: { values: 'a', 'no-type': 'true' } }),
        ),
      ),
      'leyyo.cli.generate.exists',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'literal', 'Size', { flags: { values: 'Big' } }))),
      'leyyo.cli.generate.invalid-value',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'literal', 'Size'))),
      'leyyo.cli.generate.no-values',
    );
  });

  test('[cli-t173] literal in an app: the test loads literals.ts and a note asks for its import', () => {
    const dir = makePackage(['x-bare-app']);
    const result = generate(dir, 'literal', 'Mode', { flags: { values: 'on,off' } });
    testMatch.same(result.notes, [
      "import './literals.ts' once from the entry point of @acme/sales",
    ]);
    const test = read(dir, 'test/mode.test.ts');
    assert.ok(test.includes("import '../src/literals.ts';"));
    assert.ok(test.includes("import { ModeItems } from '../src/mode.ts';"));
    testMatch.same(generate(dir, 'literal', 'Kind', { flags: { values: 'a' } }).notes, []);
  });

  test('[cli-t174] asl: the interface and the rules of each field', () => {
    const dir = makePackage();
    generate(dir, 'asl', 'SalesCtx', {
      flags: {
        fields: 'tenantId,userId,locale:text=tr,roles:text[]',
        'set-once': 'tenantId,userId',
        pii: 'userId',
        propagate: 'locale',
      },
    });
    const code = read(dir, 'src/sales.ctx.ts');
    assert.ok(code.includes('export interface SalesCtx {'));
    assert.ok(code.includes('  roles: string[];'));
    assert.ok(
      code.includes("export const salesCtx = defineAslRules<SalesCtx>(FQN.of('SalesCtx'), {"),
    );
    assert.ok(code.includes("  tenantId: { type: 'leyyo.core.PlainText', setOnce: true },"));
    assert.ok(
      code.includes("  userId: { type: 'leyyo.core.PlainText', setOnce: true, pii: true },"),
    );
    assert.ok(
      code.includes(
        "  locale: { type: 'leyyo.core.PlainText', default: 'tr', propagate: true, maxLength: 64 },",
      ),
    );
    assert.ok(code.includes("  roles: 'leyyo.core.PlainText[]',"));
    assert.ok(
      read(dir, 'src/index.ts').includes(
        "export { salesCtx, type SalesCtx } from './sales.ctx.ts';",
      ),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'asl', 'Billing'))),
      'leyyo.cli.generate.no-fields',
    );
  });

  test('[cli-t175] enum, type, view and group', () => {
    const dir = makePackage();
    const result = generate(dir, 'enum', 'PaymentMethod', {
      flags: { values: 'credit-card,bank-transfer' },
    });
    assert.ok(result.notes[0]?.includes('lit.2.7'));
    const code = read(dir, 'src/payment-method.ts');
    assert.ok(code.includes("  CreditCard = 'credit-card',"));
    assert.ok(code.includes("defineEnum(PaymentMethod, FQN.of('PaymentMethod'));"));
    assert.ok(read(dir, 'src/assets/i18n/en.json').includes('"credit-card": "Credit card"'));
    generate(dir, 'type', 'Iban');
    assert.ok(read(dir, 'src/types/iban.ts').includes('export const ibanType: TypeDef = {'));
    generate(dir, 'view', 'UserView', { flags: { keys: 'public,admin', default: 'true' } });
    assert.ok(
      read(dir, 'src/user.view.ts').includes(
        "export const UserView = defineView(true, FQN.of('UserView'), 'public', 'admin');",
      ),
    );
    generate(dir, 'group', 'Step', { flags: { keys: 'create,update' } });
    assert.ok(
      read(dir, 'test/step.group.test.ts').includes("assert.equal(StepGroup.kind, 'group');"),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'view', 'X', { flags: { keys: 'A' } }))),
      'leyyo.cli.generate.invalid-value',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'enum', 'Y'))),
      'leyyo.cli.generate.invalid-value',
    );
  });

  test('[cli-t1064] a generated decorator with an option is typed by its targets: on a class it does not compile, on a method it does', async () => {
    const { default: ts } = await import('typescript');
    const dir = makePackage();
    generate(dir, 'decorator', 'Tag', {
      flags: { targets: 'method', option: 'leyyo.core.PlainText' },
    });
    fs.writeFileSync(
      path.join(dir, 'src/use.ts'),
      [
        "import { Tag } from './decorators/tag.ts';",
        "@Tag('x')",
        'export class OnClass {}',
        'export class OnMethod {',
        "  @Tag('y')",
        '  run(): void {}',
        '}',
        '',
      ].join('\n'),
    );
    const core = path.dirname(fileURLToPath(import.meta.resolve('@leyyo/core')));
    const program = ts.createProgram([path.join(dir, 'src/use.ts')], {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      types: [],
      paths: { '@leyyo/core': [path.join(core, 'index.d.ts')] },
    });
    const errors = ts
      .getPreEmitDiagnostics(program)
      .filter((d) => d.file?.fileName.startsWith(dir) === true)
      .map((d) => {
        const at = d.file?.getLineAndCharacterOfPosition(d.start ?? 0);
        return `${path.basename(d.file?.fileName ?? '')}:${String((at?.line ?? 0) + 1)} TS${String(d.code)}`;
      });
    assert.deepEqual(errors, ['use.ts:2 TS1238']);
  });

  test('[cli-t176] decorator, pipe, rule and preset', () => {
    const dir = makePackage();
    generate(dir, 'decorator', 'Tag', {
      flags: { targets: 'method,field', option: 'leyyo.core.PlainText', repeat: 'multiple' },
    });
    const tag = read(dir, 'src/decorators/tag.ts');
    assert.ok(
      tag.includes(
        "const tagDef = registry.define<string, 'method' | 'field'>({ fqn: FQN.of('Tag'), targets: ['method', 'field'], repeat: 'multiple' });",
      ),
    );
    assert.ok(
      tag.includes(
        'export const Tag = tagDef.factory((option: string) => tagDef.decorate(option));',
      ),
    );
    assert.ok(
      read(dir, 'test/tag.test.ts').includes(
        "assert.equal(stereotypes.of(registry.get(Tag))?.kind, 'decorator');",
      ),
    );
    generate(dir, 'pipe', 'Half', {
      flags: { mode: 'afterValidate', option: 'leyyo.core.Integer' },
    });
    assert.ok(read(dir, 'src/pipes/half.ts').includes('export const Half = definePipe<number>({'));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'pipe', 'P', { flags: { mode: 'later' } }))),
      'leyyo.cli.generate.invalid-value',
    );
    generate(dir, 'rule', 'Timestamped');
    assert.ok(
      read(dir, 'src/rules/timestamped.ts').includes('class TimestampedBase extends Base {}'),
    );
    generate(dir, 'preset', 'Title', { flags: { parts: "Field('leyyo.core.PlainText'),Pii()" } });
    const title = read(dir, 'src/presets/title.ts');
    assert.ok(title.includes("import { Field, Pii, Preset } from '@leyyo/core';"));
    assert.ok(title.includes("export const Title = Preset(Field('leyyo.core.PlainText'), Pii());"));
  });

  test('[cli-t177] middleware of each kind', () => {
    const dir = makePackage();
    generate(dir, 'middleware', 'Identify');
    assert.ok(read(dir, 'src/middleware/identify.ts').includes('callback: () => undefined,'));
    generate(dir, 'middleware', 'MustBeAdmin', {
      flags: { kind: 'check', contexts: 'http,event', failure: 'forbidden' },
    });
    const check = read(dir, 'src/middleware/must-be-admin.ts');
    assert.ok(check.includes("import { defineCheck, ForbiddenError } from '@leyyo/core';"));
    assert.ok(check.includes("contexts: ['http', 'event'],"));
    assert.ok(check.includes('failure: ForbiddenError,'));
    generate(dir, 'middleware', 'Trace', {
      flags: { kind: 'interceptor', option: 'leyyo.core.PlainText' },
    });
    assert.ok(
      read(dir, 'src/middleware/trace.ts').includes(
        'callback: (_ctx: HandlerContext, _options: string, call: () => Promise<unknown>) => call(),',
      ),
    );
    assert.ok(read(dir, 'test/trace.test.ts').includes(", 'interceptor');"));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'middleware', 'X', { flags: { kind: 'guard' } }))),
      'leyyo.cli.generate.invalid-value',
    );
  });

  test('[cli-t178] service, settings, overrider and unit', () => {
    const dir = makePackage();
    generate(dir, 'service', 'Price', { flags: { hooks: 'ready,shutdown' } });
    const service = read(dir, 'src/price.service.ts');
    assert.ok(
      service.includes("import { Fqn, Injectable, OnReady, OnShutdown } from '@leyyo/core';"),
    );
    assert.ok(service.includes('  @OnShutdown()\n  stop(): void {'));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'service', 'X', { flags: { hooks: 'never' } }))),
      'leyyo.cli.generate.invalid-value',
    );
    generate(dir, 'overrider', 'MyPriceService', { flags: { target: 'PriceService' } });
    const overrider = read(dir, 'src/my-price.service.ts');
    assert.ok(overrider.includes("import { PriceService } from './price.service.ts';"));
    assert.ok(overrider.includes('export class MyPriceService extends PriceService {}'));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'overrider', 'Z'))),
      'leyyo.cli.generate.no-target',
    );
    generate(dir, 'settings', 'Worker', { flags: { fields: 'batchSize:integer=500' } });
    assert.ok(
      read(dir, 'src/worker.settings.ts').includes('@Settings(FQN)\nexport class WorkerSettings'),
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'settings', 'S', { flags: { fields: 'size:integer' } }),
        ),
      ),
      'leyyo.cli.generate.no-default',
    );
    generate(dir, 'unit', 'Reports');
    assert.ok(
      read(dir, 'src/units/reports.unit.ts').includes(
        "export const reportsUnit = defineUnit(FQN.of('ReportsUnit'), {",
      ),
    );
  });

  test('[cli-t179] an area and a provider of it', () => {
    const dir = makePackage();
    generate(dir, 'area', 'Storage');
    const area = read(dir, 'src/storage.provider.ts');
    assert.ok(
      area.includes('export abstract class StorageProvider<N = unknown> extends Provider<N> {'),
    );
    assert.ok(
      area.includes(
        "provider.defineArea<StorageProvider>({ area: 'storage', base: StorageProvider });",
      ),
    );
    assert.ok(
      read(dir, 'test/storage.provider.test.ts').includes("provider.$testClear('storage');"),
    );
    generate(dir, 'provider', 'S3', { flags: { area: 'storage' } });
    const s3 = read(dir, 'src/s3-storage.provider.ts');
    assert.ok(
      s3.includes("import { StorageProvider, StorageSetup } from './storage.provider.ts';"),
    );
    assert.ok(s3.includes('export class S3StorageProvider extends StorageProvider<undefined> {'));
    assert.ok(s3.includes("super('s3', name);"));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'provider', 'Gcs'))),
      'leyyo.cli.generate.no-area',
    );
  });

  test('[cli-t180] resource and test', () => {
    const dir = makePackage();
    numberedTest(dir);
    generate(dir, 'resource', 'Invoice', { flags: { routes: 'one', 'no-remote': 'true' } });
    assert.equal(fs.existsSync(path.join(dir, 'src/invoice.api.ts')), true);
    assert.equal(fs.existsSync(path.join(dir, 'src/invoice.controller.ts')), true);
    assert.equal(fs.existsSync(path.join(dir, 'src/invoice.remote.ts')), false);
    generate(dir, 'test', 'order-flow', { flags: { cases: "lists the orders,can't add" } });
    const flow = read(dir, 'test/order-flow.test.ts');
    assert.ok(flow.includes("describe('order flow', () => {"));
    const [first, second] = [...flow.matchAll(/test\.todo\('\[sales-t(\d+)\] /g)].map((m) =>
      Number(m[1]),
    );
    assert.equal(second, (first ?? 0) + 1);
    assert.ok(flow.includes(`  test.todo('[sales-t${String(second)}] can\\'t add');`));
  });

  test('[cli-t181] workspace: set up like a sibling and listed in the root', () => {
    const root = testKit.tempFolder({}).path;
    const write = (file: string, data: unknown): void => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(
        path.join(root, file),
        typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`,
      );
    };
    write('package.json', { name: 'sales-mono', private: true, workspaces: ['workspaces/core'] });
    write('workspaces/core/package.json', {
      name: '@acme/sales',
      version: '1.2.3',
      keywords: ['typescript', 'x-be-component', 'x-mr-child'],
      repository: { type: 'git', url: 'x', directory: 'workspaces/core' },
      exports: { '.': { types: './dist/index.d.ts' }, './extra': {} },
      scripts: { test: 'vitest run' },
      dependencies: { axios: '1' },
      peerDependencies: { '@leyyo/core': '^4.1.44', other: '1' },
    });
    write('workspaces/core/tsconfig.json', '{ "extends": "../../tsconfig.base.json" }\n');
    generate(path.join(root, 'workspaces/core/src'), 'workspace', 'sales-types', {
      flags: { type: 'x-js-component' },
    });
    const json = JSON.parse(
      fs.readFileSync(path.join(root, 'workspaces/types/package.json'), 'utf8'),
    ) as Record<string, unknown>;
    testMatch.same(json, {
      name: '@acme/sales-types',
      description: 'Sales types',
      version: '1.2.3',
      keywords: ['typescript', 'x-js-component', 'x-mr-child'],
      repository: { type: 'git', url: 'x', directory: 'workspaces/types' },
      exports: { '.': { types: './dist/index.d.ts' } },
      scripts: { test: 'vitest run' },
    });
    assert.equal(read(root, 'workspaces/types/src/index.ts'), 'export {};\n');
    assert.ok(read(root, 'workspaces/types/tsconfig.json').includes('tsconfig.base.json'));
    testMatch.same(
      (JSON.parse(read(root, 'package.json')) as { workspaces: string[] }).workspaces,
      ['workspaces/core', 'workspaces/types'],
    );
    generate(root, 'workspace', 'sales-api', { flags: { type: 'x-bare-app' } });
    const app = JSON.parse(read(root, 'workspaces/api/package.json')) as Record<string, unknown>;
    assert.equal(app['private'], true);
    assert.equal(app['exports'], undefined);
    testMatch.same(app['peerDependencies'], {
      '@acme/sales-types': '*',
      '@leyyo/core': '^4.1.44',
    });
    assert.ok(
      read(root, 'workspaces/api/src/leyyo/guard.ts').includes(
        "packageGuard.register('@acme/sales-api', import.meta.url);",
      ),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(root, 'workspace', 'sales-api'))),
      'leyyo.cli.generate.exists',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(os.tmpdir(), 'workspace', 'x'))),
      'leyyo.cli.generate.no-monorepo',
    );
  });
  test('[cli-t764] policy: a policy of a record class that denies until its rule is written', () => {
    const dir = makePackage();
    generate(dir, 'dto', 'Invoice');
    const made = generate(dir, 'policy', 'InvoicePolicy', {
      flags: { record: 'InvoiceDto', actions: 'read, update' },
    });
    testMatch.same(made.notes, ['add the dependency @leyyo/security: npm i @leyyo/security']);
    const policy = read(dir, 'src/invoice.policy.ts');
    assert.ok(policy.includes("import { InvoiceDto } from './invoice.dto.ts';"));
    assert.ok(policy.includes('@Policy(InvoiceDto)\n@Fqn(FQN)\nexport class InvoicePolicy {'));
    assert.ok(policy.includes("  @Allow('read', 'update')\n"));
    assert.ok(policy.includes('allowed(_invoice: InvoiceDto, _subject: PolicySubject): boolean {'));
    assert.ok(policy.includes('    return false;'));
    assert.ok(
      read(dir, 'test/invoice.policy.test.ts').includes(
        "assert.equal(stereotypes.of(InvoicePolicy)?.kind, 'policy');",
      ),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'policy', 'Order'))),
      'leyyo.cli.generate.no-record',
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'policy', 'x', { flags: { record: 'NoDto' } }))),
      'leyyo.cli.generate.not-found',
    );
  });

  test('[cli-t767] migration, seed: the next step file of a connection, by the files already there', () => {
    const dir = makePackage();
    const first = generate(dir, 'migration', 'create-orders', { flags: { tech: 'postgres' } });
    const created = read(dir, 'src/assets/migrations/postgres/main/V001__create_orders.sql');
    assert.ok(created.startsWith('-- create orders: the migration 1 of this connection.\n'));
    assert.ok(first.notes[0]?.includes('must not have the version 1'));
    generate(dir, 'migration', 'AddTotalsMigration', { flags: { tech: 'postgres' } });
    read(dir, 'src/assets/migrations/postgres/main/V002__add_totals.sql');
    // Another connection and another extension count on their own.
    generate(dir, 'migration', 'events', {
      flags: { tech: 'cassandra', connection: 'audit', ext: 'cql' },
    });
    read(dir, 'src/assets/migrations/cassandra/audit/V001__events.cql');
    generate(dir, 'seed', 'demo-customers', { flags: { tech: 'postgres' } });
    const seeded = read(dir, 'src/assets/seeds/postgres/main/development/S001__demo_customers.sql');
    assert.ok(seeded.includes('the seed 1 of this connection'));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'migration', 'x'))),
      'leyyo.cli.generate.no-tech',
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'seed', 'x', { flags: { tech: 'postgres', environment: 'prod' } }),
        ),
      ),
      'leyyo.cli.generate.invalid-environment',
    );
  });

  test('[cli-t765] security-provider: a named subclass of the JWT or the plain provider that loads the permissions', () => {
    const dir = makePackage();
    const made = generate(dir, 'security-provider', 'Acme');
    testMatch.same(made.notes, [
      'add the dependency @leyyo/security: npm i @leyyo/security',
      'add the dependency @leyyo/security-jwt: npm i @leyyo/security-jwt',
    ]);
    const jwt = read(dir, 'src/acme-security.provider.ts');
    assert.ok(
      jwt.includes("import { JwtSecurityProvider, JwtSecuritySetup } from '@leyyo/security-jwt';"),
    );
    assert.ok(
      jwt.includes('@Fqn(FQN)\nexport class AcmeSecurityProvider extends JwtSecurityProvider {'),
    );
    assert.ok(
      jwt.includes(
        'static override create(name?: string): JwtSecuritySetup<AcmeSecurityProvider> {',
      ),
    );
    assert.ok(jwt.includes("new AcmeSecurityProvider(given, options, 'acme')"));
    assert.ok(jwt.includes('override loadPermissions(_ctx: HandlerContext): CallerGrants {'));
    assert.ok(
      read(dir, 'src/index.ts').includes(
        "export { AcmeSecurityProvider } from './acme-security.provider.ts';",
      ),
    );

    generate(dir, 'security-provider', 'BackOfficeSecurityProvider', { flags: { base: 'plain' } });
    const plain = read(dir, 'src/back-office-security.provider.ts');
    assert.ok(
      plain.includes('export class BackOfficeSecurityProvider extends PlainSecurityProvider {'),
    );
    assert.ok(plain.includes('new BackOfficeSecurityProvider(given, options.security)'));
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'security-provider', 'x', { flags: { base: 'oidc' } }),
        ),
      ),
      'leyyo.cli.generate.invalid-base',
    );
  });

  test('[cli-t182] resolver: one query, with the type of its fields when given', () => {
    const dir = makePackage();
    const plain = generate(dir, 'resolver', 'OrderResolver');
    testMatch.same(plain.notes, ['add the dependency @leyyo/graphql: npm i @leyyo/graphql']);
    const resolver = read(dir, 'src/order.resolver.ts');
    assert.ok(resolver.includes('@GraphqlResolver()'));
    assert.ok(resolver.includes('export class OrderResolver {'));
    assert.ok(resolver.includes('order(): Promise<string> {'));
    assert.ok(resolver.includes("'velo.sales.order.not-implemented'"));
    assert.ok(
      read(dir, 'src/index.ts').includes("export { OrderResolver } from './order.resolver.ts';"),
    );
    assert.ok(
      read(dir, 'test/order.resolver.test.ts').includes(
        "assert.equal(stereotypes.of(OrderResolver)?.kind, 'resolver');",
      ),
    );

    generate(dir, 'dto', 'Invoice');
    generate(dir, 'resolver', 'invoice', { flags: { type: 'InvoiceDto' } });
    const typed = read(dir, 'src/invoice.resolver.ts');
    assert.ok(typed.includes("import { InvoiceDto } from './invoice.dto.ts';"));
    assert.ok(typed.includes('@GraphqlResolver(InvoiceDto)'));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'resolver', 'x', { flags: { type: 'NoDto' } }))),
      'leyyo.cli.generate.not-found',
    );
  });

  test('[cli-t469] a dependency note names the workspace only inside a monorepo', () => {
    const root = testKit.tempFolder({}).path;
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'sales-mono', private: true, workspaces: ['workspaces/api'] }),
    );
    const dir = path.join(root, 'workspaces/api');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: '@acme/sales-api', version: '1.0.0', keywords: ['x-be-component'] }),
    );
    fs.writeFileSync(path.join(dir, 'src/index.ts'), "import './guard.ts';\n");
    generate(dir, 'fqn', 'velo.sales');
    const result = generate(dir, 'listener', 'Order', {
      flags: { events: 'orders.order-created' },
    });
    assert.ok(
      result.notes.includes(
        'add the dependency @leyyo/broker: npm i @leyyo/broker -w @acme/sales-api',
      ),
    );
  });

  test('[cli-t183] listener and producer of broker events', () => {
    const dir = makePackage();
    const result = generate(dir, 'listener', 'Order', {
      flags: {
        events: 'orders.order-created,orders.order-paid',
        dto: 'OrderCreated',
        purpose: 'billing',
      },
    });
    assert.ok(result.notes.includes('add the dependency @leyyo/broker: npm i @leyyo/broker'));
    const listener = read(dir, 'src/order.listener.ts');
    assert.ok(listener.includes("import { Listener, OnEvent } from '@leyyo/broker';"));
    assert.ok(listener.includes("import { OrderCreatedDto } from './order-created.dto.ts';"));
    assert.ok(
      listener.includes(
        "@Listener({ purpose: 'billing' })\n@Fqn(FQN)\nexport class OrderListener {",
      ),
    );
    assert.ok(listener.includes("import { DeveloperError, Fqn, Input } from '@leyyo/core';"));
    assert.ok(listener.includes("import { FQN } from './leyyo/namespace.ts';"));
    assert.ok(result.notes.some((n) => n.includes('leyyo.core.security.none')));
    assert.ok(
      listener.includes(
        "  @OnEvent('orders.order-paid')\n  @Input(OrderCreatedDto)\n  orderPaid(): Promise<void> {",
      ),
    );
    assert.ok(read(dir, 'test/order.listener.test.ts').includes(", 'listener');"));
    generate(dir, 'producer', 'Order', {
      flags: { events: 'orders.order-created', dto: 'OrderCreated', broker: 'main' },
    });
    const producer = read(dir, 'src/order.producer.ts');
    assert.ok(producer.includes("@Producer({ broker: 'main' })"));
    assert.ok(
      producer.includes(
        '  orderCreated(data: OrderCreatedDto, options?: ProduceOptions): Promise<void> {\n    return published(data, options);',
      ),
    );
    // An interface of src is checked by its FQN from types.json, and no DTO class is written.
    fs.writeFileSync(
      path.join(dir, 'src/bike-rented.ts'),
      'export interface BikeRented {\n  hours: number;\n}\n',
    );
    generate(dir, 'producer', 'Rental', {
      flags: { events: 'rentals.bike-rented', dto: 'BikeRented' },
    });
    const rental = read(dir, 'src/rental.producer.ts');
    assert.ok(rental.includes("import type { BikeRented } from './bike-rented.ts';"));
    assert.ok(rental.includes("  @Input('velo.sales.BikeRented')\n  bikeRented(data: BikeRented,"));
    assert.ok(!fs.existsSync(path.join(dir, 'src/bike-rented.dto.ts')));
    generate(dir, 'producer', 'Audit', { flags: { events: 'audit.entry-written' } });
    assert.ok(
      read(dir, 'src/audit.producer.ts').includes(
        'entryWritten(data: unknown, options?: ProduceOptions)',
      ),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'listener', 'X'))),
      'leyyo.cli.generate.no-events',
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'listener', 'Y', { flags: { events: 'OrderCreated' } }),
        ),
      ),
      'leyyo.cli.generate.invalid-value',
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'producer', 'Z', { flags: { events: 'orders.x.dlq' } }),
        ),
      ),
      'leyyo.cli.generate.invalid-value',
    );
  });

  test('[cli-t868] the names of a transport are refused with their rule and their fix; a listener may read a .dlq (cli-10)', () => {
    const dir = makePackage();
    const refused = (kind: string, flags: Readonly<Record<string, string>>): unknown =>
      (testTool.errorOf(() => generate(dir, kind, 'Refused', { flags })) as DeveloperError).params;
    testMatch.like(refused('producer', { events: 'orders.order-created.v1' }), {
      $code: 'leyyo.cli.generate.invalid-value',
      value: 'orders.order-created.v1',
      rule: 'nam.9.1',
      suggestion: 'orders.order-created',
      fix: testMatch.text(/dataVersion/),
    });
    testMatch.like(refused('producer', { events: 'orders.order-created.dlq' }), {
      rule: 'g:nam.9.4',
      fix: testMatch.text(/Publish to the topic itself \('orders\.order-created'\)/),
    });
    testMatch.like(refused('listener', { events: 'leyyo.orders.order-created' }), {
      rule: 'g:nam.9.1',
      suggestion: 'orders.order-created',
    });
    testMatch.like(
      refused('listener', {
        events: 'orders.order-created',
        purpose: 'billing-service.invoice-generator',
      }),
      { rule: 'g:nam.9.6', suggestion: 'invoice-generator', hint: testMatch.text(/driver/) },
    );
    // An MQTT topic is no topic of a broker, and a dotted topic none of MQTT.
    testMatch.like(refused('listener', { events: 'devices/telemetry' }), { rule: 'g:nam.9.1' });
    testMatch.like(refused('mqtt-publisher', { topics: 'devices.telemetry-read' }), {
      rule: 'nam.2.1',
      suggestion: 'devices/telemetry-read',
    });
    testMatch.like(
      refused('mqtt-subscriber', { topics: 'devices/+/telemetry', group: '$share/writers' }),
      { rule: 'nam.2.3' },
    );
    testMatch.like(refused('worker', { queues: 'Emails.SendWelcome' }), {
      rule: 'g:nam.9.1',
      suggestion: 'emails.send-welcome',
    });
    // Nothing was written by a refused run; the dead letters of a topic are read like a topic.
    const result = generate(dir, 'listener', 'DeadOrder', {
      flags: { events: 'orders.order-created.dlq', purpose: 'dead-orders' },
    });
    testMatch.same(
      result.files.map((f) => path.relative(dir, f.file)),
      ['src/dead-order.listener.ts', 'src/index.ts', 'test/dead-order.listener.test.ts'],
    );
    assert.ok(
      fs
        .readFileSync(path.join(dir, 'src/dead-order.listener.ts'), 'utf8')
        .includes("@OnEvent('orders.order-created.dlq')"),
    );
  });

  test('[cli-t184] scheduler, socket and grpc', () => {
    const dir = makePackage();
    generate(dir, 'scheduler', 'Invoice', { flags: { pattern: '0 3 * * *', 'on-start': 'true' } });
    const job = read(dir, 'src/invoice.scheduler.ts');
    assert.ok(job.includes("@Scheduler({ pattern: '0 3 * * *', shouldRunOnStart: true })"));
    assert.ok(job.includes('export class InvoiceScheduler extends BaseScheduler {'));
    assert.ok(job.includes('  override run(): Promise<SchedulerResult> {'));
    generate(dir, 'socket', 'Order', { flags: { messages: 'orders.create', connect: 'true' } });
    const socket = read(dir, 'src/order.socket.ts');
    assert.ok(
      socket.includes("import { OnConnect, OnMessage, WsController } from '@leyyo/websocket';"),
    );
    assert.ok(socket.includes("  @OnMessage('orders.create')\n  create(): Promise<unknown> {"));
    assert.ok(socket.includes('  @OnConnect()\n  connected(): Promise<void> {'));
    assert.ok(read(dir, 'test/order.socket.test.ts').includes(", 'ws-controller');"));
    generate(dir, 'socket', 'Empty');
    assert.ok(read(dir, 'src/empty.socket.ts').includes('export class EmptySocket {}'));
    const result = generate(dir, 'grpc', 'Order', {
      flags: { service: 'OrderService', from: 'gen/order_pb.ts', methods: 'getOrder' },
    });
    assert.ok(
      result.notes.includes(
        'gen/order_pb.ts is not in src yet; generate it from the .proto (leyyo proto)',
      ),
    );
    const grpc = read(dir, 'src/order.grpc.ts');
    assert.ok(grpc.includes("import { OrderService } from './gen/order_pb.ts';"));
    assert.ok(grpc.includes('@GrpcController(OrderService)\n@Fqn(FQN)\nexport class OrderGrpc {'));
    assert.ok(grpc.includes("  @GrpcMethod('getOrder')\n  getOrder(): Promise<unknown> {"));
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'grpc', 'X'))),
      'leyyo.cli.generate.no-service',
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'grpc', 'Y', {
            flags: { service: 'S', from: 'a.ts', methods: 'get-order' },
          }),
        ),
      ),
      'leyyo.cli.generate.invalid-value',
    );
  });

  test('[cli-t185] subscriber and publisher of pub/sub channels', () => {
    const dir = makePackage();
    const result = generate(dir, 'subscriber', 'LocalCache', {
      flags: { channels: 'caches.entry-changed,settings.*', dto: 'EntryChanged', pubsub: 'events' },
    });
    assert.ok(result.notes.includes('add the dependency @leyyo/pubsub: npm i @leyyo/pubsub'));
    const subscriber = read(dir, 'src/local-cache.subscriber.ts');
    assert.ok(subscriber.includes("import { OnChannel, Subscriber } from '@leyyo/pubsub';"));
    assert.ok(subscriber.includes("@Subscriber({ pubsub: 'events' })"));
    assert.ok(
      subscriber.includes(
        "  @OnChannel('settings.*')\n  @Input(EntryChangedDto)\n  settings(): Promise<void> {",
      ),
    );
    assert.ok(read(dir, 'test/local-cache.subscriber.test.ts').includes(", 'subscriber');"));
    generate(dir, 'publisher', 'LocalCache', { flags: { channels: 'caches.entry-changed' } });
    assert.ok(
      read(dir, 'src/local-cache.publisher.ts').includes(
        '  entryChanged(data: unknown, options?: EmitOptions): Promise<void> {\n    return emitted(data, options);',
      ),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'subscriber', 'X'))),
      'leyyo.cli.generate.no-channels',
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'publisher', 'Y', { flags: { channels: 'caches.*' } }),
        ),
      ),
      'leyyo.cli.generate.invalid-value',
    );
  });

  test('[cli-t186] subscriber and publisher of MQTT topics', () => {
    const dir = makePackage();
    const result = generate(dir, 'mqtt-subscriber', 'Telemetry', {
      flags: { topics: 'devices/+/telemetry,alerts/#', dto: 'Reading', qos: '1', mqtt: 'devices' },
    });
    assert.ok(result.notes.includes('add the dependency @leyyo/mqtt: npm i @leyyo/mqtt'));
    const subscriber = read(dir, 'src/telemetry.subscriber.ts');
    assert.ok(subscriber.includes("@MqttSubscriber({ mqtt: 'devices' })"));
    assert.ok(
      subscriber.includes(
        "  @OnTopic('devices/+/telemetry', { qos: 1 })\n  @Input(ReadingDto)\n  telemetry(): Promise<void> {",
      ),
    );
    assert.ok(subscriber.includes('  alerts(): Promise<void> {'));
    assert.ok(read(dir, 'test/telemetry.subscriber.test.ts').includes(", 'mqtt-subscriber');"));
    generate(dir, 'mqtt-publisher', 'Command', {
      flags: { topics: 'devices/{deviceId}/commands', retain: 'true' },
    });
    const publisher = read(dir, 'src/command.publisher.ts');
    assert.ok(publisher.includes("@PublishTopic('devices/{deviceId}/commands', { retain: true })"));
    assert.ok(
      publisher.includes(
        '  commands(data: unknown, options?: PublishTopicOptions): Promise<void> {\n    return publishedTopic(data, options);',
      ),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'mqtt-subscriber', 'X'))),
      'leyyo.cli.generate.no-topics',
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'mqtt-publisher', 'Y', { flags: { topics: 'devices/+/x' } }),
        ),
      ),
      'leyyo.cli.generate.invalid-value',
    );
  });

  test('[cli-t187] worker and dispatcher of queue jobs', () => {
    const dir = makePackage();
    const result = generate(dir, 'worker', 'WelcomeMail', {
      flags: {
        queues: 'emails.send-welcome',
        dto: 'SendWelcome',
        concurrency: '5',
        connection: 'jobs',
      },
    });
    assert.ok(result.notes.includes('add the dependency @leyyo/queue: npm i @leyyo/queue'));
    const worker = read(dir, 'src/welcome-mail.worker.ts');
    assert.ok(worker.includes("@Worker({ connection: 'jobs' })"));
    assert.ok(
      worker.includes(
        "  @OnJob('emails.send-welcome', { concurrency: 5 })\n  @Input(SendWelcomeDto)\n  sendWelcome(): Promise<void> {",
      ),
    );
    assert.ok(read(dir, 'test/welcome-mail.worker.test.ts').includes(", 'worker');"));
    generate(dir, 'dispatcher', 'Mail', { flags: { queues: 'emails.send-welcome' } });
    assert.ok(
      read(dir, 'src/mail.dispatcher.ts').includes(
        '  sendWelcome(data: unknown, options?: DispatchOptions): Promise<string> {\n    return enqueued(data, options);',
      ),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'worker', 'X'))),
      'leyyo.cli.generate.no-queues',
    );
    assert.equal(
      keyOf(
        testTool.errorOf(() => generate(dir, 'dispatcher', 'Y', { flags: { queues: 'emails' } })),
      ),
      'leyyo.cli.generate.invalid-value',
    );
  });

  test('[cli-t188] grpc-api: a code-first contract, its test writing the .proto; a grpc controller of it', () => {
    const dir = makePackage();
    const result = generate(dir, 'grpc-api', 'Order', {
      flags: { package: 'orders.v1', methods: 'getOrder,watchOrders:server' },
    });
    const api = read(dir, 'src/order.grpc-api.ts');
    assert.ok(
      api.includes("@GrpcApi('orders.v1.OrderService')\n@Fqn(FQN)\nexport class OrderGrpcApi {"),
    );
    assert.ok(api.includes('  @Rpc()\n  getOrder(input: unknown): Promise<unknown> {'));
    assert.ok(
      api.includes(
        "  @Rpc({ stream: 'server' })\n  watchOrders(input: unknown): AsyncIterable<unknown> {",
      ),
    );
    const test = read(dir, 'test/order.grpc-api.test.ts');
    assert.ok(test.includes('const files = grpcContract.files(OrderGrpcApi);'));
    assert.ok(test.includes('async () => {'));
    assert.ok(result.notes.join(' ').includes('npm run test:fix'));
    generate(dir, 'grpc', 'Order', { flags: { contract: 'OrderGrpcApi' } });
    const controller = read(dir, 'src/order.grpc.ts');
    assert.ok(controller.includes("import { OrderGrpcApi } from './order.grpc-api.ts';"));
    assert.ok(
      controller.includes(
        '@GrpcController(OrderGrpcApi)\n@Fqn(FQN)\nexport class OrderGrpc extends OrderGrpcApi {}',
      ),
    );
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'grpc-api', 'X'))),
      'leyyo.cli.generate.no-package',
    );
  });

  test('[cli-t189] proto init writes the buf files of a contracts package; proto runs buf', async () => {
    const dir = makePackage();
    const runs: string[] = [];
    const shell = {
      capture: (): string => '',
      run: (command: string, args: readonly string[]): void => {
        runs.push([command, ...args].join(' '));
      },
    };
    // Without buf.yaml (the wrong folder) and without buf, it says what to do instead of failing in npx.
    await assert.rejects(cli.one(['proto'], dir, shell), { message: /No buf\.yaml/ });
    await cli.one(['proto', 'init'], dir, shell);
    await assert.rejects(cli.one(['proto'], dir, shell), { message: /buf is not installed/ });
    for (const name of ['buf', 'protoc-gen-es']) {
      fs.mkdirSync(path.join(dir, 'node_modules', '@bufbuild', name), { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules', '@bufbuild', name, 'package.json'), '{}');
    }
    assert.ok(read(dir, 'buf.yaml').includes('COMMENT_SERVICE'));
    assert.ok(read(dir, 'buf.gen.yaml').includes('buf.build/community/pseudomuto-doc'));
    assert.equal(fs.existsSync(path.join(dir, 'proto')), true);
    await cli.one(['proto'], dir, shell);
    testMatch.same(runs, [
      'npx --no-install buf dep update',
      'npx --no-install buf generate',
      'npx --no-install buf lint',
    ]);
  });

  test('[cli-t190] grpc-api --from-proto: DTOs, literals and a contract bound to the generated service', () => {
    const dir = makePackage();
    const image = {
      file: [
        {
          name: 'shop/v1/order.proto',
          package: 'shop.v1',
          enumType: [
            {
              name: 'OrderStatus',
              value: [
                { name: 'ORDER_STATUS_UNSPECIFIED', number: 0 },
                { name: 'ORDER_STATUS_OPEN', number: 1 },
                { name: 'ORDER_STATUS_ON_HOLD', number: 2 },
              ],
            },
          ],
          messageType: [
            {
              name: 'GetOrderRequest',
              field: [{ name: 'order_id', jsonName: 'orderId', number: 1, type: 'TYPE_INT64' }],
            },
            {
              name: 'Line',
              field: [
                { name: 'sku', jsonName: 'sku', number: 1, type: 'TYPE_STRING' },
                { name: 'quantity', jsonName: 'quantity', number: 2, type: 'TYPE_UINT32' },
              ],
            },
            {
              name: 'Order',
              field: [
                { name: 'id', jsonName: 'id', number: 1, type: 'TYPE_INT64' },
                {
                  name: 'status',
                  jsonName: 'status',
                  number: 2,
                  type: 'TYPE_ENUM',
                  typeName: '.shop.v1.OrderStatus',
                },
                {
                  name: 'lines',
                  jsonName: 'lines',
                  number: 3,
                  label: 'LABEL_REPEATED',
                  type: 'TYPE_MESSAGE',
                  typeName: '.shop.v1.Line',
                },
                {
                  name: 'labels',
                  jsonName: 'labels',
                  number: 4,
                  label: 'LABEL_REPEATED',
                  type: 'TYPE_MESSAGE',
                  typeName: '.shop.v1.Order.LabelsEntry',
                },
                {
                  name: 'created_at',
                  jsonName: 'createdAt',
                  number: 5,
                  type: 'TYPE_MESSAGE',
                  typeName: '.google.protobuf.Timestamp',
                },
                { name: 'card', jsonName: 'card', number: 6, type: 'TYPE_STRING', oneofIndex: 0 },
                {
                  name: 'note',
                  jsonName: 'note',
                  number: 7,
                  type: 'TYPE_STRING',
                  proto3Optional: true,
                  oneofIndex: 1,
                },
              ],
              nestedType: [
                {
                  name: 'LabelsEntry',
                  options: { mapEntry: true },
                  field: [
                    { name: 'key', number: 1, type: 'TYPE_STRING' },
                    { name: 'value', number: 2, type: 'TYPE_STRING' },
                  ],
                },
              ],
            },
          ],
          service: [
            {
              name: 'OrderService',
              method: [
                {
                  name: 'GetOrder',
                  inputType: '.shop.v1.GetOrderRequest',
                  outputType: '.shop.v1.Order',
                },
                {
                  name: 'WatchLines',
                  inputType: '.shop.v1.GetOrderRequest',
                  outputType: '.shop.v1.Line',
                  serverStreaming: true,
                },
              ],
            },
          ],
        },
      ],
    };
    const asked: string[] = [];
    const shell = {
      capture: (command: string, args: readonly string[]): string => {
        asked.push([command, ...args].join(' '));
        return JSON.stringify(image);
      },
      run: (): void => undefined,
    };
    const result = generate(dir, 'grpc-api', 'Shop', {
      flags: {
        'from-proto': 'proto/shop/v1/order.proto',
        'service-from': 'gen/shop/v1/order_pb.ts',
      },
      shell,
    });
    testMatch.same(asked, ['npx buf build --path proto/shop/v1/order.proto -o -#format=json']);
    const api = read(dir, 'src/shop.grpc-api.ts');
    assert.ok(api.includes("import { OrderService } from './gen/shop/v1/order_pb.ts';"));
    assert.ok(api.includes("@GrpcApi('shop.v1.OrderService', { service: OrderService })"));
    assert.ok(
      api.includes(
        '  @Rpc()\n  @Input(GetOrderRequestDto)\n  @Output(OrderDto)\n  getOrder(input: GetOrderRequestDto): Promise<OrderDto> {',
      ),
    );
    assert.ok(api.includes("  @Rpc({ stream: 'server' })"));
    assert.ok(api.includes('  watchLines(input: GetOrderRequestDto): AsyncIterable<LineDto> {'));
    const order = read(dir, 'src/shop/order.dto.ts');
    assert.ok(order.includes("@Field('leyyo.core.Integer')\n  id!: number;"));
    assert.ok(order.includes("@Field('velo.sales.OrderStatus')\n  status!: OrderStatus;"));
    assert.ok(order.includes("@Field('List<velo.sales.LineDto>')\n  lines!: LineDto[];"));
    assert.ok(
      order.includes(
        "@Field('Map<leyyo.core.PlainText, leyyo.core.PlainText>')\n  labels!: Record<string, string>;",
      ),
    );
    assert.ok(order.includes("@Field('date')\n  createdAt!: Date;"));
    assert.ok(order.includes("@Field('leyyo.core.PlainText | undefined')\n  card?: string;"));
    assert.ok(order.includes("@Field('leyyo.core.PlainText | undefined')\n  note?: string;"));
    assert.ok(order.includes("import type { OrderStatus } from './order-status.ts';"));
    assert.ok(
      read(dir, 'src/shop/order-status.ts').includes("const ITEMS = ['open', 'on-hold'] as const;"),
    );
    // The entry message of a map gets no DTO of its own.
    assert.equal(fs.existsSync(path.join(dir, 'src/shop/order-labels-entry.dto.ts')), false);
    assert.ok(
      read(dir, 'test/shop.grpc-api.test.ts').includes(
        'assert.equal(grpcContract.viewOf(ShopGrpcApi).service, OrderService);',
      ),
    );
    assert.ok(result.notes.join(' ').includes('gen/shop/v1/order_pb.ts is not in src yet'));
  });

  test('[cli-t191] workspace: the role names the folder, the package is {name}-{role}', () => {
    const root = path.join(testKit.tempFolder({}).path, 'iam-mono');
    const write = (file: string, data: unknown): void => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), `${JSON.stringify(data, null, 2)}\n`);
    };
    write('package.json', {
      name: '@im/iam-mono',
      private: true,
      workspaces: ['workspaces/types'],
    });
    write('workspaces/types/package.json', {
      name: '@im/iam-types',
      version: '0.1.0',
      keywords: ['typescript', 'x-js-component', 'x-mr-child'],
    });
    write('workspaces/other/package.json', { peerDependencies: { '@leyyo/core': '^4.1.195' } });
    const rootJson = JSON.parse(read(root, 'package.json')) as { workspaces: string[] };
    write('package.json', { ...rootJson, workspaces: ['workspaces/types', 'workspaces/other'] });
    generate(root, 'workspace', 'contracts');
    const json = JSON.parse(read(root, 'workspaces/contracts/package.json')) as Record<
      string,
      unknown
    >;
    assert.equal(json['name'], '@im/iam-contracts');
    assert.equal(json['description'], 'Iam contracts');
    testMatch.same(json['keywords'], ['typescript', 'x-be-component', 'x-mr-child']);
    const deps = { '@im/iam-types': '*', '@leyyo/core': '^4.1.195' };
    testMatch.same(json['peerDependencies'], deps);
    testMatch.same(json['devDependencies'], deps);
    assert.ok(
      read(root, 'workspaces/contracts/src/leyyo/guard.ts').includes("'@im/iam-contracts'"),
    );
    generate(root, 'workspace', 'iam-service');
    const service = JSON.parse(read(root, 'workspaces/service/package.json')) as Record<
      string,
      unknown
    >;
    assert.equal(service['name'], '@im/iam-service');
    testMatch.same(service['keywords'], ['typescript', 'x-bare-app', 'x-mr-child']);
    assert.equal(service['private'], true);
  });

  test('[cli-t1073] workspace: its guard and its own namespace in src/leyyo/, the prefix of the monorepo and its role', () => {
    const makeMono = (scope: string, mono: string, baseFiles: Record<string, string>): string => {
      const root = path.join(testKit.tempFolder({}).path, `${mono}-mono`);
      const files: Record<string, string> = {
        'package.json': JSON.stringify({ name: mono, workspaces: ['workspaces/base'] }),
        'workspaces/base/package.json': JSON.stringify({
          name: `${scope}${mono}`,
          version: '1.0.0',
          keywords: ['x-be-component'],
        }),
        ...baseFiles,
      };
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
      }
      return root;
    };
    const prefixOf = (root: string, role: string): string | undefined =>
      /defineNamespace\('(.*)'\)/.exec(
        read(root, `workspaces/${role}/src/leyyo/namespace.ts`),
      )?.[1];
    const legacy = makeMono('@leyyo/', 'legacy', {});
    generate(legacy, 'workspace', 'ftp');
    assert.equal(prefixOf(legacy, 'ftp'), 'leyyo.legacy.ftp');
    assert.equal(read(legacy, 'workspaces/ftp/src/index.ts'), "import './leyyo/guard.ts';\n");
    assert.equal(fs.existsSync(path.join(legacy, 'workspaces/ftp/src/guard.ts')), false);
    // The kinds take the namespace as it is, and the types package has neither file.
    generate(path.join(legacy, 'workspaces/ftp'), 'config', 'LegacyFtp');
    generate(legacy, 'workspace', 'types');
    assert.equal(fs.existsSync(path.join(legacy, 'workspaces/types/src/leyyo')), false);
    // The base package wrote a prefix of its own, in either layout.
    const billing = makeMono('@acme/', 'billing', {
      'workspaces/base/src/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.billing');\n",
    });
    generate(billing, 'workspace', 'pay-pal');
    assert.equal(prefixOf(billing, 'pay-pal'), 'velo.billing.paypal');
    // A name of its own has its own prefix; one that gives no valid prefix is said.
    generate(billing, 'workspace', 'tools', { flags: { package: '@acme/toolbox' } });
    assert.equal(prefixOf(billing, 'tools'), 'acme.toolbox');
    const made = generate(billing, 'workspace', '2fa');
    assert.ok(made.notes.some((n) => n.includes('leyyo generate fqn <prefix> -w 2fa')));
    assert.equal(fs.existsSync(path.join(billing, 'workspaces/2fa/src/leyyo/namespace.ts')), false);
  });

  test('[cli-t192] a new export joins an export Prettier broke over lines, and goes after one', () => {
    const dir = makePackage();
    fs.writeFileSync(
      path.join(dir, 'src/index.ts'),
      [
        "import './guard.ts';",
        '',
        'export {',
        '  OrderLockedError,',
        '  type OrderLockedParams,',
        "} from './errors/order-locked.error.ts';",
        'export {',
        '  ZoneError,',
        "} from './zz.ts';",
        '',
      ].join('\n'),
    );
    generate(dir, 'error', 'order-locked', { flags: { parent: 'conflict' } });
    generate(dir, 'error', 'order-paid', { flags: { parent: 'conflict' } });
    assert.equal(
      read(dir, 'src/index.ts'),
      [
        "import './guard.ts';",
        '',
        "export { OrderLockedError, type OrderLockedParams } from './errors/order-locked.error.ts';",
        "export { OrderPaidError } from './errors/order-paid.error.ts';",
        'export {',
        '  ZoneError,',
        "} from './zz.ts';",
        '',
      ].join('\n'),
    );
  });

  test('[cli-t193] graphql --from: DTOs, literals, unions, resolvers, federation and the schema test of an SDL', () => {
    const dir = makePackage(['x-be-component'], false);
    generate(dir, 'fqn', 'velo.catalog');
    const named = (name: string): unknown => ({ kind: 'named', name });
    const nonNull = (of: unknown): unknown => ({ kind: 'non-null', of });
    const list = (of: unknown): unknown => ({ kind: 'list', of });
    const field = (name: string, type: unknown, extra: object = {}): unknown => ({
      name,
      type,
      args: [],
      directives: [],
      ...extra,
    });
    const arg = (name: string, type: unknown, extra: object = {}): unknown => ({
      name,
      type,
      hasDefault: false,
      directives: [],
      ...extra,
    });
    const type = (kind: string, name: string, extra: object = {}): unknown => ({
      kind,
      name,
      fields: [],
      interfaces: [],
      values: [],
      members: [],
      directives: [],
      ...extra,
    });
    const image = {
      types: [
        type('interface', 'Product', {
          fields: [field('id', nonNull(named('ID'))), field('name', nonNull(named('String')))],
        }),
        type('object', 'Bike', {
          description: 'A bike of the Velo catalog.',
          interfaces: ['Product'],
          directives: [{ name: 'key', args: { fields: 'id' } }],
          fields: [
            field('id', nonNull(named('ID'))),
            field('name', nonNull(named('String'))),
            field('category', nonNull(named('BikeCategory'))),
            field('weightKg', named('Float')),
            field('price', named('Money')),
            field('stock', nonNull(list(nonNull(named('StockLine')))), {
              args: [arg('limit', named('Int'), { hasDefault: true, default: 20 })],
            }),
          ],
        }),
        type('object', 'Part', {
          interfaces: ['Product'],
          fields: [field('id', nonNull(named('ID'))), field('name', nonNull(named('String')))],
        }),
        type('object', 'StockLine', {
          directives: [{ name: 'shareable', args: {} }],
          fields: [field('count', nonNull(named('Int')))],
        }),
        type('enum', 'BikeCategory', {
          values: [{ name: 'CITY' }, { name: 'E_BIKE' }, { name: 'cargoBike' }],
        }),
        type('union', 'SearchResult', { members: ['Bike', 'Part'] }),
        type('input', 'BikeFilter', {
          fields: [
            arg('category', named('BikeCategory')),
            arg('limit', named('Int'), { hasDefault: true, default: 10 }),
          ],
        }),
        type('object', 'Query', {
          fields: [
            field('bike', named('Bike'), { args: [arg('id', nonNull(named('ID')))] }),
            field('search', nonNull(list(nonNull(named('SearchResult'))))),
            field('bikes', nonNull(list(nonNull(named('Bike')))), {
              args: [arg('filter', named('BikeFilter'))],
            }),
          ],
        }),
        type('object', 'Mutation', {
          fields: [
            field('bike', nonNull(named('Bike')), { args: [arg('id', nonNull(named('ID')))] }),
          ],
        }),
      ],
      roots: {},
      scalars: [
        { name: 'ID', type: 'leyyo.core.PlainText | leyyo.core.Integer' },
        { name: 'String', type: 'string' },
        { name: 'Float', type: 'number' },
        { name: 'Int', type: 'leyyo.core.Integer' },
        { name: 'Money' },
      ],
    };
    const asked: string[][] = [];
    const shell = {
      capture: (command: string, args: readonly string[]): string => {
        asked.push([command, ...args]);
        return JSON.stringify(image);
      },
      run: (): void => undefined,
    };
    const result = generate(dir, 'graphql', 'Catalog', {
      flags: { from: 'schema.graphql' },
      shell,
    });
    // The SDL is read by a Node.js process of its own, with the project's graphql packages.
    assert.equal(asked[0]?.[0], 'node');
    assert.equal(asked[0].at(-1), 'schema.graphql');
    const bike = read(dir, 'src/catalog/bike.dto.ts');
    for (const line of [
      "import { GraphqlName } from '@leyyo/graphql';",
      "import { ProductDto } from './product.dto.ts';",
      "import type { BikeCategory } from './bike-category.ts';",
      '/** A bike of the Velo catalog. */',
      "@GraphqlName('Bike')",
      'export class BikeDto extends ProductDto {',
      "@Field('velo.catalog.BikeCategory')\n  category!: BikeCategory;",
      "@Field('number | undefined')\n  weightKg?: number;",
      '// TODO(leyyo-sdl): scalar Money has no format',
      "@Field('unknown | undefined')\n  price?: unknown;",
    ]) {
      assert.ok(bike.includes(line), line);
    }
    // Inherited fields stay in the interface; a field with arguments goes to the type's resolver.
    assert.equal(bike.includes('name!'), false);
    assert.equal(bike.includes('stock'), false);
    assert.ok(read(dir, 'src/catalog/product.dto.ts').includes('@GraphqlInterface()'));
    assert.ok(
      read(dir, 'src/catalog/stock-line.dto.ts').includes(
        "@Field('leyyo.core.Integer')\n  @Integer({ min: -2147483648, max: 2147483647 })\n  count!: number;",
      ),
    );
    assert.ok(read(dir, 'src/catalog/stock-line.dto.ts').includes('@GraphqlShareable()'));
    assert.ok(
      read(dir, 'src/catalog/bike-category.ts').includes(
        "const ITEMS = ['city', 'e-bike', 'cargo-bike'] as const;",
      ),
    );
    const filter = read(dir, 'src/catalog/bike-filter.dto.ts');
    assert.ok(filter.includes("@GraphqlName('BikeFilter')"));
    assert.ok(filter.includes('limit?: number = 10;'));
    const unions = read(dir, 'src/catalog/unions.ts');
    assert.ok(unions.includes("variants.define('__typename', undefined, {"));
    assert.ok(unions.includes("graphqlUnions.name('SearchResult', [BikeDto, PartDto]);"));
    const root = read(dir, 'src/catalog/catalog.resolver.ts');
    assert.ok(root.startsWith("import './unions.ts';"));
    assert.ok(
      root.includes(
        "  @Output('velo.catalog.BikeDto | undefined')\n  bike(input: QueryBikeArgsDto)",
      ),
    );
    assert.ok(root.includes("  @Output('List<velo.catalog.BikeDto | velo.catalog.PartDto>')"));
    // A mutation named like a query keeps its field name on another method.
    assert.ok(root.includes("  @GraphqlMutation('bike')"));
    assert.ok(root.includes('  bikeMutation(input: MutationBikeArgsDto): Promise<BikeDto> {'));
    const resolver = read(dir, 'src/catalog/bike.resolver.ts');
    assert.ok(resolver.includes('@GraphqlResolver(BikeDto)'));
    assert.ok(resolver.includes('  @GraphqlField()\n  @Input(BikeStockArgsDto)'));
    assert.ok(resolver.includes("  @GraphqlReference('id')\n  @Input(BikeKeyDto)"));
    assert.ok(read(dir, 'src/catalog/bike-stock-args.dto.ts').includes('limit?: number = 20;'));
    const test = read(dir, 'test/catalog.resolver.test.ts');
    assert.ok(test.includes("new URL('../schema.graphql', import.meta.url)"));
    assert.ok(
      test.includes('graphqlSdl.breakingChanges(sdl, schemaBuilder.build(resolverClasses()))'),
    );
    assert.ok(test.includes("import '../src/catalog/bike.resolver.ts';"));
    const notes = result.notes.join('\n');
    assert.ok(notes.includes('schema.graphql: scalar Money: no format names it'));
    assert.ok(
      notes.includes('schema.graphql: enum BikeCategory: cargoBike is no UPPER_SNAKE name'),
    );
    assert.ok(notes.includes('@leyyo/graphql-federation'));
  });

  test('[cli-t194] graphql without --from, or with an SDL the project cannot read, says what to do', () => {
    const dir = makePackage(['x-be-component'], false);
    generate(dir, 'fqn', 'velo.catalog');
    assert.equal(
      keyOf(testTool.errorOf(() => generate(dir, 'graphql', 'Catalog'))),
      'leyyo.cli.generate.no-sdl',
    );
    const shell = {
      capture: (): string => 'LEYYO_SDL_FAILED:missing graphql',
      run: (): void => undefined,
    };
    const error = testTool.errorOf(() =>
      generate(dir, 'graphql', 'Catalog', { flags: { from: 'schema.graphql' }, shell }),
    ) as DeveloperError;
    assert.equal(keyOf(error), 'leyyo.cli.generate.sdl-unreadable');
    assert.ok(String(error.params['fix']).includes('npm i @leyyo/graphql graphql'));
  });
});

describe('generate command', () => {
  test('[cli-t849] command: the options DTO, the @Command class in src/commands, its export, test and note', () => {
    const dir = makePackage(['x-bare-app']);
    const result = generate(dir, 'command', 'import-users', {
      flags: { fields: 'file:text,batchSize:integer=100,dryRun:boolean?', doc: 'Imports users.' },
    });
    const code = read(dir, 'src/commands/import-users.command.ts');
    assert.ok(
      code.startsWith(
        "import { Command, DeveloperError, Dto, Field, Fqn, type CommandHandler } from '@leyyo/core';\nimport { FQN } from '../leyyo/namespace.ts';\n",
      ),
      code,
    );
    assert.ok(
      code.includes(
        [
          '@Dto()',
          '@Fqn(FQN)',
          'export class ImportUsersOptions {',
          "  @Field('leyyo.core.PlainText')",
          '  file!: string;',
          "  @Field('leyyo.core.Integer')",
          '  batchSize = 100;',
          "  @Field('boolean | undefined')",
          '  dryRun?: boolean;',
          '}',
        ].join('\n'),
      ),
      code,
    );
    assert.ok(
      code.includes(
        [
          '/** Imports users: `node dist/main.js import-users --file <file>`. */',
          '@Command({',
          "  name: 'import-users',",
          "  description: 'Imports users',",
          '  options: ImportUsersOptions,',
          '})',
          '@Fqn(FQN)',
          'export class ImportUsersCommand implements CommandHandler<ImportUsersOptions> {',
        ].join('\n'),
      ),
      code,
    );
    assert.ok(code.includes("'velo.sales.import-users-command.not-implemented'"), code);
    assert.ok(
      read(dir, 'test/import-users.command.test.ts').includes(
        "assert.equal(stereotypes.of(ImportUsersCommand)?.kind, 'command');",
      ),
    );
    assert.ok(result.notes.some((n) => n.includes("import './commands/import-users.command.ts';")));
    // The manifest reads what the generator wrote: `leyyo list commands` shows it.
    testMatch.same(
      listOf('commands', [readManifest(dir)])?.rows.map((r) => r.slice(1, 5)),
      [
        [
          'import-users',
          'Imports users',
          '--file <leyyo.core.PlainText>, [--batch-size <leyyo.core.Integer>=100], [--dry-run]',
          'ImportUsersCommand',
        ],
      ],
    );
  });

  test('[cli-t850] command without --fields has no options DTO; the name drops a "command" suffix; a bad field is refused', () => {
    const dir = makePackage(['x-bare-app']);
    generate(dir, 'command', 'RebuildIndexCommand');
    const code = read(dir, 'src/commands/rebuild-index.command.ts');
    assert.ok(
      code.includes(
        [
          '/** Rebuild index: `node dist/main.js rebuild-index`. */',
          '@Command({',
          "  name: 'rebuild-index',",
          "  description: 'Rebuild index',",
          '})',
          '@Fqn(FQN)',
          'export class RebuildIndexCommand implements CommandHandler {',
        ].join('\n'),
      ),
      code,
    );
    assert.equal(code.includes('@Dto()'), false);
    assert.equal(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'command', 'sync', { flags: { fields: 'Bad Field' } }),
        ),
      ),
      'leyyo.cli.generate.invalid-field',
    );
    assert.equal(fs.existsSync(path.join(dir, 'src/commands/sync.command.ts')), false);
  });
});
