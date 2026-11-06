# Todo

- `@leyyo/build`, step 2: the manifest shipped with each package (`dist/leyyo.manifest.json`,
  written by `npm run build` with `@leyyo/build` as a dev dependency) and the checks across
  packages of leyyo/common-mono's `docs/STATUS.md` ("Build-time checks"); then the listings use
  the manifests of the dependencies too, and `leyyo openapi`.
- Not ported from the legacy `@leyyo/leyyo-cli`: the package.json rule engine (`apply`; the rules
  and their sessions do it now), `init`, `assets` (`copy-assets.cjs`), `minify` (terser,
  javascript-obfuscator) and the changelog writer.
