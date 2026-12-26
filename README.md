<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
          ░██░██
          ░██
 ░███████ ░██░██       ░█████████████  ░███████ ░████████  ░███████
░██    ░██░██░██░██████░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██       ░██░██       ░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██    ░██░██░██       ░██   ░██   ░██░██    ░██░██    ░██░██    ░██
 ░███████ ░██░██       ░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/cli-mono

The leyyo command line for Node.js: the leyyo monorepos as one cluster, their status, commands
run in all of them, and the cascade publish that raises the users of a published package. It
builds on `@leyyo/core` (logging, errors, DTOs) from the registry. All workspaces share one
version.

| Workspace    | Folder                    | Package               | What it is                                                                                                                                       |
| ------------ | ------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| manifest     | `workspaces/manifest`     | `@leyyo/cli-manifest` | the static manifest reader (ts-morph): listings, checks, `fillTypes`                                                                             |
| base         | `workspaces/base`         | `@leyyo/cli`          | the engine: cluster, projects, publish, commands                                                                                                 |
| build        | `workspaces/build`        | `@leyyo/build`        | `leyyo-build`: the manifest of a package in its build, its assets next to a bundle or as an edge module, its GraphQL SDL, its coverage, its SBOM |
| runner       | `workspaces/runner`       | `@leyyo/cli-runner`   | the `leyyo` and `leyyo-all` commands                                                                                                             |
| create       | `workspaces/create`       | `@leyyo/create`       | `npm create @leyyo <name>`: `leyyo new` without installing the CLI                                                                               |
| create-leyyo | `workspaces/create-leyyo` | `create-leyyo`        | `npm create leyyo <name>`: the same, unscoped                                                                                                    |

## Commands

| Command             | What it does                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run check`     | typecheck, lint, format check, knip and the tests                                                                                          |
| `npm run build`     | builds every workspace into its `dist/`; in a fresh checkout `prebuild` first compiles the two that build each other (`manifest`, `build`) |
| `npm test`          | runs the tests of every workspace                                                                                                          |
| `npm run test:dist` | runs the tests against the built `dist/` output                                                                                            |
| `npm run fix`       | formats and fixes lint problems                                                                                                            |
| `leyyo bump`        | raises the version of every changed workspace above HEAD (the build number)                                                                |
| `leyyo publish`     | tests, builds, checks every package loads, and publishes what the registry lacks                                                           |
