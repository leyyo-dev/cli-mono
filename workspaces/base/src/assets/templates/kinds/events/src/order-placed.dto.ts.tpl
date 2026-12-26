import { Field, Fqn } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** An order that was placed: the body of `POST /orders` and the data of `orders.order-placed`. */
@Fqn(FQN)
export class OrderPlacedDto {
  @Field('leyyo.core.PlainText')
  product!: string;
  @Field('leyyo.core.Integer')
  quantity!: number;
}
