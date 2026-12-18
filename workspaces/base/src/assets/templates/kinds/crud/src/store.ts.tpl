import { SqliteRecordStore } from '@leyyo/record-sqlite';
import { SQL_SQLITE_CONFIG, SqlSqlite } from '@leyyo/sql-sqlite';

// The entity store `main` on SQLite (node:sqlite, nothing to install or run): the file of
// SQL_SQLITE_FILE (.env), `:memory:` in the tests. A service of several pods runs on a server
// database instead; README.md, "Production", shows the two lines for PostgreSQL.
const database = SqlSqlite.create().configure(SQL_SQLITE_CONFIG).attach();
SqliteRecordStore.create().database(database).attach();
