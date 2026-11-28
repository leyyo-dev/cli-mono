import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { bundleAssets, llmsDoc, LLMS_FILE, runBuild, writeManifest } from '@leyyo/build';
import { readManifest, type Manifest } from '@leyyo/cli-manifest';

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
};

const ERROR = (name: string, fqn: string): string =>
  `@ErrorDef({ message: 'x', fqn: '${fqn}' })\nexport class ${name} extends BaseError {}\n`;

/**
 * A monorepo with `app` (depends on `@acme/lib`, a link, and `@acme/remote`, installed with a
 * manifest) and the `lib` workspace.
 */
function makeRepo(): { readonly root: string; readonly app: string } {
  const root = testKit.tempFolder({}).path;
  const app = path.join(root, 'workspaces/app');
  const lib = path.join(root, 'workspaces/lib');
  write(path.join(app, 'package.json'), {
    name: '@acme/app',
    dependencies: { '@acme/lib': '*', '@acme/remote': '^1.0.0', plain: '^1.0.0' },
  });
  write(
    path.join(app, 'src/errors.ts'),
    ERROR('LockedError', 'velo.lib.LockedError') + ERROR('OwnError', 'velo.app.OwnError'),
  );
  write(path.join(lib, 'package.json'), { name: '@acme/lib' });
  write(path.join(lib, 'src/errors.ts'), ERROR('LockedError', 'velo.lib.LockedError'));
  fs.mkdirSync(path.join(root, 'node_modules/@acme'), { recursive: true });
  fs.symlinkSync(lib, path.join(root, 'node_modules/@acme/lib'));
  const remote: Manifest = {
    version: 1,
    package: { name: '@acme/remote', version: '1.0.0' },
    fqnPrefix: 'velo.remote',
    entries: [
      {
        kind: 'error',
        name: 'GoneError',
        fqn: 'velo.remote.GoneError',
        file: 'src/a.ts',
        line: 1,
        isExported: true,
      },
    ],
    classes: {},
  };
  write(path.join(root, 'node_modules/@acme/remote/package.json'), { name: '@acme/remote' });
  write(path.join(root, 'node_modules/@acme/remote/dist/leyyo.manifest.json'), remote);
  write(path.join(root, 'node_modules/plain/package.json'), { name: 'plain' });
  return { root, app };
}

describe('leyyo-build', () => {
  test('[cli-t260] writes dist/leyyo.manifest.json', { timeout: 30_000 }, () => {
    const { app } = makeRepo();
    const file = writeManifest(app);
    assert.equal(path.relative(app, file), path.join('dist', 'leyyo.manifest.json'));
    assert.equal((JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest).package.name, '@acme/app');
    let text = '';
    const out = new Writable({
      write(chunk: Buffer, _encoding, done) {
        text += chunk.toString();
        done();
      },
    });
    assert.equal(runBuild(['manifest'], app, out), 0);
    assert.equal(text, `manifest written: ${path.join('dist', 'leyyo.manifest.json')}\n`);
    assert.equal(runBuild([], app, out), 0);
    assert.equal(runBuild(['other'], app, out), 1);
  });
});

describe('assets next to a bundle', () => {
  test('[cli-t261] every package gets a folder of its own; the application fills assets itself', () => {
    const app = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/app', dependencies: { '@acme/a': '^1.0.0' } }),
      'dist/assets/i18n/en.json': '{"app":true}',
      'dist/assets/leyyo/types.json': '{"merged":true}',
      'node_modules/@acme/a/package.json': JSON.stringify({
        name: '@acme/a',
        dependencies: { '@acme/b': '^1.0.0', plain: '^1.0.0' },
      }),
      'node_modules/@acme/a/dist/assets/i18n/en.json': '{"a":true}',
      'node_modules/@acme/b/package.json': JSON.stringify({ name: '@acme/b' }),
      'node_modules/@acme/b/dist/assets/settings/default.json': '{"b":true}',
      'node_modules/plain/package.json': JSON.stringify({ name: 'plain' }),
    }).path;
    const out = path.join(app, 'bundle');
    const result = bundleAssets.copy(app, out);
    assert.deepEqual(result, { packages: ['@acme/a', '@acme/b'], isAppCopied: true });
    const read = (file: string): unknown =>
      JSON.parse(fs.readFileSync(path.join(out, 'assets', file), 'utf8'));
    assert.deepEqual(read('@acme/a/i18n/en.json'), { a: true });
    assert.deepEqual(read('@acme/b/settings/default.json'), { b: true });
    assert.deepEqual(read('i18n/en.json'), { app: true });
    assert.deepEqual(read('leyyo/types.json'), { merged: true });
  });
});

describe('the namespace lock', () => {
  /** A package `@acme/sales-api` whose src/namespace.ts derives its prefix. */
  const makeDerived = (): string =>
    testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/sales-api', version: '1.0.0' }),
      'src/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace();\n",
    }).path;
  const lockOf = (dir: string): unknown =>
    (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { leyyo?: unknown })
      .leyyo;
  const sink = (): { out: Writable; text: () => string } => {
    let text = '';
    const out = new Writable({
      write(chunk: Buffer, _encoding, done) {
        text += chunk.toString();
        done();
      },
    });
    return { out, text: () => text };
  };

  test(
    '[cli-t423] the first build locks a derived namespace; a rename fails until it is confirmed',
    { timeout: 30_000 },
    () => {
      const dir = makeDerived();
      const first = sink();
      assert.equal(runBuild(['manifest'], dir, first.out), 0);
      assert.deepEqual(lockOf(dir), {
        namespace: { prefix: 'acme.salesapi', derivedFrom: '@acme/sales-api' },
      });
      const manifest = JSON.parse(
        fs.readFileSync(path.join(dir, 'dist/leyyo.manifest.json'), 'utf8'),
      ) as Manifest;
      assert.equal(manifest.fqnPrefix, 'acme.salesapi');
      assert.deepEqual(manifest.namespace, {
        prefix: 'acme.salesapi',
        derivedFrom: '@acme/sales-api',
      });
      // The package is renamed: the derived namespace leaves the lock.
      const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({ ...json, name: '@acme/sales-service' }),
      );
      fs.rmSync(path.join(dir, 'dist'), { recursive: true });
      const second = sink();
      assert.equal(runBuild(['manifest'], dir, second.out), 1);
      assert.ok(second.text().includes('leyyo.core.namespace.changed'));
      assert.ok(second.text().includes("defineNamespace('acme.salesapi')"));
      assert.equal(fs.existsSync(path.join(dir, 'dist/leyyo.manifest.json')), false);
      assert.equal(runBuild(['manifest', '--rename-namespace'], dir, sink().out), 0);
      assert.deepEqual(lockOf(dir), {
        namespace: { prefix: 'acme.salesservice', derivedFrom: '@acme/sales-service' },
      });
    },
  );

  test('[cli-t424] a prefix written in src/namespace.ts wins and is not locked', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/sales-api', version: '1.0.0' }),
      'src/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.sales');\n",
    }).path;
    assert.equal(runBuild(['manifest', '.'], dir, sink().out), 0);
    assert.equal(lockOf(dir), undefined);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(dir, 'dist/leyyo.manifest.json'), 'utf8'),
    ) as Manifest;
    assert.deepEqual(manifest.namespace, { prefix: 'acme.sales' });
  });
});

describe('llms.md', () => {
  test('[cli-t429] the build writes dist/llms.md: the README, the API of the manifest and the use cases that name the package', () => {
    const root = testKit.tempFolder({
      '.git/HEAD': 'ref: refs/heads/main\n',
      'docs/use-cases.md': [
        '# Use cases',
        '',
        '## Orders that cannot be lost',
        '',
        '**In NestJS.** A queue by hand.',
        '',
        '**What Leyyo offers.** `@acme/orders` keeps them.',
        '',
        '**acme-u1** acme-t1',
        '**acme-d2** acme-t2 — @Inject in a constructor: Leyyo refuses it; in Nest it is the way',
        '',
        '## Something else',
        '',
        'Of `@acme/other` only.',
        '',
      ].join('\n'),
      'workspaces/orders/package.json': JSON.stringify({
        name: '@acme/orders',
        version: '1.2.0',
        description: 'Orders of Acme',
        peerDependencies: { '@leyyo/core': '^2.0.0' },
      }),
      'workspaces/orders/README.md': [
        '<!-- prettier-ignore-start -->',
        '<!-- banner:start -->',
        '```text',
        'BANNER',
        '```',
        '<!-- banner:end -->',
        '<!-- prettier-ignore-end -->',
        '',
        '🟩 leyyo',
        '',
        '# @acme/orders',
        '',
        'Keeps orders.',
        '',
        '## Setup',
        '',
        '```ts',
        '# not a heading',
        '```',
      ].join('\n'),
      'workspaces/orders/src/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.orders');\n",
      'workspaces/orders/src/order-locked.error.ts': `import { ErrorDef, BaseError } from '@leyyo/core';
@ErrorDef({ message: 'The order is locked', status: 423, fqn: 'acme.orders.OrderLockedError' })
export class OrderLockedError extends BaseError {}
`,
    }).path;
    const dir = path.join(root, 'workspaces/orders');
    assert.equal(
      runBuild(
        ['manifest'],
        dir,
        new Writable({
          write: (_c, _e, done) => {
            done();
          },
        }),
      ),
      0,
    );
    const text = fs.readFileSync(path.join(dir, 'dist/llms.md'), 'utf8');
    assert.ok(text.startsWith('# @acme/orders 1.2.0\n'));
    assert.ok(text.includes('npm install @acme/orders @leyyo/core'));
    assert.ok(!text.includes('BANNER'));
    assert.ok(!text.includes('🟩'));
    assert.ok(text.includes('## Guide\n\nKeeps orders.\n\n### Setup'));
    assert.ok(text.includes('# not a heading'));
    assert.ok(text.includes('### Errors'));
    assert.ok(
      text.includes(
        '- `OrderLockedError` (acme.orders.OrderLockedError), 423: The order is locked',
      ),
    );
    assert.ok(text.includes('### Orders that cannot be lost'));
    assert.ok(!text.includes('Something else'));
    assert.ok(
      text.includes(
        '## The NestJS way and the Leyyo way\n\n- @Inject in a constructor: Leyyo refuses it; in Nest it is the way',
      ),
    );
  });

  test('[cli-t483] llms.md adds the pitfalls (developer errors, capabilities, limits.md) after the API and the signatures last', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/store', version: '1.0.0' }),
      'README.md': '# @acme/store\n\nStores things.\n',
      'docs/limits.md': '# Limits\n\n## Size\n\nA value is at most 1 MB.\n',
      'src/index.ts': `import { DeveloperError } from '@leyyo/core';
export class MemoryStore {
  readonly capabilities = { hasTransactions: false };
  transaction(): void {
    throw new DeveloperError('acme.store.no-transactions', 'No transactions', {
      hint: 'This store runs none.',
      fix: 'Check capabilities.hasTransactions first.',
    });
  }
}
`,
    }).path;
    llmsDoc.write(dir, readManifest(dir));
    const text = fs.readFileSync(path.join(dir, LLMS_FILE), 'utf8');
    assert.ok(
      text.includes(
        [
          '## Pitfalls',
          '',
          '### Developer errors',
          '',
          '- `acme.store.no-transactions`: No transactions',
          '  - Why: This store runs none.',
          '  - Fix: Check capabilities.hasTransactions first.',
          '',
          '### Capabilities',
          '',
          '- `MemoryStore`: `hasTransactions: false`',
          '',
          '### Limits',
          '',
          '#### Size',
          '',
          'A value is at most 1 MB.',
        ].join('\n'),
      ),
      text,
    );
    assert.ok(text.indexOf('## Guide') < text.indexOf('## Pitfalls'), text);
    assert.ok(
      text.endsWith(
        '## Signatures\n\n```ts\nclass MemoryStore {\n  readonly capabilities: { hasTransactions: boolean; };\n  transaction(): void;\n}\n```\n',
      ),
      text,
    );
  });
});

describe('deprecations', () => {
  /** A package whose `@Deprecated` and JSDoc `@deprecated` agree on one member and not on two. */
  const makeDeprecated = (): string =>
    testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/orders', version: '2.4.0' }),
      'src/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.orders');\n",
      'src/order.service.ts': `import { Deprecated, Fqn, Injectable } from '@leyyo/core';
import { FQN } from './namespace.ts';
@Fqn(FQN)
@Injectable()
export class OrderService {
  /** @deprecated Since 2.4, removed in 3.0: use place. */
  @Deprecated({ since: '2.4', removeIn: '3.0', use: 'OrderService.place' })
  create(): void {}
  @Deprecated({ since: '2.4', removeIn: '3.0', use: 'OrderService.place', sunset: '2027-06-01' })
  update(): void {}
  /** @deprecated Only the tag. */
  cancel(): void {}
  place(): void {}
}
`,
    }).path;
  const collect = (): { out: Writable; text: () => string } => {
    let text = '';
    const out = new Writable({
      write(chunk: Buffer, _encoding, done) {
        text += chunk.toString();
        done();
      },
    });
    return { out, text: () => text };
  };

  test('[cli-t571] the build warns where @Deprecated and the JSDoc @deprecated tag disagree, and still passes', () => {
    const dir = makeDeprecated();
    const sink = collect();
    assert.equal(runBuild(['manifest'], dir, sink.out), 0);
    const lines = sink
      .text()
      .split('\n')
      .filter((l) => l.includes('warning:'));
    assert.equal(lines.length, 2);
    assert.ok(
      lines.some((l) =>
        l.startsWith(
          'src/order.service.ts:9 warning: acme.orders.OrderService.update has @Deprecated but no JSDoc @deprecated tag',
        ),
      ),
    );
    assert.ok(
      lines.some((l) =>
        l.includes('"@deprecated Since 2.4, removed in 3.0: use OrderService.place."'),
      ),
    );
    assert.ok(
      lines.some((l) =>
        l.includes(
          'acme.orders.OrderService.cancel has the JSDoc @deprecated tag but no @Deprecated of @leyyo/core',
        ),
      ),
    );
    assert.ok(!sink.text().includes('OrderService.create has'));
  });

  test('[cli-t572] llms.md lists the deprecated objects with their versions and what replaces them', () => {
    const dir = makeDeprecated();
    assert.equal(runBuild(['manifest'], dir, collect().out), 0);
    const text = fs.readFileSync(path.join(dir, LLMS_FILE), 'utf8');
    assert.ok(text.includes('## Deprecated'));
    assert.ok(
      text.includes(
        '- `acme.orders.OrderService.create` (method): deprecated since 2.4, removed in 3.0; use `OrderService.place`',
      ),
    );
    assert.ok(
      text.includes(
        '- `acme.orders.OrderService.update` (method): deprecated since 2.4, removed in 3.0, sunset 2027-06-01; use `OrderService.place`',
      ),
    );
    assert.ok(text.includes('- `acme.orders.OrderService.cancel` (method): deprecated\n'));
  });
});
