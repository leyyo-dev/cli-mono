import { config, Fqn, Injectable, OnBootstrap } from '@leyyo/core';
import { NodeHttpProvider } from '@leyyo/server-node';
import { PrjConfig } from './config/prj.config.ts';
import { FQN } from './namespace.ts';

/** Attaches the HTTP server once the config is loaded, on the port of `PrjConfig`. */
@Injectable()
@Fqn(FQN)
export class AppSetup {
  /** Attaches the HTTP server. */
  @OnBootstrap()
  attach(): void {
    NodeHttpProvider.create()
      .http({ port: config.get(PrjConfig).port })
      .attach();
  }
}
