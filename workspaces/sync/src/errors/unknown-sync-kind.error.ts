import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A kind the server does not keep. The only 404 of `SyncApi`: a package it has never seen is an
 * answer with `version: null`. Params `{ kind }`.
 */
@ErrorDef(FQN, {
  message: 'The server keeps no definitions of the kind {{kind}}',
})
export class UnknownSyncKindError extends NotFoundError {}
