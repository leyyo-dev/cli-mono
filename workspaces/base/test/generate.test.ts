import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli, generate, generateKinds } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

const keyOf = (e: unknown): unknown => (e as DeveloperError).params['$code'];

/** A package with `src/index.ts` and, when `hasFqn`, `src/fqn.ts` of `com.acme.sales`. */
function makePackage(keywords: readonly string[] = ['x-be-component'], hasFqn = true): string {
  const dir = testKit.tempFolder({}).path;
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
    expect(
      keyOf(testTool.errorOf(() => generate(makePackage(undefined, false), 'fqn', 'Not Valid'))),
    ).toBe('leyyo.core.fqn.invalid');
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
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'dto', 'X', { flags: { from: 'Missing' } }))),
    ).toBe('leyyo.cli.generate.not-found');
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
    expect(keyOf(testTool.errorOf(() => generate(dir, 'remote', 'Invoice')))).toBe(
      'leyyo.cli.generate.not-found',
    );
  });

  it('[4.1.7] nothing is overwritten and a dry run writes nothing', () => {
    const dir = makePackage();
    generate(dir, 'error', 'Gone');
    const index = read(dir, 'src/index.ts');
    expect(keyOf(testTool.errorOf(() => generate(dir, 'error', 'GoneError')))).toBe(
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
    expect(keyOf(testTool.errorOf(() => generate(plain, 'error', 'X')))).toBe(
      'leyyo.cli.generate.no-fqn',
    );
    const dir = makePackage();
    expect(keyOf(testTool.errorOf(() => generate(dir, 'widget', 'X')))).toBe(
      'leyyo.cli.generate.unknown-kind',
    );
    expect(keyOf(testTool.errorOf(() => generate(dir, 'error', ' ')))).toBe(
      'leyyo.cli.generate.no-name',
    );
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'error', 'X', { flags: { parent: 'nope' } }))),
    ).toBe('leyyo.cli.generate.unknown-parent');
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'dto', 'X', { flags: { fields: '1bad' } }))),
    ).toBe('leyyo.cli.generate.invalid-field');
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'contract', 'X', { flags: { routes: 'patch' } }))),
    ).toBe('leyyo.cli.generate.unknown-route');
  });

  it('[4.1.10] a monorepo root needs -w', () => {
    const root = testKit.tempFolder({}).path;
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'mono', workspaces: ['workspaces/sales'] }),
    );
    const dir = path.join(root, 'workspaces/sales');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/sales' }));
    expect(keyOf(testTool.errorOf(() => generate(root, 'fqn', 'com.acme.sales')))).toBe(
      'leyyo.cli.generate.no-workspace',
    );
    expect(
      keyOf(testTool.errorOf(() => generate(root, 'fqn', 'x.y', { flags: { workspace: 'nope' } }))),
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
      'test',
      'workspace',
    ]);
  });

  it('[4.1.12] literal: its own file, the registration, the texts in value order and a test', () => {
    const dir = makePackage();
    generate(dir, 'literal', 'order-status', { flags: { values: 'draft,in-progress,closed' } });
    expect(read(dir, 'src/order-status.ts')).toBe(
      [
        '// samet-define:literal',
        "const ITEMS = ['draft', 'in-progress', 'closed'] as const;",
        '/** Order status. */',
        'export type OrderStatus = (typeof ITEMS)[number];',
        '/** Every value of `OrderStatus`. */',
        'export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;',
        '',
      ].join('\n'),
    );
    expect(read(dir, 'src/literals.ts')).toContain(
      "defineLiteral(OrderStatusItems, FQN.of('OrderStatus'));",
    );
    expect(read(dir, 'src/index.ts')).toBe(
      [
        "import './guard.ts';",
        "import './literals.ts';",
        '',
        "export { type OrderStatus, OrderStatusItems } from './order-status.ts';",
        '',
      ].join('\n'),
    );
    const texts = JSON.parse(read(dir, 'src/assets/i18n/en.json')) as Record<string, object>;
    expect(Object.keys(texts['com.acme.sales.OrderStatus'] ?? {})).toEqual([
      'draft',
      'in-progress',
      'closed',
    ]);
    expect(read(dir, 'test/order-status.test.ts')).toContain(
      "expect(getFqn(OrderStatusItems)).toBe('com.acme.sales.OrderStatus');",
    );
  });

  it('[4.1.13] literal --no-type: lists in src/constants.ts, one import and one export line', () => {
    const dir = makePackage();
    generate(dir, 'literal', 'Priority', { flags: { values: 'low,high', 'no-type': 'true' } });
    generate(dir, 'literal', 'Channel', { flags: { values: 'web,mobile', 'no-type': 'true' } });
    const constants = read(dir, 'src/constants.ts');
    expect(constants).toContain("export const PriorityItems = ['low', 'high'] as const;");
    expect(constants.split('// samet-define:literal')).toHaveLength(3);
    expect(read(dir, 'src/literals.ts')).toContain(
      "import { ChannelItems, PriorityItems } from './constants.ts';",
    );
    expect(read(dir, 'src/index.ts')).toContain(
      "export { ChannelItems, PriorityItems } from './constants.ts';",
    );
    expect(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'literal', 'Priority', { flags: { values: 'a', 'no-type': 'true' } }),
        ),
      ),
    ).toBe('leyyo.cli.generate.exists');
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'literal', 'Size', { flags: { values: 'Big' } }))),
    ).toBe('leyyo.cli.generate.invalid-value');
    expect(keyOf(testTool.errorOf(() => generate(dir, 'literal', 'Size')))).toBe(
      'leyyo.cli.generate.no-values',
    );
  });

  it('[4.1.14] literal in an app: the test loads literals.ts and a note asks for its import', () => {
    const dir = makePackage(['x-bare-app']);
    const result = generate(dir, 'literal', 'Mode', { flags: { values: 'on,off' } });
    expect(result.notes).toEqual([
      "import './literals.ts' once from the entry point of @acme/sales",
    ]);
    const test = read(dir, 'test/mode.test.ts');
    expect(test).toContain("import '../src/literals.ts';");
    expect(test).toContain("import { ModeItems } from '../src/mode.ts';");
    expect(generate(dir, 'literal', 'Kind', { flags: { values: 'a' } }).notes).toEqual([]);
  });

  it('[4.1.15] asl: the interface and the rules of each field', () => {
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
    expect(code).toContain('export interface SalesCtx {');
    expect(code).toContain('  roles: string[];');
    expect(code).toContain(
      "export const salesCtx = defineAslRules<SalesCtx>(FQN.of('SalesCtx'), {",
    );
    expect(code).toContain("  tenantId: { type: 'text', setOnce: true },");
    expect(code).toContain("  userId: { type: 'text', setOnce: true, pii: true },");
    expect(code).toContain("  locale: { type: 'text', default: 'tr', propagate: true },");
    expect(code).toContain("  roles: 'text[]',");
    expect(read(dir, 'src/index.ts')).toContain(
      "export { salesCtx, type SalesCtx } from './sales.ctx.ts';",
    );
    expect(keyOf(testTool.errorOf(() => generate(dir, 'asl', 'Billing')))).toBe(
      'leyyo.cli.generate.no-fields',
    );
  });

  it('[4.1.16] enum, type, view and group', () => {
    const dir = makePackage();
    const result = generate(dir, 'enum', 'PaymentMethod', {
      flags: { values: 'credit-card,bank-transfer' },
    });
    expect(result.notes[0]).toContain('lit.2.7');
    const code = read(dir, 'src/payment-method.ts');
    expect(code).toContain("  CreditCard = 'credit-card',");
    expect(code).toContain("defineEnum(PaymentMethod, FQN.of('PaymentMethod'));");
    expect(read(dir, 'src/assets/i18n/en.json')).toContain('"credit-card": "Credit card"');
    generate(dir, 'type', 'Iban');
    expect(read(dir, 'src/types/iban.ts')).toContain('export const ibanType: TypeDef = {');
    generate(dir, 'view', 'UserView', { flags: { keys: 'public,admin', default: 'true' } });
    expect(read(dir, 'src/user.view.ts')).toContain(
      "export const UserView = defineView(true, FQN.of('UserView'), 'public', 'admin');",
    );
    generate(dir, 'group', 'Step', { flags: { keys: 'create,update' } });
    expect(read(dir, 'test/step.group.test.ts')).toContain("expect(StepGroup.kind).toBe('group');");
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'view', 'X', { flags: { keys: 'A' } }))),
    ).toBe('leyyo.cli.generate.invalid-value');
    expect(keyOf(testTool.errorOf(() => generate(dir, 'enum', 'Y')))).toBe(
      'leyyo.cli.generate.invalid-value',
    );
  });

  it('[4.1.17] decorator, pipe, rule and preset', () => {
    const dir = makePackage();
    generate(dir, 'decorator', 'Tag', {
      flags: { targets: 'method,field', option: 'text', repeat: 'multiple' },
    });
    const tag = read(dir, 'src/decorators/tag.ts');
    expect(tag).toContain(
      "const tagDef = registry.define<string>({ fqn: FQN.of('Tag'), targets: ['method', 'field'], repeat: 'multiple' });",
    );
    expect(tag).toContain(
      'export const Tag = tagDef.factory((option: string) => tagDef.decorate(option));',
    );
    expect(read(dir, 'test/tag.test.ts')).toContain(
      "expect(stereotypes.of(registry.get(Tag))?.kind).toBe('decorator');",
    );
    generate(dir, 'pipe', 'Half', { flags: { mode: 'afterValidate', option: 'integer' } });
    expect(read(dir, 'src/pipes/half.ts')).toContain('export const Half = definePipe<number>({');
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'pipe', 'P', { flags: { mode: 'later' } }))),
    ).toBe('leyyo.cli.generate.invalid-value');
    generate(dir, 'rule', 'Timestamped');
    expect(read(dir, 'src/rules/timestamped.ts')).toContain(
      'class TimestampedBase extends Base {}',
    );
    generate(dir, 'preset', 'Title', { flags: { parts: "Field('text'),Pii()" } });
    const title = read(dir, 'src/presets/title.ts');
    expect(title).toContain("import { Field, Pii, preset } from '@leyyo/core';");
    expect(title).toContain("export const Title = preset(Field('text'), Pii());");
  });

  it('[4.1.18] middleware of each kind', () => {
    const dir = makePackage();
    generate(dir, 'middleware', 'Identify');
    expect(read(dir, 'src/middleware/identify.ts')).toContain('callback: () => undefined,');
    generate(dir, 'middleware', 'MustBeAdmin', {
      flags: { kind: 'check', contexts: 'http,event', failure: 'forbidden' },
    });
    const check = read(dir, 'src/middleware/must-be-admin.ts');
    expect(check).toContain("import { defineCheck, ForbiddenError } from '@leyyo/core';");
    expect(check).toContain("contexts: ['http', 'event'],");
    expect(check).toContain('failure: ForbiddenError,');
    generate(dir, 'middleware', 'Trace', { flags: { kind: 'interceptor', option: 'text' } });
    expect(read(dir, 'src/middleware/trace.ts')).toContain(
      'callback: (_ctx: HandlerContext, _options: string, call: () => Promise<unknown>) => call(),',
    );
    expect(read(dir, 'test/trace.test.ts')).toContain(".toBe('interceptor');");
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'middleware', 'X', { flags: { kind: 'guard' } }))),
    ).toBe('leyyo.cli.generate.invalid-value');
  });

  it('[4.1.19] service, settings, overrider and unit', () => {
    const dir = makePackage();
    generate(dir, 'service', 'Price', { flags: { hooks: 'ready,shutdown' } });
    const service = read(dir, 'src/price.service.ts');
    expect(service).toContain("import { Injectable, OnReady, OnShutdown } from '@leyyo/core';");
    expect(service).toContain('  @OnShutdown()\n  stop(): void {');
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'service', 'X', { flags: { hooks: 'never' } }))),
    ).toBe('leyyo.cli.generate.invalid-value');
    generate(dir, 'overrider', 'MyPriceService', { flags: { target: 'PriceService' } });
    const overrider = read(dir, 'src/my-price.service.ts');
    expect(overrider).toContain("import { PriceService } from './price.service.ts';");
    expect(overrider).toContain('export class MyPriceService extends PriceService {}');
    expect(keyOf(testTool.errorOf(() => generate(dir, 'overrider', 'Z')))).toBe(
      'leyyo.cli.generate.no-target',
    );
    generate(dir, 'settings', 'Worker', { flags: { fields: 'batchSize:integer=500' } });
    expect(read(dir, 'src/worker.settings.ts')).toContain("@Settings(FQN.of('WorkerSettings'))");
    expect(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'settings', 'S', { flags: { fields: 'size:integer' } }),
        ),
      ),
    ).toBe('leyyo.cli.generate.no-default');
    generate(dir, 'unit', 'Reports');
    expect(read(dir, 'src/units/reports.unit.ts')).toContain(
      "export const reportsUnit = defineUnit(FQN.of('ReportsUnit'), {",
    );
  });

  it('[4.1.20] an area and a provider of it', () => {
    const dir = makePackage();
    generate(dir, 'area', 'Storage');
    const area = read(dir, 'src/storage.provider.ts');
    expect(area).toContain(
      'export abstract class StorageProvider<N = unknown> extends Provider<N> {',
    );
    expect(area).toContain(
      "provider.defineArea<StorageProvider>({ area: 'storage', base: StorageProvider });",
    );
    expect(read(dir, 'test/storage.provider.test.ts')).toContain("provider.$testClear('storage');");
    generate(dir, 'provider', 'S3', { flags: { area: 'storage' } });
    const s3 = read(dir, 'src/s3-storage.provider.ts');
    expect(s3).toContain("import { StorageProvider, StorageSetup } from './storage.provider.ts';");
    expect(s3).toContain('export class S3StorageProvider extends StorageProvider<undefined> {');
    expect(s3).toContain("super('s3', name);");
    expect(keyOf(testTool.errorOf(() => generate(dir, 'provider', 'Gcs')))).toBe(
      'leyyo.cli.generate.no-area',
    );
  });

  it('[4.1.21] resource and test', () => {
    const dir = makePackage();
    generate(dir, 'resource', 'Invoice', { flags: { routes: 'one', 'no-remote': 'true' } });
    expect(fs.existsSync(path.join(dir, 'src/invoice.api.ts'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'src/invoice.controller.ts'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'src/invoice.remote.ts'))).toBe(false);
    generate(dir, 'test', 'order-flow', { flags: { cases: "lists the orders,can't add" } });
    expect(read(dir, 'test/order-flow.test.ts')).toContain("  it.todo('[4.1.2] can\\'t add');");
  });

  it('[4.1.22] workspace: set up like a sibling and listed in the root', () => {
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
    expect(json).toEqual({
      name: '@acme/sales-types',
      description: 'Sales types',
      version: '1.2.3',
      keywords: ['typescript', 'x-js-component', 'x-mr-child'],
      repository: { type: 'git', url: 'x', directory: 'workspaces/types' },
      exports: { '.': { types: './dist/index.d.ts' } },
      scripts: { test: 'vitest run' },
    });
    expect(read(root, 'workspaces/types/src/index.ts')).toBe('export {};\n');
    expect(read(root, 'workspaces/types/tsconfig.json')).toContain('tsconfig.base.json');
    expect((JSON.parse(read(root, 'package.json')) as { workspaces: string[] }).workspaces).toEqual(
      ['workspaces/core', 'workspaces/types'],
    );
    generate(root, 'workspace', 'sales-api', { flags: { type: 'x-bare-app' } });
    const app = JSON.parse(read(root, 'workspaces/api/package.json')) as Record<string, unknown>;
    expect(app['private']).toBe(true);
    expect(app['exports']).toBeUndefined();
    expect(app['peerDependencies']).toEqual({
      '@acme/sales-types': '*',
      '@leyyo/core': '^4.1.44',
    });
    expect(read(root, 'workspaces/api/src/guard.ts')).toContain(
      "packageGuard.register('@acme/sales-api', import.meta.url);",
    );
    expect(keyOf(testTool.errorOf(() => generate(root, 'workspace', 'sales-api')))).toBe(
      'leyyo.cli.generate.exists',
    );
    expect(keyOf(testTool.errorOf(() => generate(os.tmpdir(), 'workspace', 'x')))).toBe(
      'leyyo.cli.generate.no-monorepo',
    );
  });
  it('[4.1.23] resolver: one query, with the type of its fields when given', () => {
    const dir = makePackage();
    const plain = generate(dir, 'resolver', 'OrderResolver');
    expect(plain.notes).toEqual([
      'add the dependency @leyyo/graphql: npm i @leyyo/graphql -w @acme/sales',
    ]);
    const resolver = read(dir, 'src/order.resolver.ts');
    expect(resolver).toContain('@GraphqlResolver()');
    expect(resolver).toContain('export class OrderResolver {');
    expect(resolver).toContain('order(): Promise<string> {');
    expect(resolver).toContain("'com.acme.sales.order.not-implemented'");
    expect(read(dir, 'src/index.ts')).toContain(
      "export { OrderResolver } from './order.resolver.ts';",
    );
    expect(read(dir, 'test/order.resolver.test.ts')).toContain(
      "expect(stereotypes.of(OrderResolver)?.kind).toBe('resolver');",
    );

    generate(dir, 'dto', 'Invoice');
    generate(dir, 'resolver', 'invoice', { flags: { type: 'InvoiceDto' } });
    const typed = read(dir, 'src/invoice.resolver.ts');
    expect(typed).toContain("import { InvoiceDto } from './invoice.dto.ts';");
    expect(typed).toContain('@GraphqlResolver(InvoiceDto)');
    expect(
      keyOf(testTool.errorOf(() => generate(dir, 'resolver', 'x', { flags: { type: 'NoDto' } }))),
    ).toBe('leyyo.cli.generate.not-found');
  });

  it('[4.1.24] listener and producer of broker events', () => {
    const dir = makePackage();
    const result = generate(dir, 'listener', 'Order', {
      flags: {
        events: 'orders.order-created,orders.order-paid',
        dto: 'OrderCreated',
        purpose: 'billing',
      },
    });
    expect(result.notes).toContain(
      'add the dependency @leyyo/broker: npm i @leyyo/broker -w @acme/sales',
    );
    const listener = read(dir, 'src/order.listener.ts');
    expect(listener).toContain("import { Listener, OnEvent } from '@leyyo/broker';");
    expect(listener).toContain("import { OrderCreatedDto } from './order-created.dto.ts';");
    expect(listener).toContain("@Listener({ purpose: 'billing' })");
    expect(listener).toContain(
      "  @OnEvent('orders.order-paid')\n  @Input(OrderCreatedDto)\n  orderPaid(): Promise<void> {",
    );
    expect(read(dir, 'test/order.listener.test.ts')).toContain(".toBe('listener');");
    generate(dir, 'producer', 'Order', {
      flags: { events: 'orders.order-created', dto: 'OrderCreated', broker: 'main' },
    });
    const producer = read(dir, 'src/order.producer.ts');
    expect(producer).toContain("@Producer({ broker: 'main' })");
    expect(producer).toContain(
      '  orderCreated(data: OrderCreatedDto, options?: ProduceOptions): Promise<void> {\n    return published(data, options);',
    );
    generate(dir, 'producer', 'Audit', { flags: { events: 'audit.entry-written' } });
    expect(read(dir, 'src/audit.producer.ts')).toContain(
      'entryWritten(data: unknown, options?: ProduceOptions)',
    );
    expect(keyOf(testTool.errorOf(() => generate(dir, 'listener', 'X')))).toBe(
      'leyyo.cli.generate.no-events',
    );
    expect(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'listener', 'Y', { flags: { events: 'OrderCreated' } }),
        ),
      ),
    ).toBe('leyyo.cli.generate.invalid-value');
    expect(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'producer', 'Z', { flags: { events: 'orders.x.dlq' } }),
        ),
      ),
    ).toBe('leyyo.cli.generate.invalid-value');
  });

  it('[4.1.25] scheduler, socket and grpc', () => {
    const dir = makePackage();
    generate(dir, 'scheduler', 'Invoice', { flags: { pattern: '0 3 * * *', 'on-start': 'true' } });
    const job = read(dir, 'src/invoice.scheduler.ts');
    expect(job).toContain("@Scheduler({ pattern: '0 3 * * *', shouldRunOnStart: true })");
    expect(job).toContain('export class InvoiceScheduler extends BaseScheduler {');
    expect(job).toContain('  override run(): Promise<SchedulerResult> {');
    generate(dir, 'socket', 'Order', { flags: { messages: 'orders.create', connect: 'true' } });
    const socket = read(dir, 'src/order.socket.ts');
    expect(socket).toContain(
      "import { OnConnect, OnMessage, WsController } from '@leyyo/websocket';",
    );
    expect(socket).toContain("  @OnMessage('orders.create')\n  create(): Promise<unknown> {");
    expect(socket).toContain('  @OnConnect()\n  connected(): Promise<void> {');
    expect(read(dir, 'test/order.socket.test.ts')).toContain(".toBe('ws-controller');");
    generate(dir, 'socket', 'Empty');
    expect(read(dir, 'src/empty.socket.ts')).toContain('export class EmptySocket {}');
    const result = generate(dir, 'grpc', 'Order', {
      flags: { service: 'OrderService', from: 'gen/order_pb.ts', methods: 'getOrder' },
    });
    expect(result.notes).toContain(
      'gen/order_pb.ts is not in src yet; generate it from the .proto (leyyo proto)',
    );
    const grpc = read(dir, 'src/order.grpc.ts');
    expect(grpc).toContain("import { OrderService } from './gen/order_pb.ts';");
    expect(grpc).toContain('@GrpcController(OrderService)\nexport class OrderGrpc {');
    expect(grpc).toContain("  @GrpcMethod('getOrder')\n  getOrder(): Promise<unknown> {");
    expect(keyOf(testTool.errorOf(() => generate(dir, 'grpc', 'X')))).toBe(
      'leyyo.cli.generate.no-service',
    );
    expect(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'grpc', 'Y', {
            flags: { service: 'S', from: 'a.ts', methods: 'get-order' },
          }),
        ),
      ),
    ).toBe('leyyo.cli.generate.invalid-value');
  });

  it('[4.1.26] subscriber and publisher of pub/sub channels', () => {
    const dir = makePackage();
    const result = generate(dir, 'subscriber', 'LocalCache', {
      flags: { channels: 'caches.entry-changed,settings.*', dto: 'EntryChanged', pubsub: 'events' },
    });
    expect(result.notes).toContain(
      'add the dependency @leyyo/pubsub: npm i @leyyo/pubsub -w @acme/sales',
    );
    const subscriber = read(dir, 'src/local-cache.subscriber.ts');
    expect(subscriber).toContain("import { OnChannel, Subscriber } from '@leyyo/pubsub';");
    expect(subscriber).toContain("@Subscriber({ pubsub: 'events' })");
    expect(subscriber).toContain(
      "  @OnChannel('settings.*')\n  @Input(EntryChangedDto)\n  settings(): Promise<void> {",
    );
    expect(read(dir, 'test/local-cache.subscriber.test.ts')).toContain(".toBe('subscriber');");
    generate(dir, 'publisher', 'LocalCache', { flags: { channels: 'caches.entry-changed' } });
    expect(read(dir, 'src/local-cache.publisher.ts')).toContain(
      '  entryChanged(data: unknown, options?: EmitOptions): Promise<void> {\n    return emitted(data, options);',
    );
    expect(keyOf(testTool.errorOf(() => generate(dir, 'subscriber', 'X')))).toBe(
      'leyyo.cli.generate.no-channels',
    );
    expect(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'publisher', 'Y', { flags: { channels: 'caches.*' } }),
        ),
      ),
    ).toBe('leyyo.cli.generate.invalid-value');
  });

  it('[4.1.27] subscriber and publisher of MQTT topics', () => {
    const dir = makePackage();
    const result = generate(dir, 'mqtt-subscriber', 'Telemetry', {
      flags: { topics: 'devices/+/telemetry,alerts/#', dto: 'Reading', qos: '1', mqtt: 'devices' },
    });
    expect(result.notes).toContain(
      'add the dependency @leyyo/mqtt: npm i @leyyo/mqtt -w @acme/sales',
    );
    const subscriber = read(dir, 'src/telemetry.subscriber.ts');
    expect(subscriber).toContain("@MqttSubscriber({ mqtt: 'devices' })");
    expect(subscriber).toContain(
      "  @OnTopic('devices/+/telemetry', { qos: 1 })\n  @Input(ReadingDto)\n  telemetry(): Promise<void> {",
    );
    expect(subscriber).toContain('  alerts(): Promise<void> {');
    expect(read(dir, 'test/telemetry.subscriber.test.ts')).toContain(".toBe('mqtt-subscriber');");
    generate(dir, 'mqtt-publisher', 'Command', {
      flags: { topics: 'devices/{deviceId}/commands', retain: 'true' },
    });
    const publisher = read(dir, 'src/command.publisher.ts');
    expect(publisher).toContain("@PublishTopic('devices/{deviceId}/commands', { retain: true })");
    expect(publisher).toContain(
      '  commands(data: unknown, options?: PublishTopicOptions): Promise<void> {\n    return publishedTopic(data, options);',
    );
    expect(keyOf(testTool.errorOf(() => generate(dir, 'mqtt-subscriber', 'X')))).toBe(
      'leyyo.cli.generate.no-topics',
    );
    expect(
      keyOf(
        testTool.errorOf(() =>
          generate(dir, 'mqtt-publisher', 'Y', { flags: { topics: 'devices/+/x' } }),
        ),
      ),
    ).toBe('leyyo.cli.generate.invalid-value');
  });

  it('[4.1.28] worker and dispatcher of queue jobs', () => {
    const dir = makePackage();
    const result = generate(dir, 'worker', 'WelcomeMail', {
      flags: {
        queues: 'emails.send-welcome',
        dto: 'SendWelcome',
        concurrency: '5',
        connection: 'jobs',
      },
    });
    expect(result.notes).toContain(
      'add the dependency @leyyo/queue: npm i @leyyo/queue -w @acme/sales',
    );
    const worker = read(dir, 'src/welcome-mail.worker.ts');
    expect(worker).toContain("@Worker({ connection: 'jobs' })");
    expect(worker).toContain(
      "  @OnJob('emails.send-welcome', { concurrency: 5 })\n  @Input(SendWelcomeDto)\n  sendWelcome(): Promise<void> {",
    );
    expect(read(dir, 'test/welcome-mail.worker.test.ts')).toContain(".toBe('worker');");
    generate(dir, 'dispatcher', 'Mail', { flags: { queues: 'emails.send-welcome' } });
    expect(read(dir, 'src/mail.dispatcher.ts')).toContain(
      '  sendWelcome(data: unknown, options?: DispatchOptions): Promise<string> {\n    return enqueued(data, options);',
    );
    expect(keyOf(testTool.errorOf(() => generate(dir, 'worker', 'X')))).toBe(
      'leyyo.cli.generate.no-queues',
    );
    expect(
      keyOf(
        testTool.errorOf(() => generate(dir, 'dispatcher', 'Y', { flags: { queues: 'emails' } })),
      ),
    ).toBe('leyyo.cli.generate.invalid-value');
  });

  it('[4.1.29] grpc-api: a code-first contract, its test writing the .proto; a grpc controller of it', () => {
    const dir = makePackage();
    const result = generate(dir, 'grpc-api', 'Order', {
      flags: { package: 'orders.v1', methods: 'getOrder,watchOrders:server' },
    });
    const api = read(dir, 'src/order.grpc-api.ts');
    expect(api).toContain("@GrpcApi('orders.v1.OrderService')\nexport class OrderGrpcApi {");
    expect(api).toContain('  @Rpc()\n  getOrder(input: unknown): Promise<unknown> {');
    expect(api).toContain(
      "  @Rpc({ stream: 'server' })\n  watchOrders(input: unknown): AsyncIterable<unknown> {",
    );
    const test = read(dir, 'test/order.grpc-api.test.ts');
    expect(test).toContain('const files = grpcContract.files(OrderGrpcApi);');
    expect(test).toContain('async () => {');
    expect(result.notes.join(' ')).toContain('npm run test:fix');
    generate(dir, 'grpc', 'Order', { flags: { contract: 'OrderGrpcApi' } });
    const controller = read(dir, 'src/order.grpc.ts');
    expect(controller).toContain("import { OrderGrpcApi } from './order.grpc-api.ts';");
    expect(controller).toContain(
      '@GrpcController(OrderGrpcApi)\nexport class OrderGrpc extends OrderGrpcApi {}',
    );
    expect(keyOf(testTool.errorOf(() => generate(dir, 'grpc-api', 'X')))).toBe(
      'leyyo.cli.generate.no-package',
    );
  });

  it('[4.1.30] proto init writes the buf files of a contracts package; proto runs buf', async () => {
    const dir = makePackage();
    const runs: string[] = [];
    const shell = {
      capture: (): string => '',
      run: (command: string, args: readonly string[]): void => {
        runs.push([command, ...args].join(' '));
      },
    };
    // Without buf.yaml (the wrong folder) and without buf, it says what to do instead of failing in npx.
    await expect(cli.one(['proto'], dir, shell)).rejects.toThrow('No buf.yaml');
    await cli.one(['proto', 'init'], dir, shell);
    await expect(cli.one(['proto'], dir, shell)).rejects.toThrow('buf is not installed');
    for (const name of ['buf', 'protoc-gen-es']) {
      fs.mkdirSync(path.join(dir, 'node_modules', '@bufbuild', name), { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules', '@bufbuild', name, 'package.json'), '{}');
    }
    expect(read(dir, 'buf.yaml')).toContain('COMMENT_SERVICE');
    expect(read(dir, 'buf.gen.yaml')).toContain('buf.build/community/pseudomuto-doc');
    expect(fs.existsSync(path.join(dir, 'proto'))).toBe(true);
    await cli.one(['proto'], dir, shell);
    expect(runs).toEqual(['npx buf dep update', 'npx buf generate', 'npx buf lint']);
  });

  it('[4.1.31] grpc-api --from-proto: DTOs, literals and a contract bound to the generated service', () => {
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
    expect(asked).toEqual(['npx buf build --path proto/shop/v1/order.proto -o -#format=json']);
    const api = read(dir, 'src/shop.grpc-api.ts');
    expect(api).toContain("import { OrderService } from './gen/shop/v1/order_pb.ts';");
    expect(api).toContain("@GrpcApi('shop.v1.OrderService', { service: OrderService })");
    expect(api).toContain(
      '  @Rpc()\n  @Input(GetOrderRequestDto)\n  @Output(OrderDto)\n  getOrder(input: GetOrderRequestDto): Promise<OrderDto> {',
    );
    expect(api).toContain("  @Rpc({ stream: 'server' })");
    expect(api).toContain('  watchLines(input: GetOrderRequestDto): AsyncIterable<LineDto> {');
    const order = read(dir, 'src/shop/order.dto.ts');
    expect(order).toContain("@Field('integer') id!: number;");
    expect(order).toContain("@Field('com.acme.sales.OrderStatus') status!: OrderStatus;");
    expect(order).toContain("@Field('List<com.acme.sales.LineDto>') lines!: LineDto[];");
    expect(order).toContain("@Field('Map<text, text>') labels!: Record<string, string>;");
    expect(order).toContain("@Field('date') createdAt!: Date;");
    expect(order).toContain("@Field('text | undefined') card?: string;");
    expect(order).toContain("@Field('text | undefined') note?: string;");
    expect(order).toContain("import type { OrderStatus } from './order-status.ts';");
    expect(read(dir, 'src/shop/order-status.ts')).toContain(
      "const ITEMS = ['open', 'on-hold'] as const;",
    );
    // The entry message of a map gets no DTO of its own.
    expect(fs.existsSync(path.join(dir, 'src/shop/order-labels-entry.dto.ts'))).toBe(false);
    expect(read(dir, 'test/shop.grpc-api.test.ts')).toContain(
      'expect(grpcContract.viewOf(ShopGrpcApi).service).toBe(OrderService);',
    );
    expect(result.notes.join(' ')).toContain('gen/shop/v1/order_pb.ts is not in src yet');
  });

  it('[4.1.32] workspace: the role names the folder, the package is {name}-{role}', () => {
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
    expect(json['name']).toBe('@im/iam-contracts');
    expect(json['description']).toBe('Iam contracts');
    expect(json['keywords']).toEqual(['typescript', 'x-be-component', 'x-mr-child']);
    const deps = { '@im/iam-types': '*', '@leyyo/core': '^4.1.195' };
    expect(json['peerDependencies']).toEqual(deps);
    expect(json['devDependencies']).toEqual(deps);
    expect(read(root, 'workspaces/contracts/src/guard.ts')).toContain("'@im/iam-contracts'");
    generate(root, 'workspace', 'iam-service');
    const service = JSON.parse(read(root, 'workspaces/service/package.json')) as Record<
      string,
      unknown
    >;
    expect(service['name']).toBe('@im/iam-service');
    expect(service['keywords']).toEqual(['typescript', 'x-bare-app', 'x-mr-child']);
    expect(service['private']).toBe(true);
  });

  it('[4.1.33] a new export joins an export Prettier broke over lines, and goes after one', () => {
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
    expect(read(dir, 'src/index.ts')).toBe(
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
});
