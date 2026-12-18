import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testKit } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import { schedulerTesting } from '@leyyo/scheduler/testing';
import '../src/timing.ts';
import { ReportScheduler } from '../src/report.scheduler.ts';
import '../src/reports.controller.ts';

describe('reports', () => {
  // The application, started for these tests without a server; the runs are kept in memory.
  const app = vitestKit.useTestApp({});

  test('POST /reports/run runs the report and answers its run', async () => {
    const result = await app().inject({ method: 'POST', path: '/reports/run' });
    testKit.assertSuccess(result);
    const run = result.body as { runId: string; status: string; lines: number };
    assert.equal(run.status, 'success');
    assert.equal(run.lines, new Date().getUTCHours() + 1);
  });

  test('the job runs on its own too', async () => {
    const record = await schedulerTesting.run(ReportScheduler);
    assert.equal(record.status, 'success');
  });
});
