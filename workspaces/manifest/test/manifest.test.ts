import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import {
  generateTypes,
  listOf,
  manifestProblems,
  readManifest,
  renderListing,
  type Manifest,
  type ManifestEntry,
} from '@leyyo/cli-manifest';

/** A package with the given files under `src`. */
function makePackage(
  files: Readonly<Record<string, string>>,
  json: Readonly<Record<string, unknown>> = {},
): string {
  const sources = Object.entries(files).map(([file, content]): [string, string] => [
    `src/${file}`,
    content,
  ]);
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3', ...json }),
    ...Object.fromEntries(sources),
  }).path;
}

const FILES: Readonly<Record<string, string>> = {
  'leyyo/namespace.ts':
    "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
  'errors/order-locked.error.ts': `
import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';
@ErrorDef(FQN, { message: 'Order {{orderId}} is locked by {{lockedBy}}' })
export class OrderLockedError extends ConflictError {}
`,
  'config/orders.config.ts': `
import { Config, Field, Secret } from '@leyyo/core';
@Config('velo.sales.OrdersConfig', { prefix: 'ORDERS' })
export class OrdersConfig {
  @Field('integer') timeoutMs = 3000;
  @Field('text') @Secret() apiKey!: string;
  @Field('leyyo.core.PlainText | undefined') note: string | undefined;
}
`,
  'order-status.ts': `
// leyyo-define:literal
const ITEMS = ['draft', 'in-progress'] as const;
export type OrderStatus = (typeof ITEMS)[number];
export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;
`,
  'literals.ts': `
import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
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
const identifyDef = defineEnricher({ fqn: 'velo.sales.Identify', contexts: ['http', 'event'], callback: () => undefined });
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
    "export enum PaymentMethod { Card = 'card', Bank = 'bank' }\ndefineEnum(PaymentMethod, 'velo.sales.PaymentMethod');\n",
  'order.ts':
    "@Dto()\nexport class OrderDto { @Field('text') id!: string; @Field('integer') total?: number; }\n",
};

describe('manifest', () => {
  test('[cli-t338] reads the classes with a role and the definitions of a package', () => {
    const manifest = readManifest(makePackage(FILES));
    testMatch.same(manifest.package, { name: '@acme/sales', version: '1.2.3' });
    assert.equal(manifest.fqnPrefix, 'velo.sales');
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
      fqn: 'velo.sales.OrderLockedError',
      // `@leyyo/core` is not installed beside the test package: named by its package.
      parent: '@leyyo/core/ConflictError',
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
      fqn: 'velo.sales.OrderStatus',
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
      fqn: 'velo.sales.Tag',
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

  test('[cli-t1096] the relations of a rule are read when its FQN is FQN.of(...), as from a text', () => {
    const relationsOf = (fqn: string): unknown =>
      readManifest(
        testKit.tempFolder({
          'package.json': JSON.stringify({ name: '@velo/sales' }),
          'src/leyyo/namespace.ts':
            "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
          'src/plate.ts': `import { defineValidator, ruleRelations } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
export const IsPlate = defineValidator({ fqn: ${fqn}, canonical: 'velo.sales.ToPlate', validate: () => true });
ruleRelations.cover(${fqn}, { rules: ['velo.sales.Trim'] });
`,
        }).path,
      ).ruleRelations;
    const written = relationsOf("'velo.sales.IsPlate'") as unknown[];
    assert.equal(written.length, 2);
    testMatch.same(relationsOf("FQN.of('IsPlate')"), written);
  });

  test('[cli-t339] a package without sources or an FQN scope has an empty manifest', () => {
    const dir = testKit.tempFolder({ 'package.json': '{}' }).path;
    testMatch.same(readManifest(dir), {
      version: 1,
      package: { name: path.basename(dir), version: undefined },
      fqnPrefix: undefined,
      entries: [],
      classes: {},
      usages: [],
      ruleRelations: [],
    });
  });
  test('[cli-t340] reads GraphQL resolvers with their fields', () => {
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
      listOf('resolver', [readManifest(dir)])?.rows.map((r) => r.slice(1, 4).concat(r[6] ?? '')),
      [
        ['query', 'orders', 'OrderResolver.orders', ''],
        ['mutation', 'closeOrder', 'OrderResolver.close', ''],
        ['field', 'OrderDto.customer', 'OrderResolver.customer', 'batch'],
        ['field', 'OrderDto.size', 'OrderResolver.count', ''],
      ],
    );
  });

  test('[cli-t341] a config section without a prefix reads the fields under their own keys', () => {
    const dir = makePackage({
      'config/platform.config.ts': `
import { Config, Field } from '@leyyo/core';
@Config('velo.shop.PlatformConfig', { prefix: '' })
export class PlatformConfig {
  @Field('leyyo.core.PlainText') nodeEnv = 'development';
  @Field('integer') deployRetries = 3;
}
`,
    });
    const entry = readManifest(dir).entries.find((e) => e.name === 'PlatformConfig');
    testMatch.same(
      entry?.fields?.map((f) => f.env),
      ['NODE_ENV', 'DEPLOY_RETRIES'],
    );
  });

  test('[cli-t778] a forkConfig section is a config entry: its FQN, prefix, fallback and the fields of the class it forks (cli-459)', () => {
    const dir = makePackage({
      'config/sftp-fields.dto.ts': `
import { Field } from '@leyyo/core';
export class SftpFields {
  @Field('leyyo.core.PlainText') host = 'localhost';
  @Field('integer') port = 22;
}
`,
      'config/sftp.config.ts': `
import { forkConfig, type ConfigClass } from '@leyyo/core';
import { SftpFields } from './sftp-fields.dto.ts';
export const SFTP_CONFIG = 'velo.files.SftpConfig';
/** The config of an SFTP bucket. */
export const SftpConfig: ConfigClass<SftpFields> = forkConfig(SftpFields, SFTP_CONFIG, {
  prefix: 'BUCKET_SFTP',
  fallback: 'LEGACY_SFTP',
});
`,
    });
    const entry = readManifest(dir).entries.find((e) => e.name === 'SftpConfig');
    testMatch.like(entry, {
      kind: 'config',
      fqn: 'velo.files.SftpConfig',
      prefix: 'BUCKET_SFTP',
      fallback: 'LEGACY_SFTP',
      parent: 'SftpFields',
      isFork: true,
      doc: 'The config of an SFTP bucket.',
    });
    testMatch.same(
      entry?.fields?.map((f) => f.env),
      ['BUCKET_SFTP_HOST', 'BUCKET_SFTP_PORT'],
    );
  });

  test('[cli-t977] a config section carries its path and key case, its @ConfigKey fields their mark and written key; a fork takes them from its own options, a section without them carries none', () => {
    const dir = makePackage({
      'config/work-orders.config.ts': `
import { Config, ConfigKey, Field, forkConfig } from '@leyyo/core';
const NAME = 'computed';
@Config('velo.mrp.WorkOrdersConfig', { prefix: 'MRP_ORDERS', path: 'mrp.work-orders', keyCase: 'kebab' })
export class WorkOrdersConfig {
  @ConfigKey() @Field('integer') maxBatch = 10;
  @ConfigKey('timeout') @Field('integer') timeoutMs = 34;
  @ConfigKey({ name: 'retry-count', validate: (v) => Number(v) < 9 }) @Field('integer') retries = 3;
  @ConfigKey({ validate: (v) => v !== '' }) @Field('leyyo.core.PlainText') zone = 'a';
  @ConfigKey(NAME) @Field('leyyo.core.PlainText') label = '';
  @Field('leyyo.core.PlainText') host = 'localhost';
}
export const PlantOrdersConfig = forkConfig(WorkOrdersConfig, 'velo.mrp.PlantOrdersConfig', {
  prefix: 'MRP_PLANT',
  path: 'mrp.plant-orders',
});
@Config('velo.mrp.PlainConfig', { prefix: 'MRP_PLAIN' })
export class PlainConfig {
  @Field('integer') size = 1;
}
`,
    });
    const entries = readManifest(dir).entries.filter((e) => e.kind === 'config');
    const keysOf = (name: string): unknown =>
      entries
        .find((e) => e.name === name)
        ?.fields?.map((f) => [f.name, f.env, f.isConfigKey, f.configKey]);
    testMatch.like(
      entries.find((e) => e.name === 'WorkOrdersConfig'),
      { configPath: 'mrp.work-orders', keyCase: 'kebab' },
    );
    testMatch.same(keysOf('WorkOrdersConfig'), [
      ['maxBatch', 'MRP_ORDERS_MAX_BATCH', true, undefined],
      ['timeoutMs', 'MRP_ORDERS_TIMEOUT_MS', true, 'timeout'],
      ['retries', 'MRP_ORDERS_RETRIES', true, 'retry-count'],
      ['zone', 'MRP_ORDERS_ZONE', true, undefined],
      // A key that is not written out is not carried: the field's name is not its key.
      ['label', 'MRP_ORDERS_LABEL', undefined, undefined],
      ['host', 'MRP_ORDERS_HOST', undefined, undefined],
    ]);
    // The fork: the fields of its base under its own prefix and path; no key case of its own.
    const fork = entries.find((e) => e.name === 'PlantOrdersConfig');
    testMatch.like(fork, { configPath: 'mrp.plant-orders', isFork: true });
    assert.equal(fork?.keyCase, undefined);
    testMatch.same(
      fork?.fields?.filter((f) => f.isConfigKey === true).map((f) => [f.env, f.configKey]),
      [
        ['MRP_PLANT_MAX_BATCH', undefined],
        ['MRP_PLANT_TIMEOUT_MS', 'timeout'],
        ['MRP_PLANT_RETRIES', 'retry-count'],
        ['MRP_PLANT_ZONE', undefined],
      ],
    );
    const plain = entries.find((e) => e.name === 'PlainConfig');
    assert.equal(plain?.configPath, undefined);
    assert.equal(plain?.keyCase, undefined);
    assert.ok(!JSON.stringify(plain).includes('onfigKey'), JSON.stringify(plain));
  });
});

describe('listings', () => {
  test('[cli-t342] config, routes and errors as a table, JSON and Markdown', () => {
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
    const routes = listOf('route', [manifest]);
    testMatch.same(
      routes?.rows.map((r) => `${r[1] ?? ''} ${r[2] ?? ''} ${r[3] ?? ''}`),
      ['GET /orders/:orderId OrderApi.one', 'POST /orders OrderApi.create'],
    );
    const errors = listOf('error', [manifest]);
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
        fqn: 'velo.sales.OrderLockedError',
      },
    ]);
    assert.equal(renderListing(errors, 'md').split('\n')[1], '| --- | --- | --- | --- | --- |');
    assert.equal(listOf('nothing', [manifest]), undefined);
    assert.equal(listOf('all', [manifest])?.rows.length, manifest.entries.length);
  });
});

describe('checks', () => {
  const TEXT_FILES: Readonly<Record<string, string>> = {
    ...FILES,
    // An error next to the main class of its file stays there (fil.1.4).
    'container.ts':
      "export class Container {}\n@ErrorDef({ fqn: FQN.of('ProviderError') })\nexport class ProviderError extends BaseError {}\n",
    'orders-config.ts':
      "@Config('velo.sales.MoreConfig', { prefix: 'MORE' })\nexport class MoreConfig {}\n",
    'assets/i18n/en.json': JSON.stringify({
      'velo.sales.error': { OrderLockedError: 'Order {{orderId}} is locked' },
      'velo.sales.OrderStatus': { draft: 'Draft' },
    }),
  };
  const problemsOf = (dir: string): string[] =>
    manifestProblems(dir, readManifest(dir))
      .map((p) => `${p.rule} ${p.file} ${p.message}`)
      .sort();
  const LITERAL_PROBLEMS = [
    'txt.1.5 src/assets/i18n/en.json no text for OrderStatus values in-progress under "velo.sales.OrderStatus"',
    'txt.1.5 src/assets/i18n/en.json no text for PaymentMethod values card, bank under "velo.sales.PaymentMethod"',
  ];
  const ERROR_PROBLEMS = [
    'txt.1.5 src/assets/i18n/en.json no text for validator IsEven under "velo.sales.error"',
    'txt.1.5 src/assets/i18n/en.json no text for error ProviderError under "velo.sales.error"',
  ];

  test('[cli-t1222] the texts of a literal whose list another package exports may stand in that package', () => {
    const root = testKit.tempFolder({
      'types/package.json': JSON.stringify({ name: '@acme/types', version: '1.0.0' }),
      'types/src/index.ts': "export const KindItems = ['new', 'old', 'lost'] as const;\n",
      'types/src/assets/i18n/en.json': JSON.stringify({ 'velo.app.Kind': { new: 'New' } }),
      'app/package.json': JSON.stringify({
        name: '@acme/app',
        version: '1.0.0',
        dependencies: { '@acme/types': '*', '@acme/gone': '*' },
      }),
      'app/src/assets/i18n/en.json': JSON.stringify({ 'velo.app.Kind': { old: 'Old' } }),
      'app/src/literals.ts':
        "import { KindItems } from '@acme/types';\ndefineLiteral(KindItems, 'velo.app.Kind');\n",
    }).path;
    fs.mkdirSync(path.join(root, 'app/node_modules/@acme'), { recursive: true });
    fs.symlinkSync(path.join(root, 'types'), path.join(root, 'app/node_modules/@acme/types'));
    assert.deepEqual(problemsOf(path.join(root, 'app')), [
      'txt.1.5 src/assets/i18n/en.json no text for Kind values lost under "velo.app.Kind"',
    ]);
  });

  test('[cli-t770] an app without the i18n packages needs no texts of its errors and validators; one with them does', () => {
    testMatch.same(
      problemsOf(makePackage(TEXT_FILES, { keywords: ['x-bare-app'] })),
      [...LITERAL_PROBLEMS].sort(),
    );
    testMatch.same(
      problemsOf(
        makePackage(TEXT_FILES, {
          keywords: ['x-bare-app'],
          dependencies: { '@leyyo/common-i18n': '^2.0.0' },
        }),
      ),
      [...LITERAL_PROBLEMS, ...ERROR_PROBLEMS].sort(),
    );
  });

  test('[cli-t343] missing texts; file names are rules of @leyyo/cli-eslint', () => {
    const dir = makePackage(TEXT_FILES, { keywords: ['x-be-component'] });
    testMatch.same(problemsOf(dir), [...ERROR_PROBLEMS, ...LITERAL_PROBLEMS].sort());
  });
});

describe('project group', () => {
  test('[cli-t344] the manifest carries the project of the monorepo, or leyyo.project of the package', () => {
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

describe('FQN constants', () => {
  test('[cli-t489] a section names its FQN with a const of its file or of another file', () => {
    const dir = makePackage({
      'leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'config/kafka.config.ts': `
import { Config, Field } from '@leyyo/core';
export const SALES_KAFKA_CONFIG = 'velo.sales.SalesKafkaConfig';
@Config(SALES_KAFKA_CONFIG, { prefix: 'SALES_KAFKA' })
export class SalesKafkaConfig {
  @Field('leyyo.core.PlainText') brokers!: string;
}
`,
      'tokens.ts': `
import { FQN } from './leyyo/namespace.ts';
export const SALES_SETTINGS = FQN.of('SalesSettings');
export const ORDER_LOCKED = 'velo.sales.OrderLockedError' as const;
`,
      'settings/sales.settings.ts': `
import { Field, Settings } from '@leyyo/core';
import { SALES_SETTINGS as TOKEN } from '../tokens.ts';
@Settings(TOKEN)
export class SalesSettings {
  @Field('integer') batchSize = 500;
}
`,
      'errors/order-locked.error.ts': `
import { ConflictError, ErrorDef } from '@leyyo/core';
import { ORDER_LOCKED } from '../tokens.ts';
const LOCKED = ORDER_LOCKED;
@ErrorDef(LOCKED, { message: 'Order {{orderId}} is locked' })
export class OrderLockedError extends ConflictError {}
`,
    });
    const byName = Object.fromEntries(readManifest(dir).entries.map((e) => [e.name, e.fqn]));
    testMatch.like(byName, {
      SalesKafkaConfig: 'velo.sales.SalesKafkaConfig',
      SalesSettings: 'velo.sales.SalesSettings',
      OrderLockedError: 'velo.sales.OrderLockedError',
    });
  });

  test('[cli-t490] a name of another package, a let or a parameter leaves the FQN missing', () => {
    const dir = makePackage({
      'config/remote.config.ts': `
import { Config, Field } from '@leyyo/core';
import { REMOTE_CONFIG } from '@acme/remote';
@Config(REMOTE_CONFIG, { prefix: 'REMOTE' })
export class RemoteConfig {
  @Field('leyyo.core.PlainText') url!: string;
}
`,
      'config/changing.config.ts': `
import { Config, Field } from '@leyyo/core';
let CHANGING = 'velo.sales.ChangingConfig';
@Config(CHANGING, { prefix: 'CHANGING' })
export class ChangingConfig {
  @Field('leyyo.core.PlainText') url!: string;
}
`,
      'local.ts': "export const REMOTE_CONFIG = 'velo.sales.NotThisOne';\n",
    });
    const byName = Object.fromEntries(readManifest(dir).entries.map((e) => [e.name, e]));
    assert.equal(byName['RemoteConfig']?.fqn, undefined);
    assert.equal(byName['ChangingConfig']?.fqn, undefined);
  });
});

describe('docs', () => {
  test('[cli-t491] every entry carries the first sentence of its JSDoc', () => {
    const dir = makePackage({
      'leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'errors/order-locked.error.ts': `
import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';
/**
 * An order another user is editing, e.g. in the back office.
 * It is told apart from {@link OrderGoneError} by its status.
 * @see OrderGoneError
 */
@ErrorDef(FQN, { message: 'Order {{orderId}} is locked' })
export class OrderLockedError extends ConflictError {}
`,
      'config/orders.config.ts': `
import { Config, Field } from '@leyyo/core';
/**
 * The orders, \`ORDERS_*\`: read like \`@Config(FQN) class X { @Field('text') a!: string }\`.
 * More here.
 */
@Config('velo.sales.OrdersConfig', { prefix: 'ORDERS' })
export class OrdersConfig {
  @Field('integer') timeoutMs = 3000;
}
`,
      'validators/is-even.ts': `
/** An even number! Odd ones fail. */
export const IsEven = defineValidator({ fqn: FQN.of('IsEven'), message: 'Must be even', check: () => undefined });
`,
      'decorators/tag.ts': `
/** Definition of \`@Tag\`. */
const tagDef = builtin('velo.sales.Tag', () =>
  registry.define<string>({ fqn: FQN.of('Tag'), targets: ['method'] }),
);
/** Groups endpoints in the document */
export const Tag = tagDef.factory((label: string) => tagDef.decorate(label));
`,
      'middleware/check.ts': `
const def = defineCheck({ fqn: FQN.of('Signed'), contexts: ['http'], callback: () => undefined });
/** Refuses a call without a signature. */
export const Signed = def.factory(() => def.decorate());
`,
      'order-status.ts': `
// leyyo-define:literal
const ITEMS = ['draft', 'in-progress'] as const;
/** Where an order stands: \`draft\` or \`in-progress\`. */
export type OrderStatus = (typeof ITEMS)[number];
export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;
`,
      'literals.ts': `
import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { OrderStatusItems } from './order-status.ts';
defineLiteral(OrderStatusItems, FQN.of('OrderStatus'));
`,
      'payment.ts': `
/** How an order is paid. */
export enum PaymentMethod { Card = 'card', Bank = 'bank' }
defineEnum(PaymentMethod, 'velo.sales.PaymentMethod');
`,
    });
    const byName = Object.fromEntries(readManifest(dir).entries.map((e) => [e.name, e.doc]));
    testMatch.like(byName, {
      OrderLockedError: 'An order another user is editing, e.g. in the back office.',
      OrdersConfig:
        "The orders, `ORDERS_*`: read like `@Config(FQN) class X { @Field('text') a!: string }`.",
      IsEven: 'An even number!',
      Tag: 'Groups endpoints in the document',
      Signed: 'Refuses a call without a signature.',
      OrderStatus: 'Where an order stands: `draft` or `in-progress`.',
      PaymentMethod: 'How an order is paid.',
    });
  });

  test('[cli-t492] an entry without a JSDoc has no doc; a Live plug never borrows one', () => {
    const dir = makePackage({
      'order.ts': `
// A line comment, not a JSDoc.
@Dto()
export class OrderDto { @Field('text') id!: string; }
`,
      'main.ts': `
import { wsLive } from '@leyyo/websocket-live';
/** The application. */
export const app = server.ws({ plugs: [wsLive({ calls: true })] });
`,
      'links.ts': `
/**
 * See {@link OrderDto | the order} and {@link OrderDto}.
 */
@Dto()
export class LinkDto { @Field('text') id!: string; }
`,
    });
    const entries = readManifest(dir).entries;
    assert.equal(entries.find((e) => e.name === 'OrderDto')?.doc, undefined);
    assert.equal(entries.find((e) => e.kind === 'ws-live')?.doc, undefined);
    assert.equal(entries.find((e) => e.name === 'LinkDto')?.doc, 'See the order and OrderDto.');
  });
});

describe('deprecations', () => {
  test('[cli-t570] the manifest records @Deprecated classes and members, deprecated literal values and config aliases, and lone JSDoc tags', () => {
    const dir = makePackage({
      'leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'order.service.ts': `
import { Deprecated, Fqn, Injectable } from '@leyyo/core';
import { Deprecated as Old } from '@leyyo/doc';
import { FQN } from './leyyo/namespace.ts';
/** Places orders. */
@Fqn(FQN)
@Injectable()
export class OrderService {
  /**
   * Places an order.
   * @deprecated Since 2.4, removed in 3.0: use place.
   */
  @Deprecated({ since: '2.4', removeIn: '3.0', use: 'OrderService.place', deprecatedAt: '2026-12-01', sunset: '2027-06-01' })
  create(): void {}
  /** No tag. */
  @Deprecated({ since: '2.4', removeIn: '3.0' })
  get total(): number { return 0; }
  /** @deprecated Only the tag. */
  cancel(): void {}
  /** A decorator of another package does not count. */
  @Old()
  archive(): void {}
  /** @deprecated A private member is never recorded. */
  private _hidden(): void {}
  place(): void {}
}
/** @deprecated Since 2.0, removed in 3.0. */
@Deprecated({ since: '2.0', removeIn: '3.0' })
export class LegacyHelper {}
`,
      'order-status.ts': `
// leyyo-define:literal
const ITEMS = ['draft', 'legacy-hold'] as const;
export type OrderStatus = (typeof ITEMS)[number];
export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;
`,
      'literals.ts': `
import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { OrderStatusItems } from './order-status.ts';
defineLiteral(OrderStatusItems, FQN.of('OrderStatus'), {
  deprecated: { 'legacy-hold': { since: '2.4', removeIn: '3.0', use: 'draft' } },
});
`,
      'pg.config.ts': `
import { Alias, Config, Field } from '@leyyo/core';
@Config('velo.sales.PgConfig', { prefix: 'PG' })
export class PgConfig {
  @Alias('PG_HOSTNAME', { deprecated: { since: '2.4', removeIn: '3.0' } })
  @Field('text') host = 'localhost';
  @Alias('PGPORT') @Field('integer') port = 5432;
}
`,
    });
    const manifest = readManifest(dir);
    const list = manifest.deprecations ?? [];
    testMatch.same(
      list.map((d) => [d.fqn, d.kind, d.isDecorated, d.isTagged]),
      [
        ['LegacyHelper', 'class', true, true],
        ['velo.sales.OrderService.cancel', 'method', false, true],
        ['velo.sales.OrderService.create', 'method', true, true],
        ['velo.sales.OrderService.total', 'getter', true, false],
        ['velo.sales.OrderStatus#legacy-hold', 'literal-value', true, undefined],
        ['velo.sales.PgConfig.host#PG_HOSTNAME', 'config-alias', true, undefined],
      ],
    );
    testMatch.like(
      list.find((d) => d.fqn === 'velo.sales.OrderService.create'),
      {
        since: '2.4',
        removeIn: '3.0',
        use: 'OrderService.place',
        deprecatedAt: '2026-12-01',
        sunset: '2027-06-01',
        file: 'src/order.service.ts',
      },
    );
    testMatch.like(
      list.find((d) => d.kind === 'literal-value'),
      { since: '2.4', removeIn: '3.0', use: 'draft', file: 'src/literals.ts' },
    );
    assert.equal(
      readManifest(makePackage({ 'a.ts': 'export class A {}\n' })).deprecations,
      undefined,
    );
  });

  test('[cli-t691] a part of a deprecation that is no string literal is missing, never guessed', () => {
    const dir = makePackage({
      'leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'order.service.ts': `
import { Deprecated, Fqn, Injectable } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
const SINCE = '2.4';
const major = 3;
@Fqn(FQN)
@Injectable()
export class OrderService {
  @Deprecated({ since: SINCE, removeIn: \`\${major}.0\`, use: 'OrderService.place', sunset: String(2027) })
  create(): void {}
  place(): void {}
}
`,
    });
    const [only, ...rest] = readManifest(dir).deprecations ?? [];
    testMatch.same(rest, []);
    assert.ok(only !== undefined);
    assert.equal(only.fqn, 'velo.sales.OrderService.create');
    assert.equal(only.use, 'OrderService.place');
    for (const part of ['since', 'removeIn', 'sunset', 'deprecatedAt'] as const) {
      assert.equal(only[part], undefined, part);
    }
  });
});

describe('driver directions', () => {
  test('[cli-t760] a controller made by rules lists the routes of each rule below its path (cli-706)', () => {
    const dir = makePackage({
      'crud.rule.ts': `
import { defineRule, Input, Output } from '@leyyo/core';
import { Delete, Get, Post } from '@leyyo/common-http';
export const Crud = defineRule('velo.sales.Crud', (o: { dto: unknown }, Base) => {
  class CrudApi extends Base {
    @Get() @Output('unknown') list(): unknown[] { return []; }
    @Post() @Input(o.dto) create(input: object): object { return input; }
    @Delete('/:id') remove(): void {}
  }
  return CrudApi;
});
`,
      'counted.rule.ts': `
import { defineRule } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
export const Counted = defineRule('velo.sales.Counted', (_o: object, Base) =>
  class extends Base {
    @Get('/count') count(): number { return 0; }
  },
);
`,
      'bikes.controller.ts': `
import { rules } from '@leyyo/core';
import { Controller } from '@leyyo/server';
import { Get } from '@leyyo/common-http';
import { Crud } from './crud.rule.ts';
import { Counted } from './counted.rule.ts';
@Controller({ path: '/bikes' })
export class BikesController extends rules(Crud({ dto: 'x' }), Counted({})) {
  @Get('/all') list(): unknown[] { return []; }
  remove(): void {}
}
`,
    });
    const bikes = readManifest(dir).entries.find((e) => e.name === 'BikesController');
    testMatch.same(
      bikes?.routes?.map((r) => `${r.verb} ${r.path} ${r.member} ${r.input ?? '-'}`),
      [
        // The rules' routes, without the two the class replaces: its own list, and remove as plain
        // TypeScript (no route).
        'POST /bikes create o.dto',
        'GET /bikes/count count -',
        'GET /bikes/all list -',
      ],
    );
  });

  test('[cli-t663] a driver carries the inbound, outbound or mixed of its static direction or of its base; a class without one gets none', () => {
    const manifest = readManifest(
      makePackage({
        'base.ts': `
import type { ConnectionDirection } from '@leyyo/core';
export abstract class QueueBase { static direction: ConnectionDirection = 'mixed'; }
export class QueueRedis extends QueueBase { static create() { return 1; } }
export class QueueSqs extends QueueBase {
  static override direction = 'outbound' as const;
  static create() { return 1; }
}
`,
        'server.ts': `
import { QueueBase as Base } from './base.ts';
export class QueueServer extends Base {
  static override direction: ConnectionDirection = 'inbound';
  static create() { return 1; }
}
export class Plain { static create() { return 1; } }
export class MailProvider extends Provider<unknown> { static create() { return 1; } }
export class PushProvider extends Provider<unknown> {
  static direction: ConnectionDirection = 'outbound';
  static create() { return 1; }
}
`,
      }),
    );
    const of = (name: string): Record<string, unknown> | undefined => {
      const e = manifest.entries.find((x) => x.name === name);
      return e === undefined ? undefined : { kind: e.kind, direction: e.direction };
    };
    testMatch.same(of('QueueRedis'), { kind: 'driver', direction: 'mixed' });
    testMatch.same(of('QueueSqs'), { kind: 'driver', direction: 'outbound' });
    testMatch.same(of('QueueServer'), { kind: 'driver', direction: 'inbound' });
    testMatch.same(of('PushProvider'), { kind: 'provider', direction: 'outbound' });
    // Without a static direction: a provider has none, any other class is no driver.
    testMatch.same(of('MailProvider'), { kind: 'provider', direction: undefined });
    assert.equal(of('Plain'), undefined);
    // An abstract base is no driver.
    assert.equal(of('QueueBase'), undefined);
  });

  test('[cli-t664] the direction of a base in an installed package: its src when linked, else the js of its dist', () => {
    const root = testKit.tempFolder({
      'linked/package.json': JSON.stringify({ name: '@acme/broker', version: '1.0.0' }),
      'linked/src/index.ts': "export { BrokerBase } from './base.ts';\n",
      'linked/src/base.ts':
        "export abstract class BrokerBase { static direction: ConnectionDirection = 'mixed'; }\n",
      'app/package.json': JSON.stringify({ name: '@acme/broker-kafka', version: '1.0.0' }),
      'app/node_modules/@acme/mqtt/package.json': JSON.stringify({
        name: '@acme/mqtt',
        version: '1.0.0',
      }),
      'app/node_modules/@acme/mqtt/dist/index.js': "export * from './broker.js';\n",
      'app/node_modules/@acme/mqtt/dist/broker.js':
        "export class MqttBrokerProvider extends Provider {\n  static direction = 'inbound';\n}\n",
      'app/src/kafka.ts': `
import { BrokerBase } from '@acme/broker';
export class BrokerKafka extends BrokerBase<Client> { static create() { return 1; } }
`,
      'app/src/aedes.ts': `
import { MqttBrokerProvider } from '@acme/mqtt/testing';
export class AedesProvider extends MqttBrokerProvider<Aedes> { static create() { return 1; } }
`,
      'app/src/missing.ts': `
import { NatsBase } from '@acme/nats';
export class BrokerNats extends NatsBase { static create() { return 1; } }
`,
    }).path;
    fs.mkdirSync(path.join(root, 'app/node_modules/@acme'), { recursive: true });
    fs.symlinkSync(path.join(root, 'linked'), path.join(root, 'app/node_modules/@acme/broker'));
    const manifest = readManifest(path.join(root, 'app'));
    testMatch.like(
      manifest.entries.find((e) => e.name === 'BrokerKafka'),
      { kind: 'driver', direction: 'mixed', parent: '@acme/broker/BrokerBase<Client>' },
    );
    testMatch.like(
      manifest.entries.find((e) => e.name === 'AedesProvider'),
      { kind: 'provider', direction: 'inbound' },
    );
    // A base that is not installed says nothing.
    assert.equal(
      manifest.entries.find((e) => e.name === 'BrokerNats'),
      undefined,
    );
  });

  test('[cli-t1220] the values of a literal and an enum are read from the package that exports the list: its sources when it is linked, its declaration files when it is installed', () => {
    const list = (values: string): string => `
// leyyo-define:literal
const ITEMS = ${values} as const;
export type Kind = (typeof ITEMS)[number];
export const KindItems: readonly [Kind, ...Kind[]] = ITEMS;
`;
    const root = testKit.tempFolder({
      'linked/package.json': JSON.stringify({ name: '@acme/types', version: '1.0.0' }),
      'linked/src/index.ts':
        "export { KindItems } from './kind.ts';\nexport { Way } from './way.ts';\n",
      'linked/src/kind.ts': list("['new', 'old']"),
      'linked/src/way.ts': "export enum Way { In = 'in', Out = 'out' }\n",
      'app/package.json': JSON.stringify({ name: '@acme/app', version: '1.0.0' }),
      'app/node_modules/@acme/far/package.json': JSON.stringify({
        name: '@acme/far',
        version: '1.0.0',
        exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
      }),
      'app/node_modules/@acme/far/dist/index.d.ts': `
export { ZoneItems } from './zone.js';
export type { Zone } from './zone.js';
export { PlaceItems } from './place.js';
export declare enum Side { Left = "left", Right = "right" }
export declare const OpenItems: readonly string[];
`,
      'app/node_modules/@acme/far/dist/zone.d.ts': `
declare const ITEMS: readonly ["west", "east", "a-b"];
export type Zone = (typeof ITEMS)[number];
export declare const ZoneItems: readonly [Zone, ...Zone[]];
export {};
`,
      'app/node_modules/@acme/far/dist/place.d.ts': `
import type { Zone } from './zone.js';
export declare const PlaceItems: readonly (Zone | "sea")[];
`,
      'app/src/literals.ts': `
import { defineEnum, defineLiteral } from '@leyyo/core';
import { KindItems as Kinds, Way } from '@acme/types';
import { OpenItems, PlaceItems, Side, ZoneItems } from '@acme/far';
import { GoneItems } from '@acme/gone';
defineLiteral(Kinds, 'velo.app.Kind');
defineLiteral([...Kinds, 'lost'], 'velo.app.MoreKind');
defineEnum(Way, 'velo.app.Way');
defineEnum(Side, 'velo.app.Side');
defineLiteral(ZoneItems, 'velo.app.Zone');
defineLiteral(PlaceItems, 'velo.app.Place');
defineLiteral(OpenItems, 'velo.app.Open');
defineLiteral([...OpenItems, 'x'], 'velo.app.MoreOpen');
defineLiteral(GoneItems, 'velo.app.Gone');
`,
      // A list of the package with the name of the imported one is not taken for it.
      'app/src/gone.ts': list("['mine']").replaceAll('Kind', 'Open'),
    }).path;
    fs.mkdirSync(path.join(root, 'app/node_modules/@acme'), { recursive: true });
    fs.symlinkSync(path.join(root, 'linked'), path.join(root, 'app/node_modules/@acme/types'));
    const { entries } = readManifest(path.join(root, 'app'));
    testMatch.same(Object.fromEntries(entries.map((e) => [e.fqn, e.values])), {
      'velo.app.Kind': ['new', 'old'],
      'velo.app.MoreKind': ['new', 'old', 'lost'],
      'velo.app.Way': ['in', 'out'],
      'velo.app.Side': ['left', 'right'],
      'velo.app.Zone': ['west', 'east', 'a-b'],
      'velo.app.Place': ['west', 'east', 'a-b', 'sea'],
      // A list of any strings, and one of a package that is not there: not told, never empty.
      'velo.app.Open': undefined,
      'velo.app.MoreOpen': undefined,
      'velo.app.Gone': undefined,
    });
  });

  test('[cli-t665] a static direction not written as one of the literals gives no direction, stops the search and is a warning of leyyo extract', () => {
    const dir = makePackage({
      'base.ts': `
const OUT = 'outbound';
export abstract class CacheBase { static direction: ConnectionDirection = 'outbound'; }
export class CacheRedis extends CacheBase {
  static override direction: ConnectionDirection = OUT;
  static create() { return 1; }
}
export class CacheMemory extends CacheBase {
  static override direction = 'both';
  static create() { return 1; }
}
`,
    });
    const manifest = readManifest(dir);
    for (const name of ['CacheRedis', 'CacheMemory']) {
      const entry = manifest.entries.find((e) => e.name === name);
      testMatch.like(entry, { kind: 'driver' });
      assert.equal(entry?.direction, undefined, name);
    }
    testMatch.same(
      generateTypes(dir, []).warnings.filter((w) => w.member === 'direction'),
      [
        {
          file: 'src/base.ts',
          line: 5,
          class: 'CacheRedis',
          member: 'direction',
          message:
            "static direction of CacheRedis is not written as 'inbound', 'outbound' or 'mixed' (OUT); the manifest leaves its direction out",
        },
        {
          file: 'src/base.ts',
          line: 9,
          class: 'CacheMemory',
          member: 'direction',
          message:
            "static direction of CacheMemory is not written as 'inbound', 'outbound' or 'mixed' ('both'); the manifest leaves its direction out",
        },
      ],
    );
  });
});

describe('class decorators of the package', () => {
  test('[cli-t799] a class gets the stereotype of a class decorator of the package, also written as def.decorate()', () => {
    const dir = makePackage({
      'hosts.ts': `import { builtin, defineHost, Fqn, registry } from '@leyyo/core';

const hostDef = builtin('velo.sales.CallsHost', () =>
  defineHost({ fqn: 'velo.sales.CallsHost', context: 'http' }),
);
export const Jobs = defineHost({ fqn: 'velo.sales.Jobs', stereotype: 'service' });
export const Store = registry.define({ fqn: 'velo.sales.Store', stereotype: 'service' });
export const Note = registry.define({ fqn: 'velo.sales.Note' });

@Fqn('velo.sales.Calls')
@hostDef.decorate()
class Calls {}

@Jobs()
export class NightlyJobs {}

@Store()
export class OrderStore {
  find(): void {}
}

@Note()
export class Noted {}
`,
    });
    const entries = readManifest(dir).entries;
    const kinds = Object.fromEntries(
      entries
        .filter((e) => ['Calls', 'NightlyJobs', 'OrderStore', 'Noted'].includes(e.name))
        .map((e) => [e.name, e.kind]),
    );
    testMatch.same(kinds, { Calls: 'host', NightlyJobs: 'service', OrderStore: 'service' });
    testMatch.like(
      entries.find((e) => e.name === 'Calls'),
      { fqn: 'velo.sales.Calls', isExported: false },
    );
    testMatch.like(
      entries.find((e) => e.name === 'OrderStore'),
      { methods: ['find'] },
    );
    testMatch.same(
      entries.filter((e) => e.kind === 'decorator').map((e) => [e.name, e.stereotype]),
      [
        ['hostDef', 'host'],
        ['Jobs', 'service'],
        ['Note', undefined],
        ['Store', 'service'],
      ],
    );
  });
  test('[cli-t881] a remote that extends remoteContract.of(<Api>) names its contract, as one that extends it', () => {
    const dir = makePackage({
      'leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'order.api.ts': `
import { Get, HttpApi } from '@leyyo/common-http';
import { contract, Fqn } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Fqn(FQN)
@HttpApi('/orders')
export class OrderApi {
  @Get()
  list(): Promise<string[]> {
    return contract();
  }
}
`,
      'order.remote.ts': `
import { Remote, remoteContract } from '@leyyo/http';
import { OrderApi } from './order.api.ts';
@Remote({ baseUrl: 'http://orders' })
export class OrderRemote extends remoteContract.of(OrderApi) {}
`,
      'plain.remote.ts': `
import { Remote } from '@leyyo/http';
import { OrderApi } from './order.api.ts';
@Remote({ baseUrl: 'http://orders' })
export class PlainRemote extends OrderApi {}
`,
      'calls.remote.ts': `
import { Get, Timeout } from '@leyyo/common-http';
import { contract } from '@leyyo/core';
import { Remote, remoteContract } from '@leyyo/http';
import { OrderApi } from './order.api.ts';
class OrderCalls extends OrderApi {
  @Timeout(10000)
  override list(): Promise<string[]> {
    return contract();
  }
}
@Remote({ baseUrl: 'http://orders' })
export class CallsRemote extends remoteContract.of(OrderCalls) {}
`,
      'other.remote.ts': `
import { Remote } from '@leyyo/http';
import { OrderApi } from './order.api.ts';
const wrap = { of: <T>(value: T): T => value };
@Remote({ baseUrl: 'http://orders' })
export class OtherRemote extends wrap.of(OrderApi) {}
`,
    });
    const manifest = readManifest(dir);
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    testMatch.like(byName['OrderRemote'], { kind: 'remote', contract: 'OrderApi' });
    testMatch.like(byName['PlainRemote'], { kind: 'remote', contract: 'OrderApi' });
    // The class between the two is what the remote names; another call stays as it is written.
    testMatch.like(byName['CallsRemote'], { kind: 'remote', contract: 'OrderCalls' });
    testMatch.like(byName['OtherRemote'], { kind: 'remote', contract: 'wrap.of(OrderApi)' });
    // What is written after `extends` stays in `parent`.
    assert.equal(byName['OrderRemote']?.parent, 'remoteContract.of(OrderApi)');
    const parentOf = (cls: string): string | undefined =>
      manifest.usages?.find((u) => u.class === cls && u.target === 'class')?.parent;
    assert.equal(parentOf('OrderRemote'), 'OrderApi');
    assert.equal(parentOf('PlainRemote'), 'OrderApi');
    assert.equal(parentOf('CallsRemote'), 'OrderCalls');
    const rows = listOf('remote', [manifest])?.rows.map((r) => r.slice(1, 3));
    testMatch.same(rows, [
      ['CallsRemote', 'OrderCalls'],
      ['OrderRemote', 'OrderApi'],
      ['OtherRemote', 'wrap.of(OrderApi)'],
      ['PlainRemote', 'OrderApi'],
    ]);
  });

  test('[cli-t896] a remote whose baseUrl reads a config section names the section and the field; any other form names none', () => {
    const dir = makePackage({
      'order-remote.config.ts': `
import { Config, Field } from '@leyyo/core';
@Config('velo.sales', { prefix: 'ORDER_REMOTE' })
export class OrderRemoteConfig {
  @Field('leyyo.core.PlainText')
  baseUrl!: string;
}
`,
      'order.remote.ts': `
import { config } from '@leyyo/core';
import { Remote } from '@leyyo/http';
import { OrderRemoteConfig } from './order-remote.config.ts';
import { OrderApi } from './order.api.ts';
@Remote({ baseUrl: () => config.get(OrderRemoteConfig).baseUrl, timeoutMs: 5000 })
export class OrderRemote extends OrderApi {}
@Remote({ baseUrl: 'http://orders' })
export class FixedRemote extends OrderApi {}
@Remote({ baseUrl: () => \`\${config.get(OrderRemoteConfig).baseUrl}/v2\` })
export class BuiltRemote extends OrderApi {}
`,
    });
    const byName = Object.fromEntries(readManifest(dir).entries.map((e) => [e.name, e]));
    testMatch.same(byName['OrderRemote']?.baseUrlConfig, {
      section: 'OrderRemoteConfig',
      field: 'baseUrl',
    });
    assert.equal(byName['FixedRemote']?.baseUrlConfig, undefined);
    assert.equal(byName['BuiltRemote']?.baseUrlConfig, undefined);
    // The key of the field is in the section's entry: what leyyo dev gives the address through.
    assert.equal(
      byName['OrderRemoteConfig']?.fields?.find((f) => f.name === 'baseUrl')?.env,
      'ORDER_REMOTE_BASE_URL',
    );
  });

  test('[cli-t1051] a public property without a decorator beside @Field fields is a warning of leyyo extract; private, static and declared ones are not (nvl-1029)', () => {
    const dir = makePackage({
      'bike.dto.ts': `
export class NewBikeDto {
  @Field('leyyo.core.PlainText')
  name!: string;
  /** The color. */
  color!: string;
  private _seen = 0;
  #mark = 1;
  protected kept = 2;
  static count = 0;
  declare extra: string;
  @Exclude()
  note?: string;
}
export class Plain {
  color!: string;
}
`,
    });
    testMatch.same(
      generateTypes(dir, []).warnings.filter((w) => w.message.includes('has no field decorator')),
      [
        {
          file: 'src/bike.dto.ts',
          line: 6,
          class: 'NewBikeDto',
          member: 'color',
          message:
            'NewBikeDto.color has no field decorator, where the other fields of NewBikeDto have @Field: an input drops it and an answer that needs it fails; add @Field(...), or make it private',
        },
      ],
    );
  });

  test('[cli-t1076] two classes with @Field fields, one name and no FQN are a warning of leyyo extract that names the other file; with @Fqn they are not (nvl-1025)', () => {
    const fields = `{
  @Field('leyyo.core.PlainText')
  street!: string;
}
`;
    const dir = makePackage({
      'billing/address.ts': `export class Address ${fields}`,
      'shipping/address.ts': `export class Address ${fields}`,
      'named/billing.ts': `@Fqn(FQN.of('billing.Contact'))\nexport class Contact ${fields}`,
      'named/shipping.ts': `@Fqn(FQN.of('shipping.Contact'))\nexport class Contact ${fields}`,
    });
    const message = (other: string): string =>
      `Address has no FQN, and neither has the Address of ${other}: a document that reaches both is refused (leyyo.core.contract.name-clash); give each @Fqn(FQN), or rename one`;
    testMatch.same(
      generateTypes(dir, [])
        .warnings.filter((w) => w.message.includes('has no FQN, and neither'))
        .sort((a, b) => a.file.localeCompare(b.file)),
      [
        {
          file: 'src/billing/address.ts',
          line: 1,
          class: 'Address',
          member: undefined,
          message: message('src/shipping/address.ts'),
        },
        {
          file: 'src/shipping/address.ts',
          line: 1,
          class: 'Address',
          member: undefined,
          message: message('src/billing/address.ts'),
        },
      ],
    );
  });

  test('[cli-t1056] a decorator of a package put on a target it does not take is a problem of leyyo extract; a name two packages define with other targets is not read (nvl-1062)', () => {
    const decorator = (name: string, targets: string[]): ManifestEntry => ({
      kind: 'decorator',
      name,
      fqn: `acme.http.${name}`,
      file: 'src/decorators.ts',
      line: 1,
      isExported: true,
      targets,
    });
    const http: Manifest = {
      version: 1,
      package: { name: '@acme/http', version: '1.0.0' },
      fqnPrefix: 'acme.http',
      entries: [
        decorator('Get', ['method']),
        decorator('Controller', ['class']),
        decorator('Duration', ['method']),
      ],
      classes: {},
    };
    const other: Manifest = {
      ...http,
      package: { name: '@acme/other', version: '1.0.0' },
      entries: [decorator('Duration', ['class'])],
    };
    const dir = makePackage({
      'bikes.controller.ts': `
import { Controller, Duration, Get } from '@acme/http';
@Get('/bikes')
@Duration()
export class BikesController {
  @Get('/:id')
  one(): string {
    return 'x';
  }
  @Controller()
  two(): string {
    return 'y';
  }
}
`,
    });
    testMatch.same(
      generateTypes(dir, [http, other]).problems.filter((p) =>
        p.message.includes('cannot be used'),
      ),
      [
        {
          file: 'src/bikes.controller.ts',
          line: 3,
          class: 'BikesController',
          member: undefined,
          message: '@Get cannot be used on a class (BikesController); allowed: method',
        },
        {
          file: 'src/bikes.controller.ts',
          line: 10,
          class: 'BikesController',
          member: 'two',
          message: '@Controller cannot be used on a method (BikesController); allowed: class',
        },
      ],
    );
  });

  test('[cli-t1057] a type name in @Field within two edits of a name a package defines is a problem of leyyo extract; an unknown name with no near one is left to the start (nvl-1062)', () => {
    const core: Manifest = {
      version: 1,
      package: { name: '@acme/core', version: '1.0.0' },
      fqnPrefix: 'acme.core',
      namespace: { prefix: 'acme.core' },
      entries: [
        {
          kind: 'validator',
          name: 'Integer',
          fqn: 'acme.core.Integer',
          file: 'src/validators.ts',
          line: 1,
          isExported: true,
        },
      ],
      classes: {},
    };
    const dir = makePackage({
      'bike.dto.ts': `
export class NewBikeDto {
  @Field('acme.core.Intger')
  price!: number;
  @Field('acme.core.Integer | undefined')
  gears?: number;
  @Field('acme.core.SomethingElse')
  note!: string;
}
`,
    });
    testMatch.same(
      generateTypes(dir, [core]).problems.filter((p) => p.message.includes('no package defines')),
      [
        {
          file: 'src/bike.dto.ts',
          line: 3,
          class: 'NewBikeDto',
          member: 'price',
          message:
            '@Field of NewBikeDto.price names a type no package defines: "acme.core.Intger"; did you mean acme.core.Integer?',
        },
      ],
    );
  });
});
