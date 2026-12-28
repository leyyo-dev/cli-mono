import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** A command the CLI ran (`git`, `npm`) failed. */
@ErrorDef(FQN, {
  message: '{{command}} failed in {{project}}',
})
export class CliCommandError extends BaseError {}
