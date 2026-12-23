import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { namespaceTool } from '@leyyo/core';
import { sourceNames, transportNames } from '@leyyo/cli-manifest/names';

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
    assert.equal(transportNames.topicProblem('event', 'orders.order-created'), undefined);
    assert.equal(transportNames.topicProblem('channel', 'settings.*'), undefined);
    assert.equal(transportNames.topicProblem('message', 'Anything'), undefined);
    testMatch.like(transportNames.topicProblem('publish', 'Orders.OrderCreated'), {
      rule: 'g:nam.9.1',
      what: 'topic',
      suggestion: 'orders.order-created',
    });
    assert.equal(transportNames.topicProblem('job', 'Emails_Bad')?.suggestion, undefined);
    assert.equal(transportNames.topicProblem('event', 'orders.x.dlq')?.suggestion, undefined);
    assert.equal(transportNames.topicProblem('emit', 'a.b.dlq'), undefined);
    assert.equal(transportNames.topicProblem('topic', 'devices/+/telemetry'), undefined);
    testMatch.like(transportNames.topicProblem('topic', 'Devices/+/x'), {
      rule: 'nam.2.1',
      what: 'filter',
      suggestion: 'devices/+/x',
    });
    assert.equal(
      transportNames.topicProblem('publish-topic', 'devices/+/x')?.suggestion,
      undefined,
    );
  });

  test('[cli-t866] a broker topic: a listener reads a .dlq, nothing publishes to one; no topic of Leyyo, no version but a last v2 (cli-10)', () => {
    assert.equal(transportNames.topicProblem('event', 'orders.order-created.dlq'), undefined);
    testMatch.like(transportNames.topicProblem('publish', 'orders.order-created.dlq'), {
      rule: 'g:nam.9.4',
      fix: testMatch.text(/'orders\.order-created'/),
    });
    assert.equal(
      transportNames.topicProblem('publish', 'orders.order-created.dlq')?.suggestion,
      undefined,
    );
    // A wrong name stays wrong with .dlq after it, and _ is never a separator.
    assert.equal(transportNames.topicProblem('event', 'Orders.dlq')?.rule, 'g:nam.9.1');
    testMatch.like(transportNames.topicProblem('publish', 'orders.order_created'), {
      rule: 'g:nam.9.1',
      suggestion: 'orders.order-created',
    });
    testMatch.like(transportNames.topicProblem('event', 'leyyo.orders.order-created'), {
      rule: 'g:nam.9.1',
      suggestion: 'orders.order-created',
    });
    for (const good of [
      'orders.order-created.v2',
      'orders.order-created.v10',
      'v2.order-created',
    ]) {
      assert.equal(
        transportNames.topicProblem('publish', good)?.rule === 'nam.9.1',
        good === 'v2.order-created',
        good,
      );
    }
    testMatch.like(transportNames.topicProblem('publish', 'orders.order-created.v1'), {
      rule: 'nam.9.1',
      suggestion: 'orders.order-created',
      fix: testMatch.text(/dataVersion/),
    });
    testMatch.like(transportNames.topicProblem('event', 'orders.v2.order-created'), {
      rule: 'nam.9.1',
      suggestion: 'orders.order-created',
    });
    // Two segments with a version leave no topic to suggest.
    assert.equal(transportNames.topicProblem('event', 'orders.v1')?.suggestion, undefined);
    // Channels and queues carry no such rule: the base packages have none.
    assert.equal(transportNames.topicProblem('emit', 'caches.entry-changed.v1'), undefined);
    assert.equal(transportNames.topicProblem('job', 'emails.send-welcome.v1'), undefined);
  });

  test('[cli-t867] MQTT is checked by its levels, a purpose and a group as one kebab-case name (cli-10)', () => {
    // The levels after the domain may hold ids and the {name} a call fills, as @leyyo/mqtt takes them.
    assert.equal(transportNames.topicProblem('publish-topic', 'devices/AB12/telemetry'), undefined);
    assert.equal(
      transportNames.topicProblem('publish-topic', 'devices/{deviceId}/commands'),
      undefined,
    );
    assert.equal(transportNames.topicProblem('topic', 'alerts/#'), undefined);
    assert.equal(transportNames.topicProblem('topic', 'alerts/#/x')?.rule, 'nam.2.1');
    assert.equal(transportNames.topicProblem('topic', 'devices/a+/x')?.rule, 'nam.2.1');
    assert.equal(transportNames.topicProblem('topic', 'devices//x')?.rule, 'nam.2.1');
    // A dotted topic written for MQTT: the same logical name, with the separator of MQTT.
    testMatch.like(transportNames.topicProblem('publish-topic', 'devices.telemetry-read'), {
      rule: 'nam.2.1',
      what: 'MQTT topic',
      suggestion: 'devices/telemetry-read',
    });
    // And an MQTT topic written for a broker is no topic of it.
    assert.equal(transportNames.topicProblem('event', 'devices/telemetry')?.rule, 'g:nam.9.1');

    assert.equal(transportNames.groupProblem('purpose', 'invoice-generator'), undefined);
    testMatch.like(transportNames.groupProblem('purpose', 'billing-service.invoice-generator'), {
      rule: 'g:nam.9.6',
      what: 'purpose',
      suggestion: 'invoice-generator',
    });
    testMatch.like(transportNames.groupProblem('purpose', 'InvoiceGenerator'), {
      suggestion: 'invoice-generator',
    });
    assert.equal(transportNames.groupProblem('purpose', '$$')?.suggestion, undefined);
    assert.equal(transportNames.groupProblem('group', 'telemetry-writer'), undefined);
    testMatch.like(transportNames.groupProblem('group', '$share/writers'), {
      rule: 'nam.2.3',
      what: 'group',
    });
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
