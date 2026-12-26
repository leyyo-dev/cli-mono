import { Fqn, Input, inject } from '@leyyo/core';
import { Listener, OnEvent } from '@leyyo/broker';
import { FQN } from './leyyo/namespace.ts';
import { OrderPlacedDto } from './order-placed.dto.ts';
import { ReceiptService } from './receipt.service.ts';

/**
 * Handles the events of the orders in the consumer group `<service>.receipts`: every instance of
 * the service shares the messages, and a message whose handling fails comes again, then goes to
 * `orders.order-placed.dlq`.
 */
@Listener({ purpose: 'receipts' })
@Fqn(FQN)
export class OrderListener {
  private readonly _receipts = inject(ReceiptService);

  /** Writes the receipt of an order that was placed. */
  @OnEvent('orders.order-placed')
  @Input(OrderPlacedDto)
  placed(data: OrderPlacedDto): Promise<void> {
    this._receipts.write(data);
    return Promise.resolve();
  }
}
