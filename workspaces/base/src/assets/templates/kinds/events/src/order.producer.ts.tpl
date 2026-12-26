import { Fqn, Input } from '@leyyo/core';
import { Producer, Publish, published, type ProduceOptions } from '@leyyo/broker';
import { FQN } from './leyyo/namespace.ts';
import { OrderPlacedDto } from './order-placed.dto.ts';

/** Publishes the events of the orders on the broker `main` (`src/leyyo/attach.ts`). */
@Producer()
@Fqn(FQN)
export class OrderProducer {
  /** Publishes `orders.order-placed`; the data is checked against its DTO before it is sent. */
  @Publish('orders.order-placed')
  @Input(OrderPlacedDto)
  placed(data: OrderPlacedDto, options?: ProduceOptions): Promise<void> {
    return published(data, options);
  }
}
