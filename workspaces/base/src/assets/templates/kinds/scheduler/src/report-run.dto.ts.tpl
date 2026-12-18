import { Field, Fqn } from '@leyyo/core';
import { FQN } from './namespace.ts';

/** A run of the report: its id, how it ended and what it wrote. */
@Fqn(FQN)
export class ReportRunDto {
  @Field('leyyo.core.PlainText')
  runId!: string;
  @Field('leyyo.core.PlainText')
  status!: string;
  @Field('leyyo.core.Integer')
  lines!: number;
}
