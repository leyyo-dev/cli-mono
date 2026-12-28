import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { generateTypes, packageNamespace, projectLayout } from '@leyyo/cli-manifest';

const NAMESPACE =
  "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n";

/** A package `@acme/sales` with the given files, their paths relative to it. */
function makePackage(
  files: Readonly<Record<string, string>>,
  json: Readonly<Record<string, unknown>> = {},
): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3', ...json }),
    ...files,
  }).path;
}

const read = (dir: string, file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');

/** The sources of a package with a lazy, an isolated and an entity class; `fqn` is its import. */
const sourcesOf = (fqn: string): Record<string, string> => ({
  'src/jobs/report.scheduler.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { Scheduler } from '@leyyo/scheduler';
import { FQN } from '${fqn}';

@Fqn(FQN)
@Lazy()
@Scheduler({ pattern: '0 3 * * *' })
export class ReportScheduler {}
`,
  'src/tasks/admin.task.ts': `import { Fqn, Isolated } from '@leyyo/core';
import { FQN } from '${fqn}';

@Fqn(FQN)
@Isolated()
export class AdminTask {
  run(): string {
    return 'done';
  }
}
`,
  'src/entities/order.ts': `import { Field } from '@leyyo/core';
import { Entity } from '@leyyo/entity';
import { FQN } from '${fqn}';

@Entity(FQN.of('Order'))
export class Order {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('leyyo.core.PlainText') name!: string;
}
`,
});
const ENTITY_TYPES = { dependencies: { '@leyyo/entity-types': '^2.0.23' } };

describe('projectLayout', () => {
  test('[cli-t1065] the namespace file is the one that exists, src/leyyo/ first; a new one goes to src/leyyo/, but beside the generated files of a package that has not moved', () => {
    const placeOf = (...files: string[]): string =>
      projectLayout.namespaceIn(makePackage(Object.fromEntries(files.map((f) => [f, '']))));
    assert.equal(placeOf('src/namespace.ts'), 'src/namespace.ts');
    assert.equal(placeOf('src/leyyo/namespace.ts'), 'src/leyyo/namespace.ts');
    assert.equal(placeOf('src/namespace.ts', 'src/leyyo/namespace.ts'), 'src/leyyo/namespace.ts');
    // The old file still counts while src/leyyo/ has none.
    assert.equal(placeOf('src/namespace.ts', 'src/leyyo/attach.ts'), 'src/namespace.ts');
    assert.equal(placeOf('src/index.ts'), 'src/leyyo/namespace.ts');
    assert.equal(placeOf('src/leyyo.models.gen.ts'), 'src/namespace.ts');
    assert.equal(
      placeOf('src/leyyo.models.gen.ts', 'src/leyyo/attach.ts'),
      'src/leyyo/namespace.ts',
    );
    // The files an editor or a draft holds are asked for instead of the disk.
    const dir = makePackage({ 'src/index.ts': '' });
    const drafted = path.join(dir, 'src/namespace.ts');
    assert.equal(
      projectLayout.namespaceIn(dir, (f) => f === drafted),
      'src/namespace.ts',
    );
  });

  test('[cli-t1066] the reader takes the prefix from either place, and from src/leyyo/ when both exist', () => {
    const prefixOf = (files: Readonly<Record<string, string>>): string | undefined =>
      packageNamespace.of(makePackage(files))?.prefix;
    const other = NAMESPACE.replace('velo.sales', 'velo.old');
    assert.equal(prefixOf({ 'src/namespace.ts': NAMESPACE }), 'velo.sales');
    assert.equal(prefixOf({ 'src/leyyo/namespace.ts': NAMESPACE }), 'velo.sales');
    assert.equal(
      prefixOf({ 'src/namespace.ts': other, 'src/leyyo/namespace.ts': NAMESPACE }),
      'velo.sales',
    );
  });

  test('[cli-t1067] knows the modules of leyyo extract in both layouts and names the place of what is left of the old one', () => {
    for (const file of [
      'src/leyyo.lazy.gen.ts',
      'src/leyyo.lazy.main.gen.js',
      'src/leyyo.isolated.gen.ts',
      'src/leyyo.models.gen',
      'src/leyyo/gen/lazy.ts',
      'src/leyyo/gen/lazy.eager-main.ts',
      'src/leyyo/gen/isolated',
      '/x/src/leyyo/gen/models.js',
      'src/leyyo/gen/remotes.ts',
      'src/leyyo/gen',
    ]) {
      assert.equal(projectLayout.isGenerated(file), true, file);
    }
    for (const file of ['src/lazy.ts', 'src/orders/gen/lazy.ts', 'src/leyyo/attach.ts']) {
      assert.equal(projectLayout.isGenerated(file), false, file);
    }
    const old = {
      'src/namespace.ts': NAMESPACE,
      'src/leyyo.lazy.main.gen.ts': '',
      'src/leyyo.models.gen.ts': '',
    };
    // One layout, old or new, has nothing left over.
    testMatch.same(projectLayout.leftovers(makePackage(old)), []);
    testMatch.same(projectLayout.leftovers(makePackage({ 'src/leyyo/gen/lazy.ts': '' })), []);
    testMatch.same(projectLayout.leftovers(makePackage({ ...old, 'src/leyyo/attach.ts': '' })), [
      { file: 'src/namespace.ts', target: 'src/leyyo/namespace.ts' },
      { file: 'src/leyyo.lazy.main.gen.ts', target: 'src/leyyo/gen/lazy.main.ts' },
      { file: 'src/leyyo.models.gen.ts', target: 'src/leyyo/gen/models.ts' },
    ]);
  });
});

describe('leyyo extract in both layouts', { timeout: 30_000 }, () => {
  test('[cli-t1068] writes into src/leyyo/gen/ when src/leyyo/ exists, its imports from there, else beside src; the records are the same', () => {
    const moved = makePackage(
      { 'src/leyyo/namespace.ts': NAMESPACE, ...sourcesOf('../leyyo/namespace.ts') },
      ENTITY_TYPES,
    );
    const old = makePackage(
      { 'src/namespace.ts': NAMESPACE, ...sourcesOf('../namespace.ts') },
      ENTITY_TYPES,
    );
    const result = generateTypes(moved, [], { isWrite: true });
    testMatch.same([...result.problems, ...result.lazy.problems], []);
    const lazy = read(moved, 'src/leyyo/gen/lazy.ts');
    assert.ok(lazy.includes("import('../../jobs/report.scheduler.ts')"), lazy);
    assert.ok(lazy.includes("new URL('../../jobs/report.scheduler.ts', import.meta.url)"), lazy);
    const isolated = read(moved, 'src/leyyo/gen/isolated.ts');
    assert.ok(isolated.includes("'../../tasks/admin.task.ts'"), isolated);
    const models = read(moved, 'src/leyyo/gen/models.ts');
    assert.ok(models.includes('export type OrderLookup = BaseLookup<string>;'), models);
    testMatch.same(
      fs.readdirSync(path.join(moved, 'src')).filter((f) => f.endsWith('.gen.ts')),
      [],
    );
    // A second run finds them up to date.
    const again = generateTypes(moved, []);
    testMatch.same(
      [again.isStale, again.lazy.isStale, again.models.isStale],
      [false, false, false],
    );

    const before = generateTypes(old, [], { isWrite: true });
    assert.equal(fs.existsSync(path.join(old, 'src/leyyo')), false);
    assert.ok(read(old, 'src/leyyo.lazy.gen.ts').includes("import('./jobs/report.scheduler.ts')"));
    // But for the path of the import, the modules are the same.
    for (const [from, to] of [
      ['src/leyyo.lazy.gen.ts', lazy],
      ['src/leyyo.isolated.gen.ts', isolated],
      ['src/leyyo.models.gen.ts', models],
    ] as const) {
      assert.equal(read(old, from).replaceAll("'./", "'../../"), to, from);
    }
    testMatch.same(before.lazy.records, result.lazy.records);
  });

  test('[cli-t1069] a models module of the old layout left beside src/leyyo/ does not empty the new one', () => {
    const dir = makePackage(
      { 'src/namespace.ts': NAMESPACE, ...sourcesOf('../namespace.ts') },
      ENTITY_TYPES,
    );
    generateTypes(dir, [], { isWrite: true });
    fs.mkdirSync(path.join(dir, 'src/leyyo'));
    const result = generateTypes(dir, [], { isWrite: true });
    assert.equal(result.models.file, 'src/leyyo/gen/models.ts');
    assert.ok(read(dir, 'src/leyyo/gen/models.ts').includes('export type OrderLookup'));
  });

  test('[cli-t1070] several entries get one module each in src/leyyo/gen/; an import of the one module names the one to import', () => {
    const files = {
      'src/leyyo/namespace.ts': NAMESPACE,
      'src/jobs/report.scheduler.ts':
        sourcesOf('../leyyo/namespace.ts')['src/jobs/report.scheduler.ts'] ?? '',
      'src/worker.ts': 'export {};\n',
    };
    const json = { exports: { '.': './dist/main.js', './worker': './dist/worker.js' } };
    const dir = makePackage(
      { ...files, 'src/main.ts': "import './leyyo/gen/lazy.main.ts';\n" },
      json,
    );
    const result = generateTypes(dir, [], { isWrite: true });
    testMatch.same(result.lazy.problems, []);
    testMatch.same(
      result.lazy.modules.map((m) => [m.entry, m.file, m.records.length]),
      [
        ['src/main.ts', 'src/leyyo/gen/lazy.main.ts', 1],
        ['src/worker.ts', 'src/leyyo/gen/lazy.worker.ts', 0],
      ],
    );
    assert.ok(fs.existsSync(path.join(dir, 'src/leyyo/gen/lazy.main.ts')));

    const wrong = makePackage({ ...files, 'src/main.ts': "import './leyyo/gen/lazy.ts';\n" }, json);
    const messages = generateTypes(wrong, []).lazy.problems.map((p) => p.message);
    assert.ok(
      messages.some((m) => m.includes('Import ./leyyo/gen/lazy.main.ts instead')),
      messages.join('\n'),
    );
  });

  test('[cli-t1074] a guard in src keeps a package in the old layout, and is a leftover beside src/leyyo/; another guard.ts is not', () => {
    const guard =
      "import { packageGuard } from '@leyyo/core';\npackageGuard.register('@acme/sales', import.meta.url);\n";
    const old = makePackage({ 'src/guard.ts': guard });
    assert.equal(projectLayout.namespaceIn(old), 'src/namespace.ts');
    testMatch.same(projectLayout.leftovers(old), []);
    const both = makePackage({ 'src/guard.ts': guard, 'src/leyyo/namespace.ts': NAMESPACE });
    testMatch.same(projectLayout.leftovers(both), [
      { file: 'src/guard.ts', target: 'src/leyyo/guard.ts' },
    ]);
    const moved = makePackage({ 'src/leyyo/guard.ts': guard });
    assert.equal(projectLayout.namespaceIn(moved), 'src/leyyo/namespace.ts');
    testMatch.same(projectLayout.leftovers(moved), []);
    // A guard of an application, no package's.
    const other = 'export class ApiKeyGuard {}\n';
    assert.equal(
      projectLayout.namespaceIn(makePackage({ 'src/guard.ts': other })),
      'src/leyyo/namespace.ts',
    );
    testMatch.same(
      projectLayout.leftovers(
        makePackage({ 'src/guard.ts': other, 'src/leyyo/namespace.ts': NAMESPACE }),
      ),
      [],
    );
  });
});
