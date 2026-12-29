import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { REMOVED_DIST_FILE, REMOVED_FILE, runBuild, type RemovedLedgerFile } from '@leyyo/build';

/** The members of `OrderService` in each version of the tests. */
const CREATE = `  /** @deprecated Since 2.4, removed in 3.0: use place. */
  @Deprecated({ since: '2.4', removeIn: '3.0', use: 'OrderService.place' })
  create(): void {}
`;
const UPDATE = `  /** @deprecated Since 2.4, removed in 2.6. */
  @Deprecated({ since: '2.4', removeIn: '2.6' })
  update(): void {}
`;
const UPDATE_PLAIN = `  update(): void {}
`;

/** The status literal, with `legacy-hold` deprecated or gone. */
const literal = (values: readonly string[], isDeprecated: boolean): string => `
import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
// leyyo-define:literal
const ITEMS = [${values.map((v) => `'${v}'`).join(', ')}] as const;
export type OrderStatus = (typeof ITEMS)[number];
export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;
defineLiteral(OrderStatusItems, FQN.of('OrderStatus')${isDeprecated ? ", { deprecated: { 'legacy-hold': { since: '2.4', removeIn: '3.0' } } }" : ''});
`;

/** A package `@acme/orders` at `version`, with the given members of `OrderService`. */
function makePackage(version: string, members: string, files?: readonly string[]): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({
      name: '@acme/orders',
      version,
      keywords: ['x-be-component'],
      ...(files === undefined ? {} : { files }),
    }),
    'src/leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.orders');\n",
    'src/order.service.ts': `import { Deprecated, Fqn, Injectable } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Fqn(FQN)
@Injectable()
export class OrderService {
${members}  place(): void {}
}
`,
    'src/order-status.ts': literal(['draft', 'legacy-hold'], true),
  }).path;
}

/** Rewrites the members of `OrderService` in `dir` and sets the version of the package. */
function change(dir: string, version: string, members: string): void {
  const file = path.join(dir, 'src/order.service.ts');
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(
    file,
    text.replace(
      /export class OrderService \{\n[\s\S]*\n\}\n$/,
      `export class OrderService {\n${members}  place(): void {}\n}\n`,
    ),
  );
  const pkg = path.join(dir, 'package.json');
  const json = JSON.parse(fs.readFileSync(pkg, 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(pkg, JSON.stringify({ ...json, version }));
}

/** Builds the manifest of `dir`; answers what it printed. */
function build(dir: string): string {
  let text = '';
  const out = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString();
      done();
    },
  });
  assert.equal(runBuild(['manifest'], dir, out), 0);
  return text;
}

const ledgerOf = (dir: string): RemovedLedgerFile =>
  JSON.parse(fs.readFileSync(path.join(dir, REMOVED_FILE), 'utf8')) as RemovedLedgerFile;

describe('removed ledger', () => {
  test('[cli-t573] the first build writes the decorated deprecations into leyyo.removed.json, nothing removed', () => {
    const dir = makePackage('2.4.0', CREATE + UPDATE);
    const out = build(dir);
    assert.ok(out.includes(`removed ledger written: ${REMOVED_FILE}\n`));
    testMatch.same(ledgerOf(dir), {
      deprecated: [
        {
          fqn: 'acme.orders.OrderService.create',
          kind: 'method',
          since: '2.4',
          removeIn: '3.0',
          use: 'OrderService.place',
        },
        { fqn: 'acme.orders.OrderService.update', kind: 'method', since: '2.4', removeIn: '2.6' },
        {
          fqn: 'acme.orders.OrderStatus#legacy-hold',
          kind: 'literal-value',
          since: '2.4',
          removeIn: '3.0',
        },
      ],
      removed: [],
    });
  });

  test('[cli-t574] a deprecated object gone from the source moves to removed with the version of the build', () => {
    const dir = makePackage('2.4.0', CREATE + UPDATE);
    build(dir);
    change(dir, '3.0.0', UPDATE);
    fs.writeFileSync(path.join(dir, 'src/order-status.ts'), literal(['draft'], false));
    const out = build(dir);
    assert.ok(
      out.includes(
        '(removed now: acme.orders.OrderService.create, acme.orders.OrderStatus#legacy-hold)',
      ),
    );
    const ledger = ledgerOf(dir);
    testMatch.same(
      ledger.deprecated.map((d) => d.fqn),
      ['acme.orders.OrderService.update'],
    );
    testMatch.same(ledger.removed, [
      {
        fqn: 'acme.orders.OrderService.create',
        kind: 'method',
        since: '2.4',
        removeIn: '3.0',
        use: 'OrderService.place',
        removedIn: '3.0.0',
      },
      {
        fqn: 'acme.orders.OrderStatus#legacy-hold',
        kind: 'literal-value',
        since: '2.4',
        removeIn: '3.0',
        removedIn: '3.0.0',
      },
    ]);
    // A later build keeps the removed entries, a person's edits to them too.
    const edited = {
      ...ledger,
      removed: [...ledger.removed, { fqn: 'acme.orders.Old', kind: 'class', removedIn: '1.0.0' }],
    };
    fs.writeFileSync(path.join(dir, REMOVED_FILE), JSON.stringify(edited));
    change(dir, '3.0.1', UPDATE);
    build(dir);
    testMatch.same(
      ledgerOf(dir).removed.map((r) => r.fqn),
      ['acme.orders.Old', 'acme.orders.OrderService.create', 'acme.orders.OrderStatus#legacy-hold'],
    );
  });

  test('[cli-t575] an object still defined but no longer deprecated drops out, without being removed', () => {
    const dir = makePackage('2.4.0', CREATE + UPDATE);
    build(dir);
    change(dir, '2.5.0', CREATE + UPDATE_PLAIN);
    const out = build(dir);
    assert.ok(!out.includes('removed now'));
    const ledger = ledgerOf(dir);
    testMatch.same(
      ledger.deprecated.map((d) => d.fqn),
      ['acme.orders.OrderService.create', 'acme.orders.OrderStatus#legacy-hold'],
    );
    testMatch.same(ledger.removed, []);
  });

  test('[cli-t576] a build without a change writes the same bytes; a package without deprecations gets no ledger', () => {
    const dir = makePackage('2.4.0', CREATE + UPDATE);
    build(dir);
    const first = fs.readFileSync(path.join(dir, REMOVED_FILE), 'utf8');
    build(dir);
    assert.equal(fs.readFileSync(path.join(dir, REMOVED_FILE), 'utf8'), first);
    assert.ok(first.endsWith(']\n}\n'));
    const plain = makePackage('1.0.0', UPDATE_PLAIN);
    fs.writeFileSync(path.join(plain, 'src/order-status.ts'), literal(['draft'], false));
    assert.ok(!build(plain).includes('removed ledger'));
    assert.equal(fs.existsSync(path.join(plain, REMOVED_FILE)), false);
    assert.equal(fs.existsSync(path.join(plain, REMOVED_DIST_FILE)), false);
  });

  test('[cli-t577] removing an object before its removeIn warns, and the build still passes', () => {
    const dir = makePackage('2.4.0', CREATE + UPDATE);
    build(dir);
    change(dir, '2.5.0', UPDATE);
    const warnings = build(dir)
      .split('\n')
      .filter((l) => l.includes('warning:'));
    testMatch.same(warnings, [
      `${REMOVED_FILE} warning: acme.orders.OrderService.create is removed in 2.5.0, before 3.0 that its @Deprecated promised; its users get no warning period. Keep it until 3.0, or move removeIn if the earlier removal is meant.`,
    ]);
    // On time: removed at its removeIn, no warning.
    change(dir, '2.6.0', '');
    assert.ok(!build(dir).includes('warning:'));
    assert.equal(ledgerOf(dir).removed.find((r) => r.fqn.endsWith('.update'))?.removedIn, '2.6.0');
  });

  test('[cli-t578] the ledger is copied into dist/ and listed in files only when they do not ship dist/', () => {
    const shipped = makePackage('2.4.0', CREATE, ['bin', 'dist']);
    build(shipped);
    assert.equal(
      fs.readFileSync(path.join(shipped, REMOVED_DIST_FILE), 'utf8'),
      fs.readFileSync(path.join(shipped, REMOVED_FILE), 'utf8'),
    );
    const read = (dir: string): unknown =>
      (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { files?: unknown })
        .files;
    testMatch.same(read(shipped), ['bin', 'dist']);
    const listed = makePackage('2.4.0', CREATE, ['dist/index.js', 'dist/index.d.ts']);
    build(listed);
    testMatch.same(read(listed), ['dist/index.js', 'dist/index.d.ts', 'dist/leyyo.removed.json']);
    build(listed);
    testMatch.same(read(listed), ['dist/index.js', 'dist/index.d.ts', 'dist/leyyo.removed.json']);
    const open = makePackage('2.4.0', CREATE);
    build(open);
    assert.equal(read(open), undefined);
    assert.ok(fs.existsSync(path.join(open, REMOVED_DIST_FILE)));
  });
});
