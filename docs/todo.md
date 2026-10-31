# Todo

- `@leyyo/build`: the compile-time manifest (ts-morph) and `leyyo-build check`, the build-time
  checks listed in leyyo/common-mono's `docs/STATUS.md`; a workspace of its own here.
- Not ported from the legacy `@leyyo/leyyo-cli`: the package.json rule engine (`apply`; the rules
  and their sessions do it now), `init`, `assets` (`copy-assets.cjs`), `minify` (terser,
  javascript-obfuscator) and the changelog writer.
