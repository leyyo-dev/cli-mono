import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { cli, generate, generateKinds } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

const errorOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
};

const keyOf = (e: unknown): unknown => (e as DeveloperError).params['$code'];

/** A package with `src/index.ts` and, when `hasFqn`, `src/fqn.ts` of `com.acme.sales`. */
function makePackage(keywords: readonly string[] = ['x-be-component'], hasFqn = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-gen-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@acme/sales', version: '1.0.0', keywords, dependencies: {} }),
  );
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/index.ts'), "import './guard.ts';\n");
  if (hasFqn) {
    generate(dir, 'fqn', 'com.acme.sales');
  }
  return dir;
}

const read = (dir: string, file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');

describe('[4.1] generate', () => {
  it('[4.1.1] fqn writes src/fqn.ts and refuses a malformed prefix', () => {
    const dir = makePackage();
    expect(read(dir, 'src/fqn.ts')).toContain(
      "export const FQN = defineFqnScope('com.acme.sales');",
    );
    expect(keyOf(errorOf(() => generate(makePackage(undefined, false), 'fqn', 'Not Valid')))).toBe(
      'leyyo.core.fqn.invalid',
    );
  });

  it('[4.1.2] error: the class with its params, export, text and test', () => {
    const dir = makePackage();
    const result = generate(dir, 'error', 'order-locked', {
      flags: { parent: 'conflict', params: 'orderId:integer,lockedBy' },
    });
    expect(result.files.map((f) => path.relative(dir, f.file))).toEqual([
      'src/errors/order-locked.error.ts',
      'src/index.ts',
      'src/assets/i18n/en.json',
      'test/order-locked.error.test.ts',
    ]);
    const code = read(dir, 'src/errors/order-locked.error.ts');
    expect(code).toContain("import { ConflictError, ErrorDef } from '@leyyo/core';");
    expect(code).toContain("import { FQN } from '../fqn.ts';");
    expect(code).toContain("message: 'Order locked: {{orderId}}, {{lockedBy}}',");
    expect(code).toContain("fqn: FQN.of('OrderLockedError'),");
    expect(code).toContain('export class OrderLockedError extends ConflictError {');
    expect(code).toContain('constructor(orderId: number, lockedBy: string) {');
    expect(code).toContain('get lockedBy(): string {');
    expect(read(dir, 'src/index.ts')).toBe(
      "import './guard.ts';\n\nexport { OrderLockedError } from './errors/order-locked.error.ts';\n",
    );
    expect(JSON.parse(read(dir, 'src/assets/i18n/en.json'))).toEqual({
      'com.acme.sales.error': { OrderLockedError: 'Order locked: {{orderId}}, {{lockedBy}}' },
    });
    const test = read(dir, 'test/order-locked.error.test.ts');
    expect(test).toContain("import { OrderLockedError } from '@acme/sales';");
    expect(test).toContain("describe('[1.1] OrderLockedError', () => {");
    expect(test).toContain("const e = new OrderLockedError(1, 'x');");
  });

  it('[4.1.3] exports stay in path order and tests take the next free number', () => {
    const dir = makePackage();
    generate(dir, 'error', 'PaymentFailedError', { flags: { message: "Can't pay" } });
    generate(dir, 'config', 'Orders', {
      flags: {
        fields: 'baseUrl:text,timeoutMs:integer=3000,token:text?',
        secret: 'token',
        url: 'baseUrl',
      },
    });
    expect(
      read(dir, 'src/index.ts')
        .split('\n')
        .filter((l) => l.startsWith('export')),
    ).toEqual([
      "export { OrdersConfig } from './config/orders.config.ts';",
      "export { PaymentFailedError } from './errors/payment-failed.error.ts';",
    ]);
    expect(read(dir, 'src/errors/payment-failed.error.ts')).toContain("message: 'Can\\'t pay',");
    const config = read(dir, 'src/config/orders.config.ts');
    expect(config).toContain("@Config(FQN.of('OrdersConfig'), { prefix: 'ORDERS' })");
    expect(config).toContain('/** `ORDERS_TIMEOUT_MS`. */');
    expect(config).toContain("@Field('text') @Url() baseUrl!: string;");
    expect(config).toContain("@Field('integer') timeoutMs: number = 3000;");
    expect(config).toContain("@Field('text | undefined') @Secret() token?: string;");
    expect(read(dir, 'test/orders.config.test.ts')).toContain("describe('[2.1] OrdersConfig'");
  });

  it('[4.1.4] dto: fields, generics and the derived ones', () => {
    const dir = makePackage();
    generate(dir, 'dto', 'CreateUser', { flags: { fields: 'name:text,age:integer=18' } });
    generate(dir, 'dto', 'UpdateUserDto', { flags: { from: 'CreateUser', partial: 'true' } });
    generate(dir, 'dto', 'NameOnly', { flags: { from: 'create-user', pick: 'name,age' } });
    generate(dir, 'dto', 'Public', { flags: { from: 'CreateUserDto', omit: 'age' } });
    generate(dir, 'dto', 'Page', { flags: { generic: 'T', fields: 'items:T[]' } });
    expect(read(dir, 'src/create-user.dto.ts')).toContain("@Field('integer') age: number = 18;");
    const update = read(dir, 'src/update-user.dto.ts');
    expect(update).toContain("import { Dto, Fqn, PartialType } from '@leyyo/core';");
    expect(update).toContain("import { CreateUserDto } from './create-user.dto.ts';");
    expect(update).toContain('export class UpdateUserDto extends PartialType(CreateUserDto) {}');
    expect(read(dir, 'src/name-only.dto.ts')).toContain(
      "extends PickType(CreateUserDto, ['name', 'age']) {}",
    );
    expect(read(dir, 'src/public.dto.ts')).toContain("extends OmitType(CreateUserDto, ['age']) {}");
    const page = read(dir, 'src/page.dto.ts');
    expect(page).toContain("@Dto({ params: ['T'] })");
    expect(page).toContain('export class PageDto<T> {');
    expect(page).toContain("@Field('T[]') items!: T[];");
    expect(keyOf(errorOf(() => generate(dir, 'dto', 'X', { flags: { from: 'Missing' } })))).toBe(
      'leyyo.cli.generate.not-found',
    );
  });

  it('[4.1.5] validator: the definition, its text and a test with a probe', () => {
    const dir = makePackage();
    generate(dir, 'validator', 'is-even', { flags: { option: 'integer' } });
    const code = read(dir, 'src/validators/is-even.ts');
    expect(code).toContain('export const IsEven = defineValidator<number>({');
    expect(code).toContain("message: 'Must be even',");
    expect(JSON.parse(read(dir, 'src/assets/i18n/en.json'))).toEqual({
      'com.acme.sales.error': { IsEven: 'Must be even' },
    });
    expect(read(dir, 'test/is-even.test.ts')).toContain(
      "@Field('unknown') @IsEven(1) value: unknown;",
    );
  });

  it('[4.1.6] contract, controller and remote of one resource', () => {
    const dir = makePackage();
    const contract = generate(dir, 'contract', 'Order', { flags: { routes: 'list,one,remove' } });
    expect(contract.notes).toEqual([
      'add the dependency @leyyo/common-http: npm i @leyyo/common-http -w @acme/sales',
    ]);
    const api = read(dir, 'src/order.api.ts');
    expect(api).toContain("@HttpApi('/orders')");
    expect(api).toContain('list(input: OrderQuery): Promise<HttpList<OrderDto>> {');
    expect(api).toContain("@Get('/:orderId')");
    expect(api).toContain('/** Removes an order. */');
    expect(api).not.toContain('NewOrderDto');
    expect(read(dir, 'src/order.dto.ts')).toContain("@Field('text') id!: string;");
    expect(read(dir, 'src/index.ts')).toContain(
      "export { OrderApi, OrderIdDto, OrderQuery } from './order.api.ts';",
    );

    generate(dir, 'controller', 'OrderController');
    const controller = read(dir, 'src/order.controller.ts');
    expect(controller).toContain("import type { HttpList } from '@leyyo/common-http';");
    expect(controller).toContain("import type { OrderDto } from './order.dto.ts';");
    expect(controller).toContain('export class OrderController extends OrderApi {');
    expect(controller).toContain('override list(): Promise<HttpList<OrderDto>> {');
    expect(controller).toContain("'com.acme.sales.order.not-implemented'");

    generate(dir, 'remote', 'Order', { flags: { timeout: '3000' } });
    const remote = read(dir, 'src/order.remote.ts');
    expect(remote).toContain(
      '@Remote({ baseUrl: () => config.get(OrderRemoteConfig).baseUrl, timeoutMs: 3000 })',
    );
    expect(remote).toContain(
      "import { OrderRemoteConfig } from './config/order-remote.config.ts';",
    );
    expect(read(dir, 'src/config/order-remote.config.ts')).toContain("prefix: 'ORDER_REMOTE'");

    generate(dir, 'controller', 'Health', { flags: { path: '/health' } });
    expect(read(dir, 'src/health.controller.ts')).toContain("@Controller({ path: '/health' })");
    expect(keyOf(errorOf(() => generate(dir, 'remote', 'Invoice')))).toBe(
      'leyyo.cli.generate.not-found',
    );
  });

  it('[4.1.7] nothing is overwritten and a dry run writes nothing', () => {
    const dir = makePackage();
    generate(dir, 'error', 'Gone');
    const index = read(dir, 'src/index.ts');
    expect(keyOf(errorOf(() => generate(dir, 'error', 'GoneError')))).toBe(
      'leyyo.cli.generate.exists',
    );
    expect(read(dir, 'src/index.ts')).toBe(index);
    const result = generate(dir, 'dto', 'Order', { isDryRun: true });
    expect(result.files.length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(dir, 'src/order.dto.ts'))).toBe(false);
  });

  it('[4.1.8] an app imports in tests by path and exports nothing', () => {
    const dir = makePackage(['x-bare-app']);
    const result = generate(dir, 'error', 'Gone', { flags: { parent: 'gone' } });
    expect(result.files.map((f) => path.relative(dir, f.file))).not.toContain('src/index.ts');
    expect(read(dir, 'test/gone.error.test.ts')).toContain(
      "import { GoneError } from '../src/errors/gone.error.ts';",
    );
  });

  it('[4.1.9] wrong input fails with its key', () => {
    const plain = makePackage(undefined, false);
    expect(keyOf(errorOf(() => generate(plain, 'error', 'X')))).toBe('leyyo.cli.generate.no-fqn');
    const dir = makePackage();
    expect(keyOf(errorOf(() => generate(dir, 'widget', 'X')))).toBe(
      'leyyo.cli.generate.unknown-kind',
    );
    expect(keyOf(errorOf(() => generate(dir, 'error', ' ')))).toBe('leyyo.cli.generate.no-name');
    expect(keyOf(errorOf(() => generate(dir, 'error', 'X', { flags: { parent: 'nope' } })))).toBe(
      'leyyo.cli.generate.unknown-parent',
    );
    expect(keyOf(errorOf(() => generate(dir, 'dto', 'X', { flags: { fields: '1bad' } })))).toBe(
      'leyyo.cli.generate.invalid-field',
    );
    expect(
      keyOf(errorOf(() => generate(dir, 'contract', 'X', { flags: { routes: 'patch' } }))),
    ).toBe('leyyo.cli.generate.unknown-route');
  });

  it('[4.1.10] a monorepo root needs -w', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-gen-'));
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'mono', workspaces: ['workspaces/sales'] }),
    );
    const dir = path.join(root, 'workspaces/sales');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/sales' }));
    expect(keyOf(errorOf(() => generate(root, 'fqn', 'com.acme.sales')))).toBe(
      'leyyo.cli.generate.no-workspace',
    );
    expect(
      keyOf(errorOf(() => generate(root, 'fqn', 'x.y', { flags: { workspace: 'nope' } }))),
    ).toBe('leyyo.cli.generate.unknown-workspace');
    generate(root, 'fqn', 'com.acme.sales', { flags: { workspace: 'sales' } });
    expect(fs.existsSync(path.join(dir, 'src/fqn.ts'))).toBe(true);
  });

  it('[4.1.11] leyyo g reads the flags of the command line', async () => {
    const dir = makePackage();
    await cli.one(['g', 'error', 'Locked', '--parent', 'locked', '--params=id:integer'], dir);
    await cli.one(['generate', 'dto', 'Order', '--dry-run', '-w', 'ignored'], dir);
    await cli.one(['generate', 'help'], dir);
    expect(read(dir, 'src/errors/locked.error.ts')).toContain('extends LockedError');
    expect(fs.existsSync(path.join(dir, 'src/order.dto.ts'))).toBe(false);
    expect(Object.keys(generateKinds())).toEqual([
      'fqn',
      'error',
      'dto',
      'config',
      'validator',
      'contract',
      'controller',
      'remote',
    ]);
  });
});
