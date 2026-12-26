import { BaseAttach } from '@leyyo/core';
import { SqliteRecordStore } from '@leyyo/record-sqlite';
import { NodeHttpProvider } from '@leyyo/server-node';
import { SQL_SQLITE_CONFIG, SqlSqlite } from '@leyyo/sql-sqlite';

/** What this application runs on: `src/main.ts` applies it before the start. */
class Attach extends BaseAttach {
  protected process(): void {
    // The entity store `main` on SQLite (node:sqlite, nothing to install or run): the file of
    // SQL_SQLITE_FILE (.env). A service of several pods runs on a server database instead;
    // README.md, "Production", shows the two lines for PostgreSQL.
    this.add(SqlSqlite.create().configure(SQL_SQLITE_CONFIG));
    this.add(SqliteRecordStore.create().database('main'));
    // The HTTP server, on `SERVER_PORT` or `PORT` (`ServerConfig`), 8040 by default.
    this.add(NodeHttpProvider.create());
  }
}

export const attach = new Attach();
