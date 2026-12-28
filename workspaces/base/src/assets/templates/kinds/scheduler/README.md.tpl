# __PACKAGE__

__DESCRIPTION__

A job that runs at its time: `src/report.scheduler.ts` writes the report of the day every morning
at 06:00 (`@Scheduler` of `@leyyo/scheduler`, timed in the process by croner,
`src/leyyo/attach.ts`), and `POST /reports/run` (`src/reports.controller.ts`) runs it now and answers how it ended.

```bash
npm install
npm run dev
```

```bash
curl -X POST http://localhost:8040/reports/run
```

| Script          | What it does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `npm run dev`   | runs `src/main.ts` and restarts it on every change                                   |
| `npm test`      | runs the tests in `test/`                                                            |
| `npm run build` | builds into `dist/`                                                                  |
| `npm start`     | runs the built `dist/main.js`; builds it first only when it is missing               |
| `npm run check` | checks the generated files, type checks, lints, checks the format and runs the tests |
| `npm run fix`   | writes the generated files (`leyyo extract`), formats and fixes the lint             |

## Production

The runs are kept in the memory of the process: in `development` and `test` with a warning, and a
start elsewhere (`DEPLOY_ENV`, none counts as production) is refused, since every pod would run
every job. A service of several pods keeps its runs in a shared store, so one pod claims each run,
and holds a lock while a job runs: install `@leyyo/scheduler-records`, `@leyyo/lock-records`, a
record store and its database (`@leyyo/record-postgres`, `@leyyo/sql-postgres`), and add them in
`src/leyyo/attach.ts` (`SQL_POSTGRES_*` in the environment):

```ts
import { LockRecords } from '@leyyo/lock-records';
import { PostgresRecordStore } from '@leyyo/record-postgres';
import { SchedulerRecords } from '@leyyo/scheduler-records';
import { SQL_POSTGRES_CONFIG, SqlPostgres } from '@leyyo/sql-postgres';

// In process(), before the line of croner:
this.add(SqlPostgres.create().configure(SQL_POSTGRES_CONFIG));
this.add(PostgresRecordStore.create().database('main'));
this.add(LockRecords.create().configure({ store: 'main' }));
this.add(SchedulerRecords.create().configure({ store: 'main' }));
```

One pod alone may keep the memory store with a stated reason (`SCHEDULER_MEMORY_REASON`). Before it
goes live, put `POST /reports/run` behind a security decorator of `@leyyo/security` instead of
`@Public()`.

Coding agents: see `AGENTS.md`.
