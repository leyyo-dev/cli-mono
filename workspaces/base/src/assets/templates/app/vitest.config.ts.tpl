import { leyyoVitest } from '@leyyo/test/vitest-config';

// The standard (TC39) decorators through esbuild, the tests of test/ on Node, and the @Lazy()
// classes loaded before the start, as if main.ts imported them (@leyyo/test/vitest-config).
export default leyyoVitest.config({ test: { setupFiles: ['./vitest.setup.ts'] } });
