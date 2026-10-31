import { BaseError, ErrorDef } from '@leyyo/core';

/** A command the CLI ran (`git`, `npm`) failed. */
@ErrorDef({
  message: '{{command}} failed in {{project}}',
  fqn: 'leyyo.cli.CliCommandError',
})
export class CliCommandError extends BaseError {}
