import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { lazyRecords } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { generateTypes, LAZY_FILE } from '@leyyo/cli-manifest';

/** A package `@acme/sales` (FQN prefix `velo.sales`) with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const all: Record<string, string> = {
    'namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
    ...files,
  };
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
    ...Object.fromEntries(Object.entries(all).map(([f, c]) => [`src/${f}`, c])),
  }).path;
}

/** A job marked `@Lazy()` with the given options of `@Scheduler`. */
const job = (
  options: string,
  head = 'export class',
): string => `import { Fqn, Lazy } from '@leyyo/core';
import { BaseScheduler, Scheduler } from '@leyyo/scheduler';
import { FQN } from '../namespace.ts';

@Fqn(FQN)
@Lazy()
@Scheduler(${options})
${head} ReportScheduler extends BaseScheduler {}
`;

const read = (dir: string): string => fs.readFileSync(path.join(dir, LAZY_FILE), 'utf8');

describe('leyyo gen of @Lazy() classes', () => {
  test(
    '[cli-t513] writes a record per lazy class with its literal options, its hash and the import of its file',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'jobs/report.scheduler.ts': job(
          "{ pattern: '0 3 * * *', timeoutMs: 600_000, canOverlap: false }",
        ),
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.problems, []);
      assert.equal(result.lazy.isWritten, true);
      const data = { pattern: '0 3 * * *', timeoutMs: 600_000, canOverlap: false };
      testMatch.same(result.lazy.records, [
        {
          fqn: 'velo.sales.ReportScheduler',
          kind: 'scheduler',
          file: 'src/jobs/report.scheduler.ts',
          className: 'ReportScheduler',
          data,
          hash: lazyRecords.hashOf('scheduler', data),
        },
      ]);
      const text = read(dir);
      // The class only as a type: the module never imports its file at start.
      assert.ok(
        text.includes("import type { ReportScheduler } from './jobs/report.scheduler.ts';"),
      );
      assert.ok(text.includes("load: () => import('./jobs/report.scheduler.ts'),"));
      assert.ok(
        text.includes(
          'export const reportSchedulerEntry: LazyEntry<ReportScheduler> = lazyRecords.register({',
        ),
      );
      assert.ok(text.includes(`hash: "${lazyRecords.hashOf('scheduler', data)}",`));

      // `--check`: up to date, then stale once the declaration changes; nothing is written.
      assert.equal(generateTypes(dir, []).lazy.isStale, false);
      fs.writeFileSync(
        path.join(dir, 'src/jobs/report.scheduler.ts'),
        job("{ pattern: '0 4 * * *', timeoutMs: 600_000, canOverlap: false }"),
      );
      const check = generateTypes(dir, []);
      assert.equal(check.lazy.isStale, true);
      assert.equal(check.lazy.isWritten, false);
      assert.equal(read(dir), text);
    },
  );

  test(
    '[cli-t514] a lazy class without an FQN, not exported, of no lazy area or with options that are not literal is a problem',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({
        'a.ts': job("{ pattern: process.env['PATTERN'] ?? '0 3 * * *' }"),
        'b.ts': job("{ pattern: '0 3 * * *', isEnabled: () => true }").replace(
          'ReportScheduler',
          'SyncScheduler',
        ),
        'c.ts': job("{ pattern: '0 3 * * *' }", 'class').replace(
          'ReportScheduler',
          'HiddenScheduler',
        ),
        'd.ts': `import { Lazy } from '@leyyo/core';
@Lazy()
export class Loose {}
`,
        'e.ts': `import { Fqn, Lazy } from '@leyyo/core';
import { FQN } from './namespace.ts';
@Fqn(FQN)
@Lazy()
export class OrderService {}
`,
      });
      const result = generateTypes(dir, [], { isWrite: true });
      testMatch.same(result.lazy.problems.map((p) => p.class).sort(), [
        'HiddenScheduler',
        'Loose',
        'OrderService',
        'ReportScheduler',
        'SyncScheduler',
      ]);
      assert.ok(result.problems.length >= 5);
      testMatch.same(result.lazy.records, []);
      // Nothing to record and no module yet: nothing is written.
      assert.equal(result.lazy.isWritten, false);
      assert.equal(fs.existsSync(path.join(dir, LAZY_FILE)), false);
    },
  );

  test(
    '[cli-t515] a package without lazy classes keeps its module, empty; without one it gets none',
    { timeout: 30_000 },
    () => {
      const dir = makePackage({ 'jobs/report.scheduler.ts': job("{ pattern: '0 3 * * *' }") });
      generateTypes(dir, [], { isWrite: true });
      fs.rmSync(path.join(dir, 'src/jobs/report.scheduler.ts'));
      const result = generateTypes(dir, [], { isWrite: true });
      assert.equal(result.lazy.isWritten, true);
      testMatch.same(result.lazy.records, []);
      assert.ok(read(dir).endsWith('export {};\n'));
      assert.equal(generateTypes(dir, []).lazy.isStale, false);

      const plain = makePackage({});
      const none = generateTypes(plain, [], { isWrite: true });
      assert.equal(none.lazy.isStale, false);
      assert.equal(fs.existsSync(path.join(plain, LAZY_FILE)), false);
    },
  );

  test(
    '[cli-t516] the module of a new application is the one leyyo gen writes for it',
    { timeout: 30_000 },
    () => {
      const template = fs.readFileSync(
        path.join(
          import.meta.dirname,
          '../../base/src/assets/templates/app/src/leyyo.lazy.gen.ts.tpl',
        ),
        'utf8',
      );
      const dir = makePackage({ 'leyyo.lazy.gen.ts': template });
      const result = generateTypes(dir, []);
      assert.equal(result.lazy.text, template);
      assert.equal(result.lazy.isStale, false);
      const main = fs.readFileSync(
        path.join(import.meta.dirname, '../../base/src/assets/templates/app/src/main.ts.tpl'),
        'utf8',
      );
      // Imported before the classes of the application, so a lazy one is never imported first.
      assert.ok(
        main.indexOf("import './leyyo.lazy.gen.ts';") < main.indexOf("import './app-setup"),
      );
    },
  );
});
