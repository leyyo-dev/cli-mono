# Todo

- `@leyyo/build`, later (needs a decision): decorators made by helpers at run time (`methodDef`:
  template FQNs through `defineEndpoint`), and catalogs (units) generated from the manifest.
- Not ported from the legacy `@leyyo/leyyo-cli`: the package.json rule engine (`apply`; the rules
  and their sessions do it now), `init`, `assets` (`copy-assets.cjs`), `minify` (terser,
  javascript-obfuscator) and the changelog writer.
