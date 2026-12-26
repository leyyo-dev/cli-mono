import { Field, Fqn } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** The receipts the listener wrote so far. */
@Fqn(FQN)
export class ReceiptsDto {
  @Field('leyyo.core.PlainText[]')
  lines!: string[];
}
