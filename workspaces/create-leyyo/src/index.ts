import './guard.ts';

/**
 * Runs `npm create leyyo <name> [flags]`: `create` of `@leyyo/create`, so `npm create leyyo` and
 * `npm create @leyyo` create the same monorepo. Answers the exit code.
 */
export { create } from '@leyyo/create';
