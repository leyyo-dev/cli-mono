import { BaseAttach } from '@leyyo/core';
import { CronerProvider } from '@leyyo/scheduler-croner';
import { NodeHttpProvider } from '@leyyo/server-node';

/** What this application runs on: `src/main.ts` applies it before the start. */
class Attach extends BaseAttach {
  protected process(): void {
    // The jobs are timed in this process by croner. Their runs are kept in memory: enough for one
    // pod while you work, refused at a start in production. A service of several pods keeps them in
    // a shared store; README.md, "Production", shows the lines.
    this.add(CronerProvider.create());
    // The HTTP server, on `SERVER_PORT` or `PORT` (`ServerConfig`), 8040 by default.
    this.add(NodeHttpProvider.create());
  }
}

export const attach = new Attach();
