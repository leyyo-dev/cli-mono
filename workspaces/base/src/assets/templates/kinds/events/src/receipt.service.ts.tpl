import { Fqn, Injectable } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import type { OrderPlacedDto } from './order-placed.dto.ts';

/**
 * The receipts written for the orders that were placed, kept in the memory of the process so the
 * sample shows what the listener handled; a service keeps them in its database.
 */
@Injectable()
@Fqn(FQN)
export class ReceiptService {
  private readonly _lines: string[] = [];

  /** Writes the receipt of an order. */
  write(order: OrderPlacedDto): void {
    this._lines.push(`${String(order.quantity)} x ${order.product}`);
  }

  /** The receipts written so far, oldest first. */
  list(): readonly string[] {
    return this._lines;
  }
}
