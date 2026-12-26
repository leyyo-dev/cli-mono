import { Get, Post } from '@leyyo/common-http';
import { Fqn, Input, NoInput, Output, inject } from '@leyyo/core';
import { Public } from '@leyyo/security';
import { Controller } from '@leyyo/server';
import { FQN } from './leyyo/namespace.ts';
import { OrderPlacedDto } from './order-placed.dto.ts';
import { OrderProducer } from './order.producer.ts';
import { ReceiptService } from './receipt.service.ts';
import { ReceiptsDto } from './receipts.dto.ts';

/** Places orders and shows what came of them; open to everyone (`@Public`) in this sample. */
@Controller()
@Public()
@Fqn(FQN)
export class OrdersController {
  private readonly _producer = inject(OrderProducer);
  private readonly _receipts = inject(ReceiptService);

  /** Places an order: publishes `orders.order-placed` and answers once the broker has it. */
  @Post('/orders')
  @Input(OrderPlacedDto)
  @Output(OrderPlacedDto)
  async place(order: OrderPlacedDto): Promise<OrderPlacedDto> {
    await this._producer.placed(order);
    return order;
  }

  /** The receipts the listener wrote for the orders it handled. */
  @Get('/receipts')
  @NoInput()
  @Output(ReceiptsDto)
  receipts(): ReceiptsDto {
    const dto = new ReceiptsDto();
    dto.lines = [...this._receipts.list()];
    return dto;
  }
}
