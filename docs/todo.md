# Todo

- `@leyyo/build`, later: decorators made by helpers at run time (`methodDef`), `requiresClass`
  through inherited class decorators, the `import()` in a hook without `await` of STATUS's
  "Build-time checks", and catalogs (units) generated from the manifest.
- Not ported from the legacy `@leyyo/leyyo-cli`: the package.json rule engine (`apply`; the rules
  and their sessions do it now), `init`, `assets` (`copy-assets.cjs`), `minify` (terser,
  javascript-obfuscator) and the changelog writer.
