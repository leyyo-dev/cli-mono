import { Alias, Config, Field, Port } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/** Where the application listens (`PRJ_*`), checked when the config loads at the start. */
@Config(FQN, { prefix: 'PRJ' })
export class PrjConfig {
  /** `PRJ_PORT`, else `PORT`: the port of the HTTP server, 1 to 65535; 3000 by default. */
  @Field('leyyo.core.Integer')
  @Port()
  @Alias('PORT')
  port = 3000;
}
