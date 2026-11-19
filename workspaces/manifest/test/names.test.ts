import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { sourceNames } from '@leyyo/cli-manifest/names';

describe('[17.1] source names', () => {
  test('[17.1.1] file names follow the stereotype of the one class or definition', () => {
    testMatch.same(
      sourceNames.fileProblems({
        file: 'src/order.ts',
        classes: 1,
        entries: [{ kind: 'controller', name: 'HealthController' }],
      }),
      [{ rule: 'g:fil.1.1', kind: 'controller', name: 'HealthController', suffix: 'controller' }],
    );
    testMatch.same(
      sourceNames.fileProblems({
        file: 'src/more.config.ts',
        classes: 1,
        entries: [{ kind: 'config', name: 'MoreConfig' }],
      }),
      [{ rule: 'env.3.1', kind: 'config', name: 'MoreConfig', suffix: 'config' }],
    );
    // Two kinds, a second class, test helpers: left alone.
    testMatch.same(
      sourceNames.fileProblems({
        file: 'src/order.ts',
        classes: 1,
        entries: [
          { kind: 'service', name: 'OrderService' },
          { kind: 'literal', name: 'ColorItems' },
        ],
      }),
      [],
    );
    testMatch.same(
      sourceNames.fileProblems({
        file: 'src/order.ts',
        classes: 2,
        entries: [{ kind: 'service', name: 'OrderService' }],
      }),
      [],
    );
    testMatch.same(
      sourceNames.fileProblems({
        file: 'src/testing/order.ts',
        classes: 1,
        entries: [{ kind: 'service', name: 'OrderService' }],
      }),
      [],
    );
  });

  test('[17.1.2] topics, channels, queues and MQTT topics, with the derived form', () => {
    assert.equal(sourceNames.topicProblem('event', 'orders.order-created'), undefined);
    assert.equal(sourceNames.topicProblem('channel', 'settings.*'), undefined);
    assert.equal(sourceNames.topicProblem('message', 'Anything'), undefined);
    testMatch.like(sourceNames.topicProblem('publish', 'Orders.OrderCreated'), {
      rule: 'g:nam.9.1',
      what: 'topic',
      suggestion: 'orders.order-created',
    });
    assert.equal(sourceNames.topicProblem('job', 'Emails_Bad')?.suggestion, undefined);
    assert.equal(sourceNames.topicProblem('event', 'orders.x.dlq')?.suggestion, undefined);
    assert.equal(sourceNames.topicProblem('emit', 'a.b.dlq'), undefined);
    assert.equal(sourceNames.topicProblem('topic', 'devices/+/telemetry'), undefined);
    testMatch.like(sourceNames.topicProblem('topic', 'Devices/+/x'), {
      rule: 'nam.2.1',
      what: 'filter',
      suggestion: 'devices/+/x',
    });
    assert.equal(sourceNames.topicProblem('publish-topic', 'devices/+/x')?.suggestion, undefined);
  });

  test('[17.1.3] keys of developer errors and warnings', () => {
    assert.ok(sourceNames.isErrorKey('leyyo.core.dto.no-type'));
    assert.ok(!sourceNames.isErrorKey('leyyo'));
    testMatch.same(sourceNames.errorKeyFix('Leyyo.Core.No-Type'), { fix: 'leyyo.core.no-type' });
    testMatch.same(sourceNames.errorKeyFix('leyyo.core.noType'), {
      suggestion: 'leyyo.core.no-type',
    });
    testMatch.same(sourceNames.errorKeyFix('???'), {});
    assert.ok(sourceNames.isWarningKey('leyyo.core.settings.unmatched'));
    assert.ok(!sourceNames.isWarningKey('leyyo.core.dto.no-type'));
    testMatch.same(sourceNames.warningKeyFix('leyyo.server.route-naming'), {
      fix: 'leyyo.server.route.naming',
    });
    testMatch.same(sourceNames.warningKeyFix('leyyo.core.overrideEmpty'), {
      suggestion: 'leyyo.core.override.empty',
    });
  });

  test('[17.1.4] FQNs of the own scope', () => {
    assert.equal(
      sourceNames.fqnPrefixOf("export const FQN = defineNamespace('com.acme.sales');"),
      'com.acme.sales',
    );
    assert.equal(
      sourceNames.fqnRestOf('com.acme.sales.OrderStatus', 'com.acme.sales'),
      'OrderStatus',
    );
    assert.equal(
      sourceNames.fqnRestOf('com.acme.sales.suite.Tenant', 'com.acme.sales'),
      'suite.Tenant',
    );
    assert.equal(sourceNames.fqnRestOf('com.acme.sales.error', 'com.acme.sales'), undefined);
    assert.equal(sourceNames.fqnRestOf('com.acme.sales.no-type', 'com.acme.sales'), undefined);
    assert.equal(sourceNames.fqnRestOf('leyyo.http.HttpConfig', 'com.acme.sales'), undefined);
  });

  test('[17.1.5] an FQN named after another class or definition', () => {
    assert.equal(sourceNames.fqnRenamed('velo.orders.Ordr', 'Order'), 'velo.orders.Order');
    assert.equal(sourceNames.fqnRenamed('Ordr', 'Order'), 'Order');
    assert.equal(sourceNames.fqnRenamed('velo.orders.Order', 'Order'), undefined);
    assert.equal(sourceNames.fqnRenamed('Order', 'Order'), undefined);
  });
});
