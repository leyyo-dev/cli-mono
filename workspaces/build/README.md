<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██                 ░██░██       ░██
░██                    ░██       ░██
░████████ ░██    ░██░██░██ ░████████
░██    ░██░██    ░██░██░██░██    ░██
░██    ░██░██    ░██░██░██░██    ░██
░███   ░██░██   ░███░██░██░██   ░███
░██░█████  ░█████░██░██░██ ░█████░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/build

The `leyyo-build` bin of a Leyyo package: `leyyo-build manifest [dir]` writes
`dist/leyyo.manifest.json` at the end of every package's `build` (`cli.3.5`), so the manifest
ships with the package. It fails, writing nothing, while a `@Field()` of the package is still
empty (`leyyo fill`).

The static manifest itself (ts-morph: `readManifest`, `unfilledFields`, `MANIFEST_FILE`) is read
by [`@leyyo/cli-manifest`](../manifest/README.md), a peer dependency of this package and its only
workspace: the light reader, so a project that builds with this package installs neither the
engine of the CLI (`@leyyo/cli`) nor its dependencies (the leyyo `mon.3.11`). `runBuild(args, cwd)`
and `writeManifest(dir)` are its own API.

## Next to a bundle

An application bundled with esbuild (or for a serverless function) runs every package from the one
bundle file, so `import.meta.url` no longer finds a package's `assets`. After bundling into a
folder, run:

```bash
leyyo-build assets dist/bundle
```

It copies the `dist/assets` of every package the application runs on (its `dependencies` and
theirs) into a folder per package, `dist/bundle/assets/@leyyo/core/i18n/en.json`, which
`packageAssets` of `@leyyo/core` reads, and the application's own `dist/assets` (with its merged
`leyyo/types.json`) into `dist/bundle/assets`. `bundleAssets.copy(appDir, outDir)` does the same
from code.
