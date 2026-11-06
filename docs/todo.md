# Todo

- `@leyyo/build`, step 3: the decorator checks of leyyo/common-mono's `docs/STATUS.md` ("Build-time
  checks": targets, repeats, `requiresClass`, conflicts; the extractor reads `builtin(...)` and
  the decorators used on every class and member) and `leyyo openapi`.
- Not ported from the legacy `@leyyo/leyyo-cli`: the package.json rule engine (`apply`; the rules
  and their sessions do it now), `init`, `assets` (`copy-assets.cjs`), `minify` (terser,
  javascript-obfuscator) and the changelog writer.
