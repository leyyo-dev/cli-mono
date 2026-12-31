import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The version was published with another digest; the first one stays. Params `{ package, version,
 * digest }`, the digest the server holds.
 */
@ErrorDef(FQN, {
  message: '{{package}} {{version}} was published with another content; it needs a new version',
})
export class ManifestConflictError extends ConflictError {}
