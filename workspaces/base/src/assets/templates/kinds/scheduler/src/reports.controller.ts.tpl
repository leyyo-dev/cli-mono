import { Post } from '@leyyo/common-http';
import { Fqn, NoInput, Output } from '@leyyo/core';
import { scheduler } from '@leyyo/scheduler';
import { Public } from '@leyyo/security';
import { Controller } from '@leyyo/server';
import { ReportRunDto } from './report-run.dto.ts';
import { ReportScheduler } from './report.scheduler.ts';
import { FQN } from './leyyo/namespace.ts';

/** Runs the report now, besides its time; open to everyone (`@Public`) in this sample. */
@Controller({ path: '/reports' })
@Public()
@Fqn(FQN)
export class ReportsController {
  /** Runs the report and answers when it ended. */
  @Post('/run')
  @NoInput()
  @Output(ReportRunDto)
  async run(): Promise<ReportRunDto> {
    const triggered = scheduler.trigger(ReportScheduler);
    const record = await triggered.finished;
    const dto = new ReportRunDto();
    dto.runId = record.runId;
    dto.status = record.status;
    dto.lines = Number(record.result?.['lines'] ?? 0);
    return dto;
  }
}
