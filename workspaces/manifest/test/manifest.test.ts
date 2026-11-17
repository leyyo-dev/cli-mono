import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import { listOf, manifestProblems, readManifest, renderListing } from '@leyyo/cli-manifest';

/** A package with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const sources = Object.entries(files).map(([file, content]): [string, string] => [
    `src/${file}`,
    content,
  ]);
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
    ...Object.fromEntries(sources),
  }).path;
}

const FILES: Readonly<Record<string, string>> = {
  'fqn.ts':
    "import { defineFqnScope } from '@leyyo/core';\nexport const FQN = defineFqnScope('com.acme.sales');\n",
  'errors/order-locked.error.ts': `
import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../fqn.ts';
@ErrorDef({ message: 'Order {{orderId}} is locked by {{lockedBy}}', fqn: FQN.of('OrderLockedError') })
export class OrderLockedError extends ConflictError {}
`,
  'config/orders.config.ts': `
import { Config, Field, Secret } from '@leyyo/core';
@Config('com.acme.sales.OrdersConfig', { prefix: 'ORDERS' })
export class OrdersConfig {
  @Field('integer') timeoutMs = 3000;
  @Field('text') @Secret() apiKey!: string;
  @Field('leyyo.core.PlainText | undefined') note: string | undefined;
}
`,
  'order-status.ts': `
// samet-define:literal
const ITEMS = ['draft', 'in-progress'] as const;
export type OrderStatus = (typeof ITEMS)[number];
export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;
`,
  'literals.ts': `
import { defineLiteral } from '@leyyo/core';
import { FQN } from './fqn.ts';
import { OrderStatusItems } from './order-status.ts';
defineLiteral(OrderStatusItems, FQN.of('OrderStatus'));
`,
  'order.api.ts': `
import { Input, Output } from '@leyyo/core';
import { contract, Get, HttpApi, Post, Throws } from '@leyyo/common-http';
@HttpApi('/orders')
export class OrderApi {
  @Get('/:orderId') @Input(OrderIdDto) @Output(OrderDto) @Throws(OrderLockedError)
  one(input: OrderIdDto): Promise<OrderDto> { return contract(input); }
  @Post() @Input(NewOrderDto)
  create(input: NewOrderDto): Promise<void> { return contract(input); }
}
`,
  'order.controller.ts': `
import { Controller } from '@leyyo/server';
@Controller()
export class OrderController extends OrderApi {}
`,
  'health.ts': `
@Controller({ path: '/health' })
export class HealthController {}
`,
  'order.service.ts': `
@Injectable()
export class OrderService {
  @OnReady() ready(): void {}
  @OnShutdown() stop(): void {}
}
`,
  'sales.host.ts': '@Injectable()\nexport class SalesHost {}\n',
  'decorators/tag.ts': `
const tagDef = registry.define<string>({ fqn: FQN.of('Tag'), targets: ['method', 'field'], repeat: 'multiple' });
export const Tag = tagDef.factory((label: string) => tagDef.decorate(label));
`,
  'middleware/identify.ts': `
const identifyDef = defineEnricher({ fqn: 'com.acme.sales.Identify', contexts: ['http', 'event'], callback: () => undefined });
export const Identify = identifyDef.factory(() => identifyDef.decorate());
`,
  'validators/is-even.ts':
    "export const IsEven = defineValidator({ fqn: FQN.of('IsEven'), message: 'Must be even', check: () => undefined });\n",
  'storage.provider.ts': `
export abstract class StorageProvider extends Provider<unknown> { readonly area = 'storage'; }
provider.defineArea<StorageProvider>({ area: 'storage', base: StorageProvider });
export class S3StorageProvider extends StorageProvider { static create() { return 1; } }
`,
  'user.view.ts':
    "export const UserView = defineView(true, FQN.of('UserView'), 'public', 'admin');\n",
  'sales.ctx.ts':
    "export const salesCtx = defineAslRules<SalesCtx>(FQN.of('SalesCtx'), { tenantId: { type: 'leyyo.core.PlainText', setOnce: true }, roles: 'leyyo.core.PlainText[]' });\n",
  'payment.ts':
    "export enum PaymentMethod { Card = 'card', Bank = 'bank' }\ndefineEnum(PaymentMethod, 'com.acme.sales.PaymentMethod');\n",
  'order.ts':
    "@Dto()\nexport class OrderDto { @Field('text') id!: string; @Field('integer') total?: number; }\n",
};

describe('[1.1] manifest', () => {
  test('[1.1.1] reads the classes with a role and the definitions of a package', () => {
    const manifest = readManifest(makePackage(FILES));
    testMatch.same(manifest.package, { name: '@acme/sales', version: '1.2.3' });
    assert.equal(manifest.fqnPrefix, 'com.acme.sales');
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    testMatch.same(
      manifest.entries.map((e) => `${e.kind} ${e.name}`).sort(),
      [
        'area StorageProvider',
        'asl salesCtx',
        'config OrdersConfig',
        'contract OrderApi',
        'controller HealthController',
        'controller OrderController',
        'decorator Tag',
        'dto OrderDto',
        'enricher Identify',
        'enum PaymentMethod',
        'error OrderLockedError',
        'host SalesHost',
        'literal OrderStatus',
        'provider S3StorageProvider',
        'service OrderService',
        'validator IsEven',
        'view UserView',
      ].sort(),
    );
    testMatch.like(byName['OrderLockedError'], {
      fqn: 'com.acme.sales.OrderLockedError',
      parent: 'ConflictError',
      params: ['orderId', 'lockedBy'],
      file: 'src/errors/order-locked.error.ts',
    });
    testMatch.same(byName['OrdersConfig']?.fields, [
      {
        name: 'timeoutMs',
        type: 'integer',
        initial: '3000',
        isOptional: false,
        isSecret: false,
        env: 'ORDERS_TIMEOUT_MS',
      },
      {
        name: 'apiKey',
        type: 'text',
        initial: undefined,
        isOptional: false,
        isSecret: true,
        env: 'ORDERS_API_KEY',
      },
      {
        name: 'note',
        type: 'leyyo.core.PlainText | undefined',
        initial: undefined,
        isOptional: true,
        isSecret: false,
        env: 'ORDERS_NOTE',
      },
    ]);
    testMatch.like(byName['OrderStatus'], {
      fqn: 'com.acme.sales.OrderStatus',
      values: ['draft', 'in-progress'],
    });
    testMatch.same(byName['PaymentMethod']?.values, ['card', 'bank']);
    testMatch.same(byName['OrderApi']?.routes, [
      {
        member: 'one',
        verb: 'GET',
        path: '/orders/:orderId',
        input: 'OrderIdDto',
        output: 'OrderDto',
        throws: ['OrderLockedError'],
      },
      {
        member: 'create',
        verb: 'POST',
        path: '/orders',
        input: 'NewOrderDto',
        output: undefined,
        throws: [],
      },
    ]);
    assert.equal(byName['OrderController']?.contract, 'OrderApi');
    assert.equal(byName['HealthController']?.path, '/health');
    testMatch.same(byName['OrderService']?.hooks, ['OnReady', 'OnShutdown']);
    testMatch.like(byName['Tag'], {
      fqn: 'com.acme.sales.Tag',
      targets: ['method', 'field'],
      repeat: 'multiple',
    });
    testMatch.same(byName['Identify']?.contexts, ['http', 'event']);
    assert.equal(byName['S3StorageProvider']?.area, 'storage');
    testMatch.same(byName['UserView']?.values, ['public', 'admin']);
    testMatch.same(
      byName['salesCtx']?.fields?.map((f) => `${f.name}:${f.type ?? ''}`),
      ['tenantId:leyyo.core.PlainText', 'roles:leyyo.core.PlainText[]'],
    );
    testMatch.same(
      byName['OrderDto']?.fields?.map((f) => f.name),
      ['id', 'total'],
    );
  });

  test('[1.1.2] a package without sources or an FQN scope has an empty manifest', () => {
    const dir = testKit.tempFolder({ 'package.json': '{}' }).path;
    testMatch.same(readManifest(dir), {
      version: 1,
      package: { name: path.basename(dir), version: undefined },
      fqnPrefix: undefined,
      entries: [],
      classes: {},
      usages: [],
      hookImports: [],
      ruleRelations: [],
    });
  });
  test('[1.1.3] reads GraphQL resolvers with their fields', () => {
    const dir = makePackage({
      'order.resolver.ts': `
import { Input, Output } from '@leyyo/core';
import { GraphqlField, GraphqlMutation, GraphqlQuery, GraphqlResolver } from '@leyyo/graphql';
@GraphqlResolver(OrderDto)
export class OrderResolver {
  @GraphqlQuery() @Input(OrderFilterDto) @Output('OrderDto[]')
  orders(input: OrderFilterDto): Promise<OrderDto[]> { return this.repo.find(input); }
  @GraphqlMutation('closeOrder') @Input(OrderIdDto) @Output(OrderDto)
  close(input: OrderIdDto): Promise<OrderDto> { return this.repo.close(input); }
  @GraphqlField({ isBatch: true }) @Output('CustomerDto[]')
  customer(): Promise<CustomerDto[]> { return this.customers.all(); }
  @GraphqlField({ name: 'size' }) @Output('integer')
  count(): number { return 0; }
  helper(): void {}
}
`,
    });
    const entry = readManifest(dir).entries.find((e) => e.name === 'OrderResolver');
    testMatch.like(entry, { kind: 'resolver', graphqlType: 'OrderDto' });
    testMatch.same(entry?.operations, [
      {
        member: 'orders',
        kind: 'query',
        name: 'orders',
        isBatch: false,
        input: 'OrderFilterDto',
        output: "'OrderDto[]'",
      },
      {
        member: 'close',
        kind: 'mutation',
        name: 'closeOrder',
        isBatch: false,
        input: 'OrderIdDto',
        output: 'OrderDto',
      },
      {
        member: 'customer',
        kind: 'field',
        name: 'customer',
        isBatch: true,
        input: undefined,
        output: "'CustomerDto[]'",
      },
      {
        member: 'count',
        kind: 'field',
        name: 'size',
        isBatch: false,
        input: undefined,
        output: "'integer'",
      },
    ]);
    testMatch.same(
      listOf('resolvers', [readManifest(dir)])?.rows.map((r) => r.slice(1, 4).concat(r[6] ?? '')),
      [
        ['query', 'orders', 'OrderResolver.orders', ''],
        ['mutation', 'closeOrder', 'OrderResolver.close', ''],
        ['field', 'OrderDto.customer', 'OrderResolver.customer', 'batch'],
        ['field', 'OrderDto.size', 'OrderResolver.count', ''],
      ],
    );
  });
});

describe('[1.2] listings', () => {
  test('[1.2.1] config, routes and errors as a table, JSON and Markdown', () => {
    const manifest = readManifest(makePackage(FILES));
    const config = listOf('config', [manifest]);
    testMatch.same(config?.rows, [
      ['@acme/sales', 'ORDERS_TIMEOUT_MS', 'integer', '3000', '', 'OrdersConfig'],
      ['@acme/sales', 'ORDERS_API_KEY', 'text', '(required)', 'secret', 'OrdersConfig'],
      [
        '@acme/sales',
        'ORDERS_NOTE',
        'leyyo.core.PlainText | undefined',
        '(optional)',
        '',
        'OrdersConfig',
      ],
    ]);
    const routes = listOf('routes', [manifest]);
    testMatch.same(
      routes?.rows.map((r) => `${r[1] ?? ''} ${r[2] ?? ''} ${r[3] ?? ''}`),
      ['GET /orders/:orderId OrderApi.one', 'POST /orders OrderApi.create'],
    );
    const errors = listOf('errors', [manifest]);
    assert.notEqual(errors, undefined);
    if (errors === undefined) {
      return;
    }
    const table = renderListing(errors);
    assert.equal(
      table.split('\n')[0],
      'package      error             extends        message                                      fqn',
    );
    testMatch.same(JSON.parse(renderListing(errors, 'json')), [
      {
        package: '@acme/sales',
        error: 'OrderLockedError',
        extends: 'ConflictError',
        message: 'Order {{orderId}} is locked by {{lockedBy}}',
        fqn: 'com.acme.sales.OrderLockedError',
      },
    ]);
    assert.equal(renderListing(errors, 'md').split('\n')[1], '| --- | --- | --- | --- | --- |');
    assert.equal(listOf('nothing', [manifest]), undefined);
    assert.equal(listOf('all', [manifest])?.rows.length, manifest.entries.length);
  });
});

describe('[1.3] checks', () => {
  test('[1.3.1] missing texts, file suffixes and the config folder', () => {
    const dir = makePackage({
      ...FILES,
      // An error next to the main class of its file stays there (fil.1.4).
      'container.ts':
        "export class Container {}\n@ErrorDef({ fqn: FQN.of('ProviderError') })\nexport class ProviderError extends BaseError {}\n",
      'orders-config.ts':
        "@Config('com.acme.sales.MoreConfig', { prefix: 'MORE' })\nexport class MoreConfig {}\n",
      'assets/i18n/en.json': JSON.stringify({
        'com.acme.sales.error': { OrderLockedError: 'Order {{orderId}} is locked' },
        'com.acme.sales.OrderStatus': { draft: 'Draft' },
      }),
    });
    testMatch.same(
      manifestProblems(dir, readManifest(dir))
        .map((p) => `${p.rule} ${p.file} ${p.message}`)
        .sort(),
      [
        'txt.1.5 src/assets/i18n/en.json no text for validator IsEven under "com.acme.sales.error"',
        'txt.1.5 src/assets/i18n/en.json no text for error ProviderError under "com.acme.sales.error"',
        'txt.1.5 src/assets/i18n/en.json no text for OrderStatus values in-progress under "com.acme.sales.OrderStatus"',
        'txt.1.5 src/assets/i18n/en.json no text for PaymentMethod values card, bank under "com.acme.sales.PaymentMethod"',
        'g:fil.1.1 src/orders-config.ts the config MoreConfig lives in a file named *.config.ts',
        'env.3.1 src/orders-config.ts the config section MoreConfig lives in src/config/',
        'g:fil.1.1 src/order.ts the dto OrderDto lives in a file named *.dto.ts',
        'g:fil.1.1 src/health.ts the controller HealthController lives in a file named *.controller.ts',
      ].sort(),
    );
  });

  test('[1.3.2] classes too large are warnings; claude-ignore sty.3 excuses one', () => {
    const dir = makePackage({
      'wide.controller.ts':
        "import { Get } from '@leyyo/common-http';\nimport { Controller } from '@leyyo/server';\n\n@Controller()\nexport class WideController {\n  @Get('/1') g1(): number { return 1; }\n  @Get('/2') g2(): number { return 2; }\n  @Get('/3') g3(): number { return 3; }\n  @Get('/4') g4(): number { return 4; }\n  @Get('/5') g5(): number { return 5; }\n  @Get('/6') g6(): number { return 6; }\n  @Get('/7') g7(): number { return 7; }\n  @Get('/8') g8(): number { return 8; }\n  @Get('/9') g9(): number { return 9; }\n  @Get('/10') g10(): number { return 10; }\n  @Get('/11') g11(): number { return 11; }\n}\n",
      'wide.service.ts':
        "import { Injectable } from '@leyyo/core';\n\n@Injectable()\nexport class WideService {\n  m1(): number { return 1; }\n  m2(): number { return 2; }\n  m3(): number { return 3; }\n  m4(): number { return 4; }\n  m5(): number { return 5; }\n  m6(): number { return 6; }\n  m7(): number { return 7; }\n  m8(): number { return 8; }\n  m9(): number { return 9; }\n  m10(): number { return 10; }\n  m11(): number { return 11; }\n  private _x(): number { return 0; }\n}\n",
      'narrow.service.ts':
        "import { Injectable } from '@leyyo/core';\n\n@Injectable()\nexport class NarrowService {\n  m1(): number { return 1; }\n  m2(): number { return 2; }\n  m3(): number { return 3; }\n  m4(): number { return 4; }\n  m5(): number { return 5; }\n  m6(): number { return 6; }\n  m7(): number { return 7; }\n  m8(): number { return 8; }\n  m9(): number { return 9; }\n  m10(): number { return 10; }\n  _y(): number { return 0; }\n  $testReset(): number { return 0; }\n  private z(): number { return 0; }\n}\n",
      'excused.service.ts':
        "import { Injectable } from '@leyyo/core';\n\n// claude-ignore sty.3 -- a facade\n@Injectable()\nexport class ExcusedService {\n  m1(): number { return 1; }\n  m2(): number { return 2; }\n  m3(): number { return 3; }\n  m4(): number { return 4; }\n  m5(): number { return 5; }\n  m6(): number { return 6; }\n  m7(): number { return 7; }\n  m8(): number { return 8; }\n  m9(): number { return 9; }\n  m10(): number { return 10; }\n  m11(): number { return 11; }\n}\n",
    });
    const sizes = manifestProblems(dir, readManifest(dir)).filter((p) =>
      p.rule.startsWith('sty.3'),
    );
    testMatch.same(sizes.map((p) => `${p.rule} ${p.file} ${p.message}`).sort(), [
      'sty.3.1 src/wide.controller.ts:5 WideController has 11 endpoints, more than 10; move some into a child class',
      'sty.3.2 src/wide.service.ts:4 WideService has 11 public methods, more than 10; split it into smaller classes',
    ]);
    assert.equal(
      sizes.every((p) => p.isWarning === true),
      true,
    );
  });
});

describe('[1.4] project group', () => {
  test('[1.4.1] the manifest carries the project of the monorepo, or leyyo.project of the package', () => {
    const root = vitestKit.tempFolder({
      'gateway-mono/package.json': JSON.stringify({
        name: '@acme/gateway-mono',
        workspaces: ['ws/*'],
      }),
      'gateway-mono/ws/service/package.json': JSON.stringify({ name: '@acme/gs' }),
      'gateway-mono/ws/ops/package.json': JSON.stringify({
        name: '@acme/ops',
        leyyo: { project: 'ops' },
      }),
    });
    assert.equal(readManifest(root.pathOf('gateway-mono/ws/service')).project, 'gateway');
    assert.equal(readManifest(root.pathOf('gateway-mono/ws/ops')).project, 'ops');
    assert.equal(readManifest(makePackage({})).project, undefined);
  });
});
