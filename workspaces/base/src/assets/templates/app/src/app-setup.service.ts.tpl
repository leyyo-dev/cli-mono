import { Fqn, Injectable, OnBootstrap } from '@leyyo/core';
import { NodeHttpProvider } from '@leyyo/server-node';
import { FQN } from './namespace.ts';

/**
 * Attaches the HTTP server once the config is loaded, on `SERVER_PORT` or `PORT` (`ServerConfig` of
 * `@leyyo/server`), 8040 by default.
 */
@Injectable()
@Fqn(FQN)
export class AppSetup {
  /** Attaches the HTTP server. */
  @OnBootstrap()
  attach(): void {
    NodeHttpProvider.create().attach();
  }
}
