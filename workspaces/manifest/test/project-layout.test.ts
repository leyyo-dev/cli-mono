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
  test('[cli-t1066] the reader takes the prefix from src/leyyo/namespace.ts, whatever stands in src', () => {
    const other = NAMESPACE.replace('velo.sales', 'velo.old');
    const both = { 'src/namespace.ts': other, 'src/leyyo/namespace.ts': NAMESPACE };
    assert.equal(packageNamespace.of(makePackage(both))?.prefix, 'velo.sales');
    assert.equal(packageNamespace.fileOf(makePackage(both)), 'src/leyyo/namespace.ts');
  });

  test('[cli-t1067] knows the modules of leyyo extract, and names the place of a file from before src/leyyo/', () => {
    for (const file of [
      'src/leyyo/gen/lazy.ts',
      'src/leyyo/gen/lazy.eager-main.ts',
      'src/leyyo/gen/isolated',
      '/x/src/leyyo/gen/models.js',
      'src/leyyo/gen/remotes.ts',
      'src/leyyo/gen',
    ]) {
      assert.equal(projectLayout.isGenerated(file), true, file);
    }
    for (const file of [
      'src/lazy.ts',
      'src/orders/gen/lazy.ts',
      'src/leyyo/attach.ts',
      'src/leyyo.lazy.gen.ts',
    ]) {
      assert.equal(projectLayout.isGenerated(file), false, file);
    }
    const old = {
      'src/namespace.ts': NAMESPACE,
      'src/leyyo.lazy.main.gen.ts': '',
      'src/leyyo.models.gen.ts': '',
    };
    const left = [
      { file: 'src/namespace.ts', target: 'src/leyyo/namespace.ts' },
      { file: 'src/leyyo.lazy.main.gen.ts', target: 'src/leyyo/gen/lazy.main.ts' },
      { file: 'src/leyyo.models.gen.ts', target: 'src/leyyo/gen/models.ts' },
    ];
    testMatch.same(projectLayout.leftovers(makePackage(old)), left);
    testMatch.same(
      projectLayout.leftovers(makePackage({ ...old, 'src/leyyo/attach.ts': '' })),
      left,
    );
    testMatch.same(projectLayout.leftovers(makePackage({ 'src/leyyo/gen/lazy.ts': '' })), []);
  });

  test('[cli-t1074] a guard and a namespace file count by what they call; another file of that name is left alone', () => {
    const guard =
      "import { packageGuard } from '@leyyo/core';\npackageGuard.register('@acme/sales', import.meta.url);\n";
    testMatch.same(projectLayout.leftovers(makePackage({ 'src/guard.ts': guard })), [
      { file: 'src/guard.ts', target: 'src/leyyo/guard.ts' },
    ]);
    testMatch.same(projectLayout.leftovers(makePackage({ 'src/leyyo/guard.ts': guard })), []);
    testMatch.same(
      projectLayout.leftovers(
        makePackage({
          'src/guard.ts': 'export class ApiKeyGuard {}\n',
          'src/namespace.ts': 'export interface Namespace {\n  id: string;\n}\n',
        }),
      ),
      [],
    );
  });
});

describe('leyyo extract in src/leyyo/', { timeout: 30_000 }, () => {
  test('[cli-t1068] writes its modules into src/leyyo/gen/, their imports from there', () => {
    const dir = makePackage(
      { 'src/leyyo/namespace.ts': NAMESPACE, ...sourcesOf('../leyyo/namespace.ts') },
      ENTITY_TYPES,
    );
    const result = generateTypes(dir, [], { isWrite: true });
    testMatch.same([...result.problems, ...result.lazy.problems], []);
    const lazy = read(dir, 'src/leyyo/gen/lazy.ts');
    assert.ok(lazy.includes("import('../../jobs/report.scheduler.ts')"), lazy);
    assert.ok(lazy.includes("new URL('../../jobs/report.scheduler.ts', import.meta.url)"), lazy);
    const isolated = read(dir, 'src/leyyo/gen/isolated.ts');
    assert.ok(isolated.includes("'../../tasks/admin.task.ts'"), isolated);
    const models = read(dir, 'src/leyyo/gen/models.ts');
    assert.ok(models.includes('export type OrderLookup = BaseLookup<string>;'), models);
    // A second run finds them up to date.
    const again = generateTypes(dir, []);
    testMatch.same(
      [again.isStale, again.lazy.isStale, again.models.isStale],
      [false, false, false],
    );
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
});
