import { BaseError, ErrorDef } from '@leyyo/core';

/** A container of `leyyo dev` did not answer its readiness check in time. */
@ErrorDef({
  message: '{{container}} was not ready after {{seconds}} s',
  fqn: 'leyyo.cli.DevNotReadyError',
})
export class DevNotReadyError extends BaseError {}
