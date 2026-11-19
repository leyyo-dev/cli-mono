/**
 * The code of every diagnostic of `@leyyo/cli-ts` and of the areas it loads (`ts-plugin(97000)`
 * in the editor), outside the ranges of TypeScript's own codes; the `rule` in the message tells
 * them apart. The plugin adds it to the codes the editor asks quick fixes for.
 */
export const LEYYO_DIAGNOSTIC_CODE = 97000;

/** The source of the diagnostics, shown next to them in the editor. */
export const LEYYO_SOURCE = 'leyyo';

/** TypeScript's error for a module it cannot find (`Cannot find module './namespace.ts'`). */
export const MISSING_MODULE_CODE = 2307;
