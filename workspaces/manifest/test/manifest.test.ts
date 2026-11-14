import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listOf, manifestProblems, readManifest, renderListing } from '@leyyo/cli-manifest';

/** A package with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-build-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
  );
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'src', file)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', file), content);
  }
  return dir;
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
  @Field('text | undefined') note: string | undefined;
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
    "export const salesCtx = defineAslRules<SalesCtx>(FQN.of('SalesCtx'), { tenantId: { type: 'text', setOnce: true }, roles: 'text[]' });\n",
  'payment.ts':
    "export enum PaymentMethod { Card = 'card', Bank = 'bank' }\ndefineEnum(PaymentMethod, 'com.acme.sales.PaymentMethod');\n",
  'order.ts':
    "@Dto()\nexport class OrderDto { @Field('text') id!: string; @Field('integer') total?: number; }\n",
};

describe('[1.1] manifest', () => {
  it('[1.1.1] reads the classes with a role and the definitions of a package', () => {
    const manifest = readManifest(makePackage(FILES));
    expect(manifest.package).toEqual({ name: '@acme/sales', version: '1.2.3' });
    expect(manifest.fqnPrefix).toBe('com.acme.sales');
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    expect(manifest.entries.map((e) => `${e.kind} ${e.name}`).sort()).toEqual(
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
    expect(byName['OrderLockedError']).toMatchObject({
      fqn: 'com.acme.sales.OrderLockedError',
      parent: 'ConflictError',
      params: ['orderId', 'lockedBy'],
      file: 'src/errors/order-locked.error.ts',
    });
    expect(byName['OrdersConfig']?.fields).toEqual([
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
        type: 'text | undefined',
        initial: undefined,
        isOptional: true,
        isSecret: false,
        env: 'ORDERS_NOTE',
      },
    ]);
    expect(byName['OrderStatus']).toMatchObject({
      fqn: 'com.acme.sales.OrderStatus',
      values: ['draft', 'in-progress'],
    });
    expect(byName['PaymentMethod']?.values).toEqual(['card', 'bank']);
    expect(byName['OrderApi']?.routes).toEqual([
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
    expect(byName['OrderController']?.contract).toBe('OrderApi');
    expect(byName['HealthController']?.path).toBe('/health');
    expect(byName['OrderService']?.hooks).toEqual(['OnReady', 'OnShutdown']);
    expect(byName['Tag']).toMatchObject({
      fqn: 'com.acme.sales.Tag',
      targets: ['method', 'field'],
      repeat: 'multiple',
    });
    expect(byName['Identify']?.contexts).toEqual(['http', 'event']);
    expect(byName['S3StorageProvider']?.area).toBe('storage');
    expect(byName['UserView']?.values).toEqual(['public', 'admin']);
    expect(byName['salesCtx']?.fields?.map((f) => `${f.name}:${f.type ?? ''}`)).toEqual([
      'tenantId:text',
      'roles:text[]',
    ]);
    expect(byName['OrderDto']?.fields?.map((f) => f.name)).toEqual(['id', 'total']);
  });

  it('[1.1.2] a package without sources or an FQN scope has an empty manifest', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-build-'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    expect(readManifest(dir)).toEqual({
      version: 1,
      package: { name: path.basename(dir), version: undefined },
      fqnPrefix: undefined,
      entries: [],
      classes: {},
      usages: [],
      hookImports: [],
    });
  });
  it('[1.1.3] reads GraphQL resolvers with their fields', () => {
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
    expect(entry).toMatchObject({ kind: 'resolver', graphqlType: 'OrderDto' });
    expect(entry?.operations).toEqual([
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
    expect(
      listOf('resolvers', [readManifest(dir)])?.rows.map((r) => r.slice(1, 4).concat(r[6] ?? '')),
    ).toEqual([
      ['query', 'orders', 'OrderResolver.orders', ''],
      ['mutation', 'closeOrder', 'OrderResolver.close', ''],
      ['field', 'OrderDto.customer', 'OrderResolver.customer', 'batch'],
      ['field', 'OrderDto.size', 'OrderResolver.count', ''],
    ]);
  });
});

describe('[1.2] listings', () => {
  it('[1.2.1] config, routes and errors as a table, JSON and Markdown', () => {
    const manifest = readManifest(makePackage(FILES));
    const config = listOf('config', [manifest]);
    expect(config?.rows).toEqual([
      ['@acme/sales', 'ORDERS_TIMEOUT_MS', 'integer', '3000', '', 'OrdersConfig'],
      ['@acme/sales', 'ORDERS_API_KEY', 'text', '(required)', 'secret', 'OrdersConfig'],
      ['@acme/sales', 'ORDERS_NOTE', 'text | undefined', '(optional)', '', 'OrdersConfig'],
    ]);
    const routes = listOf('routes', [manifest]);
    expect(routes?.rows.map((r) => `${r[1] ?? ''} ${r[2] ?? ''} ${r[3] ?? ''}`)).toEqual([
      'GET /orders/:orderId OrderApi.one',
      'POST /orders OrderApi.create',
    ]);
    const errors = listOf('errors', [manifest]);
    expect(errors).toBeDefined();
    if (errors === undefined) {
      return;
    }
    const table = renderListing(errors);
    expect(table.split('\n')[0]).toBe(
      'package      error             extends        message                                      fqn',
    );
    expect(JSON.parse(renderListing(errors, 'json'))).toEqual([
      {
        package: '@acme/sales',
        error: 'OrderLockedError',
        extends: 'ConflictError',
        message: 'Order {{orderId}} is locked by {{lockedBy}}',
        fqn: 'com.acme.sales.OrderLockedError',
      },
    ]);
    expect(renderListing(errors, 'md').split('\n')[1]).toBe('| --- | --- | --- | --- | --- |');
    expect(listOf('nothing', [manifest])).toBeUndefined();
    expect(listOf('all', [manifest])?.rows).toHaveLength(manifest.entries.length);
  });
});

describe('[1.3] checks', () => {
  it('[1.3.1] missing texts, file suffixes and the config folder', () => {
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
    expect(
      manifestProblems(dir, readManifest(dir))
        .map((p) => `${p.rule} ${p.file} ${p.message}`)
        .sort(),
    ).toEqual(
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

  it('[1.3.2] classes too large are warnings; claude-ignore sty.3 excuses one', () => {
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
    expect(sizes.map((p) => `${p.rule} ${p.file} ${p.message}`).sort()).toEqual([
      'sty.3.1 src/wide.controller.ts:5 WideController has 11 endpoints, more than 10; move some into a child class',
      'sty.3.2 src/wide.service.ts:4 WideService has 11 public methods, more than 10; split it into smaller classes',
    ]);
    expect(sizes.every((p) => p.isWarning === true)).toBe(true);
  });
});

describe('[1.4] project group', () => {
  it('[1.4.1] the manifest carries the project of the monorepo, or leyyo.project of the package', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-build-mono-'));
    const write = (file: string, json: unknown): string => {
      fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), JSON.stringify(json));
      return path.join(root, path.dirname(file));
    };
    try {
      write('gateway-mono/package.json', { name: '@acme/gateway-mono', workspaces: ['ws/*'] });
      const service = write('gateway-mono/ws/service/package.json', { name: '@acme/gs' });
      const other = write('gateway-mono/ws/ops/package.json', {
        name: '@acme/ops',
        leyyo: { project: 'ops' },
      });
      expect(readManifest(service).project).toBe('gateway');
      expect(readManifest(other).project).toBe('ops');
      expect(readManifest(makePackage({})).project).toBeUndefined();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
