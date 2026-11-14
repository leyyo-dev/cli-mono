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

The static manifest itself (ts-morph: `readManifest`, the listings, the checks, `fillTypes`) is
read by `@leyyo/cli`, a peer dependency of this package: the engine of the CLI is the base of the
monorepo and depends on no other workspace (the leyyo `mon.3.11`), so this package builds on it.
`runBuild(args, cwd)` and `writeManifest(dir)` are its own API.
