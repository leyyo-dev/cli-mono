import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { namespaceTool } from '@leyyo/core';
import { sourceNames } from '@leyyo/cli-manifest/names';

describe('source names', () => {
  test('[cli-t345] file names follow the stereotype of the one class or definition', () => {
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

  test('[cli-t346] topics, channels, queues and MQTT topics, with the derived form', () => {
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

  test('[cli-t347] keys of developer errors and warnings', () => {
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

  test('[cli-t348] FQNs of the own scope', () => {
    assert.equal(
      sourceNames.fqnPrefixOf("export const FQN = defineNamespace('velo.sales');"),
      'velo.sales',
    );
    assert.equal(sourceNames.fqnRestOf('velo.sales.OrderStatus', 'velo.sales'), 'OrderStatus');
    assert.equal(sourceNames.fqnRestOf('velo.sales.suite.Tenant', 'velo.sales'), 'suite.Tenant');
    assert.equal(sourceNames.fqnRestOf('velo.sales.error', 'velo.sales'), undefined);
    assert.equal(sourceNames.fqnRestOf('velo.sales.no-type', 'velo.sales'), undefined);
    assert.equal(sourceNames.fqnRestOf('leyyo.http.HttpConfig', 'velo.sales'), undefined);
  });

  test('[cli-t349] an FQN named after another class or definition', () => {
    assert.equal(sourceNames.fqnRenamed('velo.orders.Ordr', 'Order'), 'velo.orders.Order');
    assert.equal(sourceNames.fqnRenamed('Ordr', 'Order'), 'Order');
    assert.equal(sourceNames.fqnRenamed('velo.orders.Order', 'Order'), undefined);
    assert.equal(sourceNames.fqnRenamed('Order', 'Order'), undefined);
  });

  test('[cli-t425] defineNamespace() derives the prefix from the package name, as the core does', () => {
    const derived = 'export const FQN = defineNamespace();';
    assert.equal(sourceNames.isNamespaceDerived(derived), true);
    assert.equal(sourceNames.fqnPrefixOf(derived), undefined);
    assert.equal(sourceNames.fqnPrefixOf(derived, '@acme/sales-api'), 'acme.salesapi');
    assert.equal(
      sourceNames.fqnPrefixOf("export const FQN = defineNamespace('velo.sales');", '@acme/x'),
      'velo.sales',
    );
    for (const name of ['@acme/sales-api', 'sales-api', 'my-api', '@a-b/c-d-e']) {
      assert.equal(sourceNames.derivedNamespaceOf(name), namespaceTool.derive(name), name);
    }
    assert.equal(sourceNames.derivedNamespaceOf('@acme/1st'), undefined);
  });
});
