# __PACKAGE__

__DESCRIPTION__

Notes kept in a database and served over HTTP: an entity (`src/note.ts`) with its repository
(`src/note.repo.ts`) and the standard routes of `@leyyo/entity-http` (`src/note.controller.ts`),
on SQLite (`src/leyyo/attach.ts`, the built-in `node:sqlite`: nothing to install or run).

```bash
npm install
npm run dev
```

```bash
curl -X POST http://localhost:8040/notes -H 'Content-Type: application/json' -d '{"title":"Milk","text":"Two bottles"}'
curl http://localhost:8040/notes
```

| Route               | What it does                                     |
| ------------------- | ------------------------------------------------ |
| `GET /notes`        | a page of notes (`limit`, `offset`, `fields`)    |
| `POST /notes`       | adds a note; 201                                 |
| `GET /notes/:id`    | one note, with its `ETag`                        |
| `PATCH /notes/:id`  | changes the given fields; `If-Match` takes a tag |
| `DELETE /notes/:id` | moves the note to the trash; 204                 |

| Script          | What it does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `npm run dev`   | runs `src/main.ts` and restarts it on every change                                   |
| `npm test`      | runs the tests in `test/`, on SQLite in memory                                       |
| `npm run build` | builds into `dist/`                                                                  |
| `npm start`     | runs the built `dist/main.js`; builds it first only when it is missing               |
| `npm run check` | checks the generated files, type checks, lints, checks the format and runs the tests |
| `npm run fix`   | writes the generated files (`leyyo gen`), formats and fixes the lint                 |

The collection is made at the start in `development` and `test` (`npm run dev`, `npm test`). Where
`DEPLOY_ENV` is another environment (or none, which counts as production) the start makes nothing:
run `leyyo run entity.schema` once as a deploy step, or the first write meets a missing table.

## Production

SQLite serves one process on one machine. A service of several pods runs on a server database:
install `@leyyo/sql-postgres` and `@leyyo/record-postgres`, and add them in
`src/leyyo/attach.ts` instead of the SQLite lines (`SQL_POSTGRES_*` in the environment):

```ts
import { PostgresRecordStore } from '@leyyo/record-postgres';
import { SQL_POSTGRES_CONFIG, SqlPostgres } from '@leyyo/sql-postgres';

// In process():
this.add(SqlPostgres.create().configure(SQL_POSTGRES_CONFIG));
this.add(PostgresRecordStore.create().database('main'));
```

The entity, its repository, its routes and the tests stay as they are. Before it goes live, put the
routes behind a security decorator of `@leyyo/security` instead of `@Public()`.

Coding agents: see `AGENTS.md`.
