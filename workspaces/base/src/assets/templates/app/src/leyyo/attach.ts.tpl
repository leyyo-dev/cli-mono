import { BaseAttach } from '@leyyo/core';
import { NodeHttpProvider } from '@leyyo/server-node';

/** What this application runs on: `src/main.ts` applies it before the start. */
class Attach extends BaseAttach {
  protected process(): void {
    // The HTTP server, on `SERVER_PORT` or `PORT` (`ServerConfig`), 8040 by default.
    this.add(NodeHttpProvider.create());
  }
}

export const attach = new Attach();
