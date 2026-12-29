import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { testMatch } from '@leyyo/core/testing';
import { bundleAssets, llmsDoc, LLMS_FILE, runBuild, writeManifest } from '@leyyo/build';
import { listOf, readManifest, type Manifest } from '@leyyo/cli-manifest';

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
    description: 'The application of Acme.',
    keywords: ['x-bare-app'],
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
    assert.equal(
      text,
      `manifest written: ${path.join('dist', 'leyyo.manifest.json')}\nsummary written: ${path.join('dist', 'leyyo.summary.json')}\n`,
    );
    assert.equal(runBuild([], app, out), 0);
    assert.equal(runBuild(['other'], app, out), 1);
  });

  test(
    '[cli-t601] the shipped types.json loses its indentation; the source keeps it',
    { timeout: 30_000 },
    () => {
      const { app } = makeRepo();
      const types = {
        version: 1,
        types: { 'velo.app.Bike': { fields: { name: { type: 'string' } } } },
      };
      const pretty = `${JSON.stringify(types, null, 2)}\n`;
      write(path.join(app, 'src/assets/leyyo/types.json'), pretty);
      write(path.join(app, 'dist/assets/leyyo/types.json'), pretty);
      writeManifest(app);
      assert.equal(
        fs.readFileSync(path.join(app, 'dist/assets/leyyo/types.json'), 'utf8'),
        JSON.stringify(types),
      );
      assert.equal(fs.readFileSync(path.join(app, 'src/assets/leyyo/types.json'), 'utf8'), pretty);
      // A file that is not JSON is left as it is.
      write(path.join(app, 'dist/assets/leyyo/types.json'), '{ broken');
      writeManifest(app);
      assert.equal(
        fs.readFileSync(path.join(app, 'dist/assets/leyyo/types.json'), 'utf8'),
        '{ broken',
      );
    },
  );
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
  /** A package `@acme/sales-api` whose src/leyyo/namespace.ts derives its prefix. */
  const makeDerived = (): string =>
    testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/sales-api', version: '1.0.0' }),
      'src/leyyo/namespace.ts':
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

  test('[cli-t424] a prefix written in src/leyyo/namespace.ts wins and is not locked', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/sales-api', version: '1.0.0' }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.sales');\n",
    }).path;
    assert.equal(runBuild(['manifest', '.'], dir, sink().out), 0);
    assert.equal(lockOf(dir), undefined);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(dir, 'dist/leyyo.manifest.json'), 'utf8'),
    ) as Manifest;
    assert.deepEqual(manifest.namespace, { prefix: 'acme.sales' });
  });

  test('[cli-t754] a prefix written over a derived one removes its lock, the other leyyo fields stay', () => {
    const dir = makeDerived();
    assert.equal(runBuild(['manifest'], dir, sink().out), 0);
    assert.notEqual(lockOf(dir), undefined);
    const file = path.join(dir, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { leyyo: Record<string, unknown> };
    fs.writeFileSync(file, JSON.stringify({ ...json, leyyo: { ...json.leyyo, fqn: 'kept' } }));
    fs.writeFileSync(
      path.join(dir, 'src/leyyo/namespace.ts'),
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.sales');\n",
    );
    fs.rmSync(path.join(dir, 'dist'), { recursive: true });
    assert.equal(runBuild(['manifest'], dir, sink().out), 0);
    const after = JSON.parse(fs.readFileSync(file, 'utf8')) as { leyyo?: Record<string, unknown> };
    assert.deepEqual(after.leyyo, { fqn: 'kept' });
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
      'workspaces/orders/src/leyyo/namespace.ts':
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
    assert.ok(
      text.includes(
        `<!-- Generated by leyyo-build ${llmsDoc.generator} manifest from the README, the manifest and the use cases of`,
      ),
    );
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

describe('llms.md names its generator', () => {
  test('[cli-t628] the header names the version of @leyyo/build that wrote it', () => {
    const own = JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'),
    ) as { readonly version: string };
    assert.equal(llmsDoc.generator, own.version);
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/store',
        version: '1.0.0',
        keywords: ['x-be-component'],
      }),
      'README.md': '# @acme/store\n\nStores things.\n',
      'src/index.ts': 'export const ready = true;\n',
    }).path;
    const text = llmsDoc.render(dir, readManifest(dir));
    assert.ok(
      text.startsWith(
        `# @acme/store 1.0.0\n\n<!-- Generated by leyyo-build ${own.version} manifest `,
      ),
      text,
    );
  });
});

describe('llms.md by the type of the package', () => {
  const SOURCE = {
    'README.md': '# @acme/thing\n\nThe README paragraph of the thing.\n\n## Setup\n\nInstall it.\n',
    'src/index.ts': 'export class Thing {\n  run(): void {}\n}\n',
  };

  const run = (dir: string): { readonly text: string; readonly warnings: readonly string[] } => {
    let printed = '';
    const out = new Writable({
      write(chunk: Buffer, _encoding, done) {
        printed += chunk.toString();
        done();
      },
    });
    assert.equal(runBuild(['manifest'], dir, out), 0);
    return {
      text: fs.readFileSync(path.join(dir, LLMS_FILE), 'utf8'),
      warnings: printed.split('\n').filter((l) => l.includes('warning:')),
    };
  };

  test('[cli-t589] an application gets a short llms.md: its name, its version and its description as one paragraph', () => {
    for (const type of ['x-bare-app', 'x-nest-app', 'x-ng-app']) {
      const dir = testKit.tempFolder({
        ...SOURCE,
        'package.json': JSON.stringify({
          name: '@acme/thing',
          version: '3.1.0',
          description: 'The service that  keeps\nthe things of Acme.',
          keywords: ['acme', type],
        }),
      }).path;
      const { text, warnings } = run(dir);
      assert.equal(llmsDoc.formOf(dir), 'short');
      assert.equal(
        text,
        [
          '# @acme/thing 3.1.0',
          '',
          `<!-- Generated by leyyo-build ${llmsDoc.generator} manifest from the package description of this version;`,
          'never edit it. -->',
          '',
          'The service that keeps the things of Acme.',
          '',
        ].join('\n'),
        type,
      );
      testMatch.same(warnings, []);
    }
    // Without a description the first paragraph of the README stands in for it.
    const dir = testKit.tempFolder({
      ...SOURCE,
      'package.json': JSON.stringify({ name: '@acme/thing', keywords: ['x-nest-app'] }),
    }).path;
    const { text, warnings } = run(dir);
    assert.ok(text.endsWith('-->\n\nThe README paragraph of the thing.\n'), text);
    assert.ok(!text.includes('Install it'), text);
    testMatch.same(warnings, []);
  });

  test('[cli-t686] the definition from the README skips headings, lists, quotes, tables, fences and comments, also a fence with a blank line inside', () => {
    const readme = [
      '# @acme/thing',
      '',
      '## About',
      '',
      '- a list item',
      '',
      '1. a numbered item',
      '',
      '```ts',
      'const fenced = 1;',
      '```',
      '',
      '<!-- a comment -->',
      '',
      '> a quote',
      '',
      '| a | table |',
      '',
      'The first  plain',
      'paragraph.',
      '',
    ].join('\n');
    const dir = testKit.tempFolder({
      ...SOURCE,
      'README.md': readme,
      'package.json': JSON.stringify({ name: '@acme/thing', keywords: ['x-nest-app'] }),
    }).path;
    const { text } = run(dir);
    assert.ok(text.endsWith('-->\n\nThe first plain paragraph.\n'), text);
    // A fence is removed whole, so the part after a blank line inside it is no paragraph.
    fs.writeFileSync(
      path.join(dir, 'README.md'),
      '# @acme/thing\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nThe paragraph.\n',
    );
    const fenced = run(dir).text;
    assert.ok(fenced.endsWith('-->\n\nThe paragraph.\n'), fenced);
  });

  test('[cli-t590] a library keeps the detailed llms.md: the guide, the API and the signatures', () => {
    for (const type of ['x-be-component', 'x-js-component', 'x-nj-component', 'x-ng-component']) {
      const dir = testKit.tempFolder({
        ...SOURCE,
        'package.json': JSON.stringify({
          name: '@acme/thing',
          version: '3.1.0',
          description: 'The things of Acme.',
          keywords: [type, 'x-mr-child'],
        }),
      }).path;
      const { text, warnings } = run(dir);
      assert.equal(llmsDoc.formOf(dir), 'detailed');
      assert.ok(text.startsWith('# @acme/thing 3.1.0\n'), type);
      assert.ok(text.includes('npm install @acme/thing'), type);
      assert.ok(text.includes('## Guide\n\nThe README paragraph of the thing.'), type);
      assert.ok(text.includes('## Signatures'), type);
      testMatch.same(warnings, []);
    }
  });

  test('[cli-t591] without a type keyword llms.md is detailed and the build warns; a short one without any definition warns too', () => {
    const untyped = testKit.tempFolder({
      ...SOURCE,
      'package.json': JSON.stringify({
        name: '@acme/thing',
        version: '1.0.0',
        keywords: ['x-mr-child', 'x-foo'],
      }),
    }).path;
    const first = run(untyped);
    assert.equal(llmsDoc.formOf(untyped), 'detailed');
    assert.ok(first.text.includes('## Guide'));
    testMatch.same(first.warnings, [
      'package.json warning: @acme/thing has no type keyword (x-be-component, x-nj-component, x-js-component, x-ng-component, x-bare-app, x-nest-app, x-ng-app, x-monorepo), so dist/llms.md is written in the detailed form of a library; add its type to the keywords.',
    ]);
    const bare = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/app',
        version: '1.0.0',
        keywords: ['x-bare-app'],
      }),
      'README.md': '# @acme/app\n\n## Setup\n\n- a list, not a paragraph\n',
      'src/index.ts': 'export const ready = true;\n',
    }).path;
    const second = run(bare);
    assert.equal(
      second.text,
      `# @acme/app 1.0.0\n\n<!-- Generated by leyyo-build ${llmsDoc.generator} manifest from the package description of this version;\nnever edit it. -->\n`,
    );
    testMatch.same(second.warnings, [
      'package.json warning: @acme/app has no description and its README no paragraph, so dist/llms.md holds only its name and version; add a description of what it is.',
    ]);
  });
});

describe('deprecations', () => {
  /** A package whose `@Deprecated` and JSDoc `@deprecated` agree on one member and not on two. */
  const makeDeprecated = (): string =>
    testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/orders',
        version: '2.4.0',
        keywords: ['x-be-component'],
      }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.orders');\n",
      'src/order.service.ts': `import { Deprecated, Fqn, Injectable } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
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

  test('[cli-t687] a deprecated literal value or config key is never warned about: it has no JSDoc of its own', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/orders',
        version: '2.4.0',
        keywords: ['x-be-component'],
      }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.orders');\n",
      'src/order-status.ts': `import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
// leyyo-define:literal
const ITEMS = ['draft', 'legacy-hold'] as const;
export type OrderStatus = (typeof ITEMS)[number];
export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;
defineLiteral(OrderStatusItems, FQN.of('OrderStatus'), {
  deprecated: { 'legacy-hold': { since: '2.4', removeIn: '3.0' } },
});
`,
      'src/pg.config.ts': `import { Alias, Config, Field } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
@Config(FQN.of('PgConfig'), { prefix: 'PG' })
export class PgConfig {
  @Alias('PG_HOSTNAME', { deprecated: { since: '2.4', removeIn: '3.0' } })
  @Field('text')
  host = 'localhost';
}
`,
    }).path;
    const sink = collect();
    assert.equal(runBuild(['manifest'], dir, sink.out), 0);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(dir, 'dist/leyyo.manifest.json'), 'utf8'),
    ) as Manifest;
    testMatch.same((manifest.deprecations ?? []).map((d) => d.kind).sort(), [
      'config-alias',
      'literal-value',
    ]);
    assert.ok(!sink.text().includes('warning:'), sink.text());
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

describe('driver directions', () => {
  test('[cli-t666] llms.md and leyyo list provider show the direction of a driver and of a provider', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/queue',
        version: '1.0.0',
        keywords: ['x-be-component'],
      }),
      'README.md': '# @acme/queue\n\nQueues things.\n',
      'src/index.ts': `
export abstract class QueueBase { static direction: ConnectionDirection = 'mixed'; }
export class QueueRedis extends QueueBase { static create() { return 1; } }
export class PushProvider extends Provider<unknown> {
  readonly area = 'push';
  static direction: ConnectionDirection = 'outbound';
  static create() { return 1; }
}
`,
    }).path;
    const manifest = readManifest(dir);
    const text = llmsDoc.render(dir, manifest);
    assert.ok(
      text.includes('### Providers\n\n- `PushProvider`, area `push`, direction `outbound`\n'),
      text,
    );
    assert.ok(text.includes('### Drivers\n\n- `QueueRedis`, direction `mixed`\n'), text);
    testMatch.same(listOf('provider', [manifest]), {
      columns: ['package', 'kind', 'name', 'area', 'direction', 'file'],
      rows: [
        ['@acme/queue', 'driver', 'QueueRedis', '', 'mixed', 'src/index.ts:3'],
        ['@acme/queue', 'provider', 'PushProvider', 'push', 'outbound', 'src/index.ts:4'],
      ],
    });
  });
});
