import { BROKER_NATS_CONFIG, BrokerNats } from '@leyyo/broker-nats';
import { BaseAttach } from '@leyyo/core';
import { NodeHttpProvider } from '@leyyo/server-node';

/** What this application runs on: `src/main.ts` applies it before the start. */
class Attach extends BaseAttach {
  protected process(): void {
    // The broker `main` on NATS JetStream: the servers of BROKER_NATS_SERVERS (.env names the
    // container ly-nats of this machine; src/broker.check.ts says so when no server answers).
    this.add(BrokerNats.create().configure(BROKER_NATS_CONFIG));
    // The HTTP server, on `SERVER_PORT` or `PORT` (`ServerConfig`), 8040 by default.
    this.add(NodeHttpProvider.create());
  }
}

export const attach = new Attach();
