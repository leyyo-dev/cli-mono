import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A publication that does not hold what it says: a digest that is not of its content, or a manifest
 * of another package or version. Params `{ package, version, reason }`.
 */
@ErrorDef(FQN, {
  message: 'The publication of {{package}} {{version}} is not valid: {{reason}}',
})
export class InvalidPublicationError extends UnprocessableContentError {}
