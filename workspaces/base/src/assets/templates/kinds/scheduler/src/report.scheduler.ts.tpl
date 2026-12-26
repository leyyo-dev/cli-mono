import { Fqn } from '@leyyo/core';
import { BaseScheduler, Scheduler, type SchedulerContext } from '@leyyo/scheduler';
import { FQN } from './leyyo/namespace.ts';

/** Writes the report of the day every morning at 06:00; `POST /reports/run` runs it now. */
@Scheduler({ pattern: '0 6 * * *', description: 'the report of the day' })
@Fqn(FQN)
export class ReportScheduler extends BaseScheduler<{ lines: number }> {
  /** Writes the report: here it only counts its lines, one per hour of the day so far. */
  override run(ctx: SchedulerContext): Promise<{ lines: number }> {
    const lines = new Date().getUTCHours() + 1;
    for (let line = 1; line <= lines && !ctx.signal.aborted; line++) {
      ctx.setProgress({ current: line, total: lines });
    }
    return Promise.resolve({ lines });
  }
}
