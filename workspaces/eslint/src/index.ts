// The guard comes first: a second copy of the package fails before any of its code runs.
import './leyyo/guard.ts';
import { plugin } from './plugin.ts';

export type { LeyyoPlugin } from './plugin.ts';

/**
 * The ESLint plugin of the Leyyo rules: `import leyyo from '@leyyo/cli-eslint'`, then
 * `leyyo.configs.recommended` in the project's `eslint.config`.
 */
export default plugin;
