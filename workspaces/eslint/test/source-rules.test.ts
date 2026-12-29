import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Linter, RuleTester, type Rule } from 'eslint';
import parser from '@typescript-eslint/parser';
import { testKit } from '@leyyo/test';
import leyyo from '@leyyo/cli-eslint';

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});

/** A rule of the plugin by its name. */
function ruleOf(name: string): Rule.RuleModule {
  const rule = leyyo.rules?.[name];
  if (rule === undefined || typeof rule === 'function') {
    throw new RangeError(`no rule ${name}`);
  }
  return rule;
}

const SERVICE =
  "import { Injectable } from '@leyyo/core';\n@Injectable()\nexport class OrderService {}\n";
const CONFIG =
  "import { Config } from '@leyyo/core';\n@Config('velo.MoreConfig', { prefix: 'MORE' })\nexport class MoreConfig {}\n";

describe('leyyo/file-name and leyyo/config-folder', () => {
  tester.run('leyyo/file-name', ruleOf('file-name'), {
    valid: [
      { code: SERVICE, filename: 'pkg/src/order.service.ts' },
      // A class next to the main class of its file stays (fil.1.4).
      { code: `${SERVICE}export class Helper {}\n`, filename: 'pkg/src/order.ts' },
      // Several classes of one kind (errors.ts) are left alone.
      {
        code: "import { ErrorDef } from '@leyyo/core';\n@ErrorDef({}) export class AError {}\n@ErrorDef({}) export class BError {}\n",
        filename: 'pkg/src/errors.ts',
      },
      // A literal next to the class: two kinds in one file.
      {
        code: `${SERVICE}defineLiteral(ColorItems, 'x.Color');\n`,
        filename: 'pkg/src/order.ts',
      },
      // Test helpers, tests and files outside src keep their names.
      { code: SERVICE, filename: 'pkg/src/testing/order.ts' },
      { code: SERVICE, filename: 'pkg/src/order.test.ts' },
      { code: SERVICE, filename: 'pkg/test/order.ts' },
      // A decorator of another package gives no stereotype (prd.4.4).
      {
        code: "import { Listener } from 'other-lib';\n@Listener()\nexport class L {}\n",
        filename: 'pkg/src/l.ts',
      },
    ],
    invalid: [
      {
        code: SERVICE,
        filename: 'pkg/src/order.ts',
        errors: [
          { message: 'the service OrderService lives in a file named *.service.ts', line: 3 },
        ],
      },
      {
        code: 'export class OrderDto {\n  @Field() id = 0;\n}\n',
        filename: 'pkg/src/order.ts',
        errors: [{ message: 'the dto OrderDto lives in a file named *.dto.ts' }],
      },
      {
        code: CONFIG,
        filename: 'pkg/src/config/more.ts',
        errors: [{ message: 'the config MoreConfig lives in a file named *.config.ts' }],
      },
      {
        // Context fields have no class: a file of them is *.ctx.ts.
        code: "export const orderFields = defineAslRules('velo.Order', { tenant: 'text' });\n",
        filename: 'pkg/src/order.ts',
        errors: [{ message: 'the asl orderFields lives in a file named *.ctx.ts' }],
      },
    ],
  });

  tester.run('leyyo/config-folder', ruleOf('config-folder'), {
    valid: [{ code: CONFIG, filename: 'pkg/src/config/more.config.ts' }, SERVICE],
    invalid: [
      {
        code: CONFIG,
        filename: 'pkg/src/more.config.ts',
        errors: [{ message: 'the config section MoreConfig lives in src/config/', line: 3 }],
      },
    ],
  });
});

describe('leyyo/hook-import', () => {
  const loader = (body: string): string =>
    `import { Injectable, OnBootstrap, OnReady } from '@leyyo/core';\n@Injectable()\nexport class Loader {\n${body}\n}\n`;
  tester.run('leyyo/hook-import', ruleOf('hook-import'), {
    valid: [
      loader("  @OnBootstrap() async a(): Promise<void> { await import('./x.ts'); }"),
      loader("  @OnReady() b(): Promise<unknown> { return import('./x.ts'); }"),
      loader("  @OnReady() c(): void { void lifecycle.defer(() => import('./x.ts')); }"),
      // Not a hook.
      loader("  later(): void { void import('./z.ts'); }"),
    ],
    invalid: [
      {
        code: loader("  @OnReady() d(): void { void import('./x.ts').then(() => undefined); }"),
        errors: [
          {
            message:
              'import() in the hook Loader.d is neither awaited nor in lifecycle.defer(...); the start does not see it fail',
            line: 4,
            suggestions: [],
          },
        ],
      },
      {
        // In an async hook the suggestion awaits it.
        code: loader("  @OnReady() async e(): Promise<void> { void import('./y.ts'); }"),
        errors: [
          {
            messageId: 'unwaited',
            suggestions: [
              {
                messageId: 'awaitIt',
                output: loader("  @OnReady() async e(): Promise<void> { await import('./y.ts'); }"),
              },
            ],
          },
        ],
      },
      {
        // An aliased hook is still a hook.
        code: "import { OnReady as Ready } from '@leyyo/core';\nexport class L {\n  @Ready() async f(): Promise<void> { import('./y.ts').then(go); }\n}\n",
        errors: [
          {
            messageId: 'unwaited',
            suggestions: [
              {
                messageId: 'awaitIt',
                output:
                  "import { OnReady as Ready } from '@leyyo/core';\nexport class L {\n  @Ready() async f(): Promise<void> { await import('./y.ts').then(go); }\n}\n",
              },
            ],
          },
        ],
      },
    ],
  });

  test('[cli-t689] a suggestion is offered to the editor, never applied by --fix', () => {
    const linter = new Linter({ configType: 'flat' });
    const code = loader("  @OnReady() async e(): Promise<void> { void import('./y.ts'); }");
    const config = [
      { files: ['**/*.ts'], languageOptions: { parser } },
      { files: ['**/*.ts'], plugins: { leyyo }, rules: { 'leyyo/hook-import': 'error' as const } },
    ];
    const fixed = linter.verifyAndFix(code, config, 'src/loader.ts');
    assert.equal(fixed.fixed, false);
    assert.equal(fixed.output, code);
    assert.deepEqual(
      fixed.messages.map((m) => [m.ruleId, m.fix === undefined, m.suggestions?.length]),
      [['leyyo/hook-import', true, 1]],
    );
  });
});

describe('leyyo/topic-name', () => {
  tester.run('leyyo/topic-name', ruleOf('topic-name'), {
    valid: [
      "import { Listener, OnEvent } from '@leyyo/broker';\n@Listener()\nexport class L {\n  @OnEvent('orders.order-created', 'orders.order-paid') a(): void {}\n}\n",
      "import { Subscriber, OnChannel } from '@leyyo/pubsub';\n@Subscriber()\nexport class S {\n  @OnChannel('caches.entry-changed', 'settings.*') a(): void {}\n}\n",
      "import { MqttSubscriber, OnTopic } from '@leyyo/mqtt';\n@MqttSubscriber()\nexport class T {\n  @OnTopic(['alerts/#', 'meters/+/reading']) a(): void {}\n}\n",
      "import { MqttPublisher, PublishTopic } from '@leyyo/mqtt';\n@MqttPublisher()\nexport class P {\n  @PublishTopic('devices/{deviceId}/commands') a(): void {}\n}\n",
      // A listener reads the dead letters of a topic, and a topic may end with v2, v3, ... (cli-10).
      "import { Listener, OnEvent } from '@leyyo/broker';\n@Listener({ purpose: 'invoice-generator' })\nexport class L {\n  @OnEvent('orders.order-created.dlq', 'orders.order-created.v2') a(): void {}\n}\n",
      "import { MqttSubscriber, OnTopic } from '@leyyo/mqtt';\n@MqttSubscriber()\nexport class T {\n  @OnTopic('devices/+/telemetry', { qos: 1, group: 'telemetry-writer' }) a(): void {}\n}\n",
      // A purpose given by a variable is not known to the rule.
      "import { Listener, OnEvent } from '@leyyo/broker';\n@Listener({ purpose })\nexport class L {\n  @OnEvent('orders.order-created') a(): void {}\n}\n",
      // A name given by a variable is not known to the rule.
      "import { Worker, OnJob } from '@leyyo/queue';\n@Worker()\nexport class W {\n  @OnJob(queue) a(): void {}\n}\n",
      // Another package's decorators name no topic of ours.
      "import { Listener, OnEvent } from 'other-lib';\n@Listener()\nexport class L {\n  @OnEvent('Bad_Name') a(): void {}\n}\n",
    ],
    invalid: [
      {
        code: "import { Producer, Publish } from '@leyyo/broker';\n@Producer()\nexport class OrderProducer {\n  @Publish('Orders.OrderCreated') created(): void {}\n}\n",
        errors: [
          {
            message:
              "the topic 'Orders.OrderCreated' of OrderProducer.created is not <domain>.<event-name> in kebab-case (and never .dlq)",
            suggestions: [
              {
                messageId: 'rename',
                output:
                  "import { Producer, Publish } from '@leyyo/broker';\n@Producer()\nexport class OrderProducer {\n  @Publish('orders.order-created') created(): void {}\n}\n",
              },
            ],
          },
        ],
      },
      {
        // One segment: no form can be derived.
        code: "import { Worker, OnJob } from '@leyyo/queue';\n@Worker()\nexport class W {\n  @OnJob('Emails_Bad') bad(): void {}\n}\n",
        errors: [
          {
            message: "the queue 'Emails_Bad' of W.bad is not <domain>.<command> in kebab-case",
            suggestions: [],
          },
        ],
      },
      {
        code: "import { Producer, Publish } from '@leyyo/broker';\n@Producer()\nexport class P {\n  @Publish('orders.order-created.dlq') a(): void {}\n}\n",
        errors: [{ messageId: 'name', suggestions: [] }],
      },
      {
        code: "import { MqttSubscriber, OnTopic } from '@leyyo/mqtt';\n@MqttSubscriber()\nexport class T {\n  @OnTopic('Devices/+/telemetry') a(): void {}\n}\n",
        errors: [
          {
            message:
              "the filter 'Devices/+/telemetry' of T.a is not <domain>/<segment>/... with a kebab-case domain (+ for a segment, # last)",
            suggestions: [
              {
                messageId: 'rename',
                output:
                  "import { MqttSubscriber, OnTopic } from '@leyyo/mqtt';\n@MqttSubscriber()\nexport class T {\n  @OnTopic('devices/+/telemetry') a(): void {}\n}\n",
              },
            ],
          },
        ],
      },
      {
        code: "import { MqttPublisher, PublishTopic } from '@leyyo/mqtt';\n@MqttPublisher()\nexport class P {\n  @PublishTopic('devices/+/x') a(): void {}\n}\n",
        errors: [{ messageId: 'name', suggestions: [] }],
      },
      {
        // The whole consumer group written as the purpose: the library adds the service (cli-10).
        code: "import { Listener, OnEvent } from '@leyyo/broker';\n@Listener({ purpose: 'billing-service.invoice-generator' })\nexport class InvoiceListener {\n  @OnEvent('orders.order-created.v1') a(): void {}\n}\n",
        errors: [
          {
            message:
              "the purpose 'billing-service.invoice-generator' of InvoiceListener is not one kebab-case name, the second part of the consumer group <service-name>.<purpose>",
            suggestions: [
              {
                messageId: 'rename',
                output:
                  "import { Listener, OnEvent } from '@leyyo/broker';\n@Listener({ purpose: 'invoice-generator' })\nexport class InvoiceListener {\n  @OnEvent('orders.order-created.v1') a(): void {}\n}\n",
              },
            ],
          },
          {
            message:
              "the topic 'orders.order-created.v1' of InvoiceListener.a is not <domain>.<event-name> without a version (only a last v2, v3, ... may stand; never v0 or v1)",
            suggestions: [
              {
                messageId: 'rename',
                output:
                  "import { Listener, OnEvent } from '@leyyo/broker';\n@Listener({ purpose: 'billing-service.invoice-generator' })\nexport class InvoiceListener {\n  @OnEvent('orders.order-created') a(): void {}\n}\n",
              },
            ],
          },
        ],
      },
      {
        // A shared subscription is the group option, never a $share filter written by hand.
        code: "import { MqttSubscriber, OnTopic } from '@leyyo/mqtt';\n@MqttSubscriber()\nexport class T {\n  @OnTopic('devices/+/telemetry', { group: '$share/writers' }) a(): void {}\n}\n",
        errors: [
          {
            message:
              "the group '$share/writers' of T.a is not one kebab-case name, the shared subscription of MQTT",
            suggestions: [],
          },
        ],
      },
      {
        code: "import { Producer, Publish } from '@leyyo/broker';\n@Producer()\nexport class P {\n  @Publish('leyyo.orders.order-created') a(): void {}\n}\n",
        errors: [{ messageId: 'name', suggestions: 1 }],
      },
    ],
  });
});

describe('leyyo/developer-error-key and leyyo/developer-warning-key', () => {
  const core =
    "import { DeveloperError, DeveloperWarning, developerWarnings, Suppress } from '@leyyo/core';\n";
  tester.run('leyyo/developer-error-key', ruleOf('developer-error-key'), {
    valid: [
      `${core}throw new DeveloperError('leyyo.core.dto.no-type', { x: 1 });`,
      `${core}throw DeveloperError.from(e, 'Bad', { $code: 'sales.db.invalid-schema' });`,
      // Each branch of a condition is a literal of its own.
      `${core}throw new DeveloperError(isMandatory ? 'sales.tx.required' : 'sales.tx.never');`,
      // Another package's class is not core's.
      "import { DeveloperError } from 'other-lib';\nthrow new DeveloperError(key);",
    ],
    invalid: [
      {
        code: `${core}throw new DeveloperError('Leyyo.Core.Dto.No-Type');`,
        output: `${core}throw new DeveloperError('leyyo.core.dto.no-type');`,
        errors: [
          {
            message:
              "the key 'Leyyo.Core.Dto.No-Type' of a DeveloperError is not dotted kebab-case starting with the package (leyyo.core.dto.no-type)",
          },
        ],
      },
      {
        // Words to split: only a suggestion, callers may compare the key.
        code: `${core}throw new DeveloperError('sales.order.reservedKey');`,
        errors: [
          {
            messageId: 'invalid',
            suggestions: [
              {
                messageId: 'rename',
                output: `${core}throw new DeveloperError('sales.order.reserved-key');`,
              },
            ],
          },
        ],
      },
      {
        code: `${core}throw new DeveloperError(\`sales.order.reserved-key\`);`,
        output: `${core}throw new DeveloperError('sales.order.reserved-key');`,
        errors: [{ messageId: 'notLiteral' }],
      },
      {
        code: `${core}throw new DeveloperError(\`sales.\${area}.no-config\`);`,
        errors: [{ messageId: 'notLiteral' }],
      },
      {
        code: `${core}throw DeveloperError.from(e, 'Bad', { $code: code });`,
        errors: [{ messageId: 'notLiteral' }],
      },
    ],
  });

  tester.run('leyyo/developer-warning-key', ruleOf('developer-warning-key'), {
    valid: [
      `${core}developerWarnings.warn('leyyo.core.settings.unmatched', 'x', {});`,
      `${core}new DeveloperWarning('sales.order.price.rounded', 'x');`,
      `${core}class A {\n  @Suppress('leyyo.core.override.empty', 'kept') m(): void {}\n}`,
    ],
    invalid: [
      {
        code: `${core}developerWarnings.warn('leyyo.server.route-naming', 'x', {});`,
        output: `${core}developerWarnings.warn('leyyo.server.route.naming', 'x', {});`,
        errors: [
          {
            message:
              "the key 'leyyo.server.route-naming' of a developer warning is not dot case: lowercase words joined by '.' (leyyo.core.settings.unmatched)",
          },
        ],
      },
      {
        code: `${core}class A {\n  @Suppress('leyyo.core.overrideEmpty', 'kept') m(): void {}\n}`,
        errors: [
          {
            messageId: 'invalid',
            suggestions: [
              {
                messageId: 'rename',
                output: `${core}class A {\n  @Suppress('leyyo.core.override.empty', 'kept') m(): void {}\n}`,
              },
            ],
          },
        ],
      },
      {
        code: `${core}new DeveloperWarning(key, 'x');`,
        errors: [{ messageId: 'notLiteral' }],
      },
    ],
  });
});

describe('leyyo/prefer-fqn-of', () => {
  const root = testKit.tempFolder({
    'src/leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
  }).path;
  const file = (name: string): string => path.join(root, name);
  const config = "import { Config } from '@leyyo/core';\n";
  tester.run('leyyo/prefer-fqn-of', ruleOf('prefer-fqn-of'), {
    valid: [
      // Another package's FQN, a text root and a developer error key stay.
      {
        code: `${config}@Config('leyyo.http.HttpConfig') export class A {}\nconst t = texts.find('velo.sales.error', 'X');\nthrow new DeveloperError('velo.sales.no-thing');`,
        filename: file('src/config/a.config.ts'),
      },
      // The scope itself and tests.
      {
        code: "export const FQN = defineNamespace('velo.sales');",
        filename: file('src/leyyo/namespace.ts'),
      },
      { code: `${config}@Config('velo.sales.A') class A {}`, filename: file('src/a.test.ts') },
    ],
    invalid: [
      // No namespace file: the codemod writes it.
      {
        code: `${config}@Config('velo.sales.A') class A {}`,
        filename: 'other/src/a.ts',
        errors: [{ messageId: 'missing' }],
      },
      {
        code: `${config}@Config('velo.sales.OrdersConfig', { prefix: 'ORDERS' })\nexport class OrdersConfig {}\n`,
        filename: file('src/config/orders.config.ts'),
        errors: [
          {
            message:
              "the FQN 'velo.sales.OrdersConfig' is typed by hand; write FQN.of('OrdersConfig') of the namespace file of the package",
          },
        ],
        output: `${config}import { FQN } from '../leyyo/namespace.ts';\n@Config(FQN.of('OrdersConfig'), { prefix: 'ORDERS' })\nexport class OrdersConfig {}\n`,
      },
      {
        code: "import { FQN } from './leyyo/namespace.ts';\n@ErrorDef({ fqn: 'velo.sales.OrderLockedError' })\nexport class OrderLockedError {}\n",
        filename: file('src/order-locked.error.ts'),
        errors: [
          {
            messageId: 'typed',
          },
        ],
        output:
          "import { FQN } from './leyyo/namespace.ts';\n@ErrorDef({ fqn: FQN.of('OrderLockedError') })\nexport class OrderLockedError {}\n",
      },
    ],
  });
});

describe('leyyo/fqn-short-form', () => {
  const head = "import { Fqn } from '@leyyo/core';\nimport { FQN } from './leyyo/namespace.ts';\n";
  tester.run('leyyo/fqn-short-form', ruleOf('fqn-short-form'), {
    valid: [
      { code: `${head}@Fqn(FQN)\nexport class OrderService {}\n` },
      { code: `${head}@Fqn(FQN.of('Orders'))\nexport class OrderService {}\n` },
      { code: `${head}@Fqn(FQN.of('orders.OrderService'))\nexport class OrderService {}\n` },
    ],
    invalid: [
      {
        code: `${head}@Fqn(FQN.of('OrderService'))\nexport class OrderService {}\n`,
        errors: [
          {
            message:
              "FQN.of('OrderService') of @Fqn on the class OrderService is FQN; the class name is added",
          },
        ],
        output: `${head}@Fqn(FQN)\nexport class OrderService {}\n`,
      },
      {
        code: "@ErrorDef(FQN.of('OutOfStockError'), { message: 'x' })\nexport class OutOfStockError {}\n",
        errors: 1,
        output: "@ErrorDef(FQN, { message: 'x' })\nexport class OutOfStockError {}\n",
      },
    ],
  });
});

describe('leyyo/namespace-private', () => {
  const root = testKit.tempFolder({
    'src/leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
  }).path;
  const file = (name: string): string => path.join(root, name);
  tester.run('leyyo/namespace-private', ruleOf('namespace-private'), {
    valid: [
      {
        code: "export const FQN = defineNamespace('velo.sales');",
        filename: file('src/leyyo/namespace.ts'),
      },
      {
        code: "import { FQN } from './leyyo/namespace.ts';\nexport const NAME = FQN.of('Order');\nexport { Order } from './order.ts';",
        filename: file('src/index.ts'),
      },
      {
        // A file of the same name with something else in it.
        code: "export type { Namespace } from './leyyo/namespace.ts';",
        filename: file('src/tags.ts'),
      },
    ],
    invalid: [
      {
        code: "export { FQN } from './leyyo/namespace.ts';",
        filename: file('src/index.ts'),
        errors: 1,
      },
      { code: "export * from './leyyo/namespace.ts';", filename: file('src/index.ts'), errors: 1 },
      {
        code: "import { FQN as SALES } from './leyyo/namespace.ts';\nexport { SALES };",
        filename: file('src/index.ts'),
        errors: 1,
      },
    ],
  });
});

describe('leyyo/one-namespace', () => {
  const root = testKit.tempFolder({}).path;
  const file = (name: string): string => path.join(root, name);
  const define =
    "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');";
  tester.run('leyyo/one-namespace', ruleOf('one-namespace'), {
    valid: [
      { code: define, filename: file('src/leyyo/namespace.ts') },
      {
        code: "import { FQN } from './leyyo/namespace.ts';\nexport const ORDERS = FQN.sub('orders');",
        filename: file('src/orders/namespace.ts'),
      },
      // A text that only mentions the call is not a call.
      {
        code: 'export const TEMPLATE = "defineNamespace(\'acme.x\')";',
        filename: file('src/new.ts'),
      },
      // Tests and the /testing sources define their own namespaces.
      { code: define, filename: file('src/orders/order.test.ts') },
      { code: define, filename: file('src/testing/fixture.ts') },
      { code: define, filename: file('test/fixture.ts') },
    ],
    invalid: [
      {
        code: define,
        filename: file('src/orders/namespace.ts'),
        errors: [{ messageId: 'elsewhere' }],
      },
      // A namespace.ts of src itself is no place for it, also without src/leyyo/.
      {
        code: define,
        filename: file('src/namespace.ts'),
        errors: [
          {
            message:
              "defineNamespace is called outside src/leyyo/namespace.ts; a workspace has one namespace: import FQN from there and use FQN.sub('part') for a part of it",
          },
        ],
      },
      {
        code: "import * as core from '@leyyo/core';\nexport const SHOP = core.defineNamespace('velo.shop');",
        filename: file('src/shop.ts'),
        errors: [{ messageId: 'elsewhere' }],
      },
      {
        code: `${define}\nexport const OTHER = defineNamespace('velo.other');`,
        filename: file('src/leyyo/namespace.ts'),
        errors: [{ messageId: 'twice' }],
      },
    ],
  });
});

describe('leyyo/error-def-fqn', () => {
  tester.run('leyyo/error-def-fqn', ruleOf('error-def-fqn'), {
    valid: [
      {
        code: "@ErrorDef(FQN, { message: 'Out of stock' })\nexport class OutOfStockError extends ConflictError {}",
      },
      {
        code: "@ErrorDef({ message: 'Out of stock' })\nexport class OutOfStockError extends ConflictError {}",
      },
    ],
    invalid: [
      {
        code: "@ErrorDef({ message: 'Out of stock', fqn: FQN })\nexport class OutOfStockError extends ConflictError {}",
        errors: 1,
        output:
          "@ErrorDef(FQN, { message: 'Out of stock' })\nexport class OutOfStockError extends ConflictError {}",
      },
      {
        code: "@ErrorDef({ fqn: FQN.of('OutOfStockError') })\nexport class OutOfStockError extends ConflictError {}",
        errors: 1,
        output:
          "@ErrorDef(FQN.of('OutOfStockError'))\nexport class OutOfStockError extends ConflictError {}",
      },
      {
        // A hand-typed text is reported but never moved: ErrorDef takes no plain string first.
        code: "@ErrorDef({ message: 'Late', fqn: 'leyyo.sms.SmsTimeoutError' })\nexport class SmsTimeoutError extends GatewayTimeoutError {}",
        errors: [{ messageId: 'typed' }],
        output: null,
      },
    ],
  });
});

describe('recommended config', () => {
  test('[cli-t276] the naming rules are errors, prefer-fqn-of and fqn-short-form warnings', () => {
    const rules = leyyo.configs.recommended[0]?.rules ?? {};
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(rules).filter(
          ([k]) => k.startsWith('leyyo/') && !k.startsWith('leyyo/max-'),
        ),
      ),
      {
        'leyyo/file-name': 'error',
        'leyyo/config-folder': 'error',
        'leyyo/hook-import': 'error',
        'leyyo/in-event-field': 'error',
        'leyyo/type-name': 'error',
        'leyyo/route-param': 'error',
        'leyyo/lazy-record': 'error',
        'leyyo/text-key': 'warn',
        'leyyo/topic-name': 'error',
        'leyyo/value-form': 'warn',
        'leyyo/no-enum': 'warn',
        'leyyo/prefer-interface': 'warn',
        'leyyo/developer-error-key': 'error',
        'leyyo/developer-warning-key': 'error',
        'leyyo/prefer-fqn-of': 'warn',
        'leyyo/fqn-short-form': 'warn',
        'leyyo/namespace-private': 'error',
        'leyyo/one-namespace': 'error',
        'leyyo/error-def-fqn': 'warn',
        'leyyo/no-native-error': 'error',
        'leyyo/no-node-assert': 'error',
        'leyyo/test-only-call': 'error',
        'leyyo/decorator-target': 'error',
      },
    );
  });

  test('[cli-t277] a project lints with every rule on', () => {
    const linter = new Linter({ configType: 'flat' });
    const messages = linter.verify(
      "import { DeveloperError } from '@leyyo/core';\nthrow new DeveloperError('Sales.Bad');\n",
      [{ files: ['**/*.ts'], languageOptions: { parser } }, ...leyyo.configs.recommended],
      'src/x.ts',
    );
    assert.deepEqual(
      messages.map((m) => `${m.ruleId ?? m.message} ${String(m.severity)}`),
      ['leyyo/developer-error-key 2'],
    );
  });
});
