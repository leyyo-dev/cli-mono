import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** A container of `leyyo dev` did not answer its readiness check in time. */
@ErrorDef(FQN, {
  message: '{{container}} was not ready after {{seconds}} s',
})
export class DevNotReadyError extends BaseError {}
