import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { MANIFEST_FILE, type Manifest } from '@leyyo/cli-manifest';
import { runBuild, SINCE_FILE, sinceLedger, type SinceLedgerFile } from '@leyyo/build';

/** A package `@acme/orders` at `version`: a service, an internal class and a literal. */
function makePackage(version: string): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/orders', version, keywords: ['x-be-component'] }),
    'src/leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.orders');\n",
    'src/order.service.ts': `import { Fqn, Injectable } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Fqn(FQN)
@Injectable()
export class OrderService {
  place(): void {}
}
class Helper {
  run(): void {}
}
export const helper = new Helper();
`,
    'src/order-status.ts': literal(['draft', 'placed']),
  }).path;
}

/** The status literal with `values`. */
function literal(values: readonly string[]): string {
  return `
import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
// leyyo-define:literal
const ITEMS = [${values.map((v) => `'${v}'`).join(', ')}] as const;
export type OrderStatus = (typeof ITEMS)[number];
export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;
defineLiteral(OrderStatusItems, FQN.of('OrderStatus'));
`;
}

/** Sets the version of the package in `dir`. */
function setVersion(dir: string, version: string): void {
  const pkg = path.join(dir, 'package.json');
  const json = JSON.parse(fs.readFileSync(pkg, 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(pkg, JSON.stringify({ ...json, version }));
}

/** Builds the manifest of `dir`. */
function build(dir: string): void {
  const out = new Writable({
    write(_chunk: Buffer, _encoding, done) {
      done();
    },
  });
  assert.equal(runBuild(['manifest'], dir, out), 0);
}

const ledgerOf = (dir: string): SinceLedgerFile =>
  JSON.parse(fs.readFileSync(path.join(dir, SINCE_FILE), 'utf8')) as SinceLedgerFile;
const manifestOf = (dir: string): Manifest =>
  JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_FILE), 'utf8')) as Manifest;

describe('since ledger', () => {
  test('[cli-t715] the first build marks every object with an FQN 2.0.0, also below 2.x; one without an FQN is left out', () => {
    for (const version of ['2.0.165', '0.1.15']) {
      const dir = makePackage(version);
      build(dir);
      const expected = {
        'acme.orders.OrderService': '2.0.0',
        'acme.orders.OrderService.place': '2.0.0',
        'acme.orders.OrderStatus': '2.0.0',
        'acme.orders.OrderStatus#draft': '2.0.0',
        'acme.orders.OrderStatus#placed': '2.0.0',
      };
      testMatch.same(ledgerOf(dir), expected);
      testMatch.same(manifestOf(dir).since, expected);
    }
  });

  test('[cli-t716] a later build keeps the marks and gives a new object the major.minor.0 of its version; a gone one drops out', () => {
    const dir = makePackage('2.0.165');
    build(dir);
    const before = fs.readFileSync(path.join(dir, SINCE_FILE), 'utf8');
    build(dir);
    assert.equal(fs.readFileSync(path.join(dir, SINCE_FILE), 'utf8'), before);
    setVersion(dir, '2.1.4');
    fs.writeFileSync(path.join(dir, 'src/order-status.ts'), literal(['placed', 'shipped']));
    build(dir);
    testMatch.same(ledgerOf(dir), {
      'acme.orders.OrderService': '2.0.0',
      'acme.orders.OrderService.place': '2.0.0',
      'acme.orders.OrderStatus': '2.0.0',
      'acme.orders.OrderStatus#placed': '2.0.0',
      'acme.orders.OrderStatus#shipped': '2.1.0',
    });
    assert.equal(manifestOf(dir).since?.['acme.orders.OrderStatus#shipped'], '2.1.0');
  });

  test('[cli-t717] a version is read as its major.minor.0, never below the baseline; a package new at 2.3 starts at 2.3.0', () => {
    assert.equal(sinceLedger.versionOf('2.1.0-beta.2'), '2.1.0');
    assert.equal(sinceLedger.versionOf('3.0.12'), '3.0.0');
    assert.equal(sinceLedger.versionOf('0.1.15'), '2.0.0');
    assert.equal(sinceLedger.versionOf(undefined), '2.0.0');
    const objects = { has: () => true, fqns: ['acme.x.A'] };
    testMatch.same(sinceLedger.next(undefined, '2.3.1', objects), { 'acme.x.A': '2.3.0' });
    testMatch.same(sinceLedger.next(undefined, '2.0.9', objects), { 'acme.x.A': '2.0.0' });
  });
});
