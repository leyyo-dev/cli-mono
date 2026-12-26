import net from 'node:net';
import { DeveloperError, Fqn, InjectConfig, Injectable, OnBootstrap } from '@leyyo/core';
import { BrokerHost } from '@leyyo/broker';
import { BrokerNatsConfig } from '@leyyo/broker-nats';
import { FQN } from './leyyo/namespace.ts';

/** How long a server may take to accept a connection before it counts as not running. */
const ANSWER_TIMEOUT_MS = 2000;

/**
 * Says what to start when no NATS server of `BROKER_NATS_SERVERS` answers: without it the start
 * ends with the client's "connection refused" and no word on what is missing. It runs before the
 * broker opens, in every environment; the tests never import it, they run on the memory broker.
 */
@Injectable()
@Fqn(FQN)
export class BrokerCheck {
  @InjectConfig(BrokerNatsConfig)
  private accessor _config!: BrokerNatsConfig;

  /** Stops the start with the server to start when none accepts a connection. */
  @OnBootstrap({ before: [BrokerHost] })
  async check(): Promise<void> {
    const servers = this._config.servers;
    const answers = await Promise.all(servers.map((s) => this._answers(s)));
    if (answers.includes(true)) {
      return;
    }
    throw new DeveloperError(
      '__NAME__.broker.not-running',
      `No NATS server answers at ${servers.join(', ')}`,
      {
        servers,
        hint: 'The events of this application go through NATS JetStream (src/leyyo/attach.ts), at the servers of BROKER_NATS_SERVERS; .env names the container ly-nats of a developer machine, 127.0.0.1:44222.',
        fix: 'Start the container: docker start ly-nats (without it: docker run -d --name ly-nats -p 44222:4222 nats:2 -js). Or set BROKER_NATS_SERVERS in .env to a NATS server of yours that runs with JetStream.',
      },
    );
  }

  /** Whether `host:port` (or `tls://host:port`) accepts a TCP connection in time. */
  private _answers(server: string): Promise<boolean> {
    const address = server.replace(/^[a-z]+:\/\//, '');
    const at = address.lastIndexOf(':');
    const host = at < 0 ? address : address.slice(0, at);
    const port = at < 0 ? 4222 : Number(address.slice(at + 1));
    return new Promise((resolve) => {
      const socket = net.connect({ host, port });
      const end = (isOpen: boolean): void => {
        socket.destroy();
        resolve(isOpen);
      };
      socket.setTimeout(ANSWER_TIMEOUT_MS, () => {
        end(false);
      });
      socket.once('connect', () => {
        end(true);
      });
      socket.once('error', () => {
        end(false);
      });
    });
  }
}
