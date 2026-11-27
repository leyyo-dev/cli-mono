import { transform } from 'esbuild';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// Leyyo uses standard (TC39) decorators. Vite's own transformer leaves them as they are and Node
// cannot run them yet, so .ts files are transformed with esbuild.
const tc39Decorators: Plugin = {
  name: 'leyyo:tc39-decorators',
  enforce: 'pre',
  async transform(code, id) {
    if (!id.endsWith('.ts') || id.includes('/node_modules/')) {
      return null;
    }
    const result = await transform(code, {
      loader: 'ts',
      format: 'esm',
      target: 'es2025',
      sourcemap: true,
      // Class and function names stay: Leyyo names classes in its messages.
      keepNames: true,
      sourcefile: id,
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
    });
    return { code: result.code, map: result.map };
  },
};

export default defineConfig({
  oxc: false,
  plugins: [tc39Decorators],
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
    environment: 'node',
    // The @Lazy() classes load before the start in tests, as if main.ts imported them.
    env: { LEYYO_LAZY: 'off' },
  },
});
