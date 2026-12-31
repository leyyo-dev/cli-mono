<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
         888 d8b
         888 Y8P
         888
 .d8888b 888 888        88888b.d88b.   .d88b.  88888b.   .d88b.
d88P"    888 888        888 "888 "88b d88""88b 888 "88b d88""88b
888      888 888 888888 888  888  888 888  888 888  888 888  888
Y88b.    888 888        888  888  888 Y88..88P 888  888 Y88..88P
 "Y8888P 888 888        888  888  888  "Y88P"  888  888  "Y88P"
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Command-line tools for managing Leyyo monorepos, running commands, and publishing packages._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/cli-mono <img src="assets/project-icon.svg" alt="Leyyo CLI project icon" width="36" height="36" align="absmiddle">

The leyyo command line for Node.js: the leyyo monorepos as one cluster, their status, commands
run in all of them, and the cascade publish that raises the users of a published package. It
builds on `@leyyo/core` (logging, errors, DTOs) from the registry. All workspaces share one
version.

| Workspace                                                                               | Package                                                                    | What it is                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [manifest](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/manifest)         | [`@leyyo/cli-manifest`](https://www.npmjs.com/package/@leyyo/cli-manifest) | the static manifest reader (ts-morph): listings, checks, `fillTypes`                                                                                                                                                                                                                         |
| [base](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/base)                 | [`@leyyo/cli`](https://www.npmjs.com/package/@leyyo/cli)                   | the engine: cluster, projects, publish, commands                                                                                                                                                                                                                                             |
| [build](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/build)               | [`@leyyo/build`](https://www.npmjs.com/package/@leyyo/build)               | `leyyo-build`: the manifest of a package in its build, its assets next to a bundle or as an edge module, its GraphQL SDL, its coverage, its SBOM                                                                                                                                             |
| [runner](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/runner)             | [`@leyyo/cli-runner`](https://www.npmjs.com/package/@leyyo/cli-runner)     | the `leyyo` and `leyyo-all` commands                                                                                                                                                                                                                                                         |
| [create](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/create)             | [`@leyyo/create`](https://www.npmjs.com/package/@leyyo/create)             | `npm create @leyyo <name>`: `leyyo new` without installing the CLI                                                                                                                                                                                                                           |
| [create-leyyo](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/create-leyyo) | [`create-leyyo`](https://www.npmjs.com/package/create-leyyo)               | `npm create leyyo <name>`: the same, unscoped                                                                                                                                                                                                                                                |
| [ts](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/ts)                     | [`@leyyo/cli-ts`](https://www.npmjs.com/package/@leyyo/cli-ts)             | TypeScript language service plugin: Leyyo completions, diagnostics and quick fixes in VS Code and IntelliJ (FQNs of defineNamespace, the editor features the area packages bring through "leyyo": { "editor" }), on the engine of @leyyo/cli                                                 |
| [eslint](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/eslint)             | [`@leyyo/cli-eslint`](https://www.npmjs.com/package/@leyyo/cli-eslint)     | ESLint plugin of the Leyyo rules (size limits, file names, the config folder, hook imports, topic names, developer error and warning keys, FQNs by hand) and a recommended config, on the roles and names of @leyyo/cli-manifest; the same findings in the editor, in leyyo doctor and in CI |
| [schemas](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/schemas)           | [`@leyyo/cli-schemas`](https://www.npmjs.com/package/@leyyo/cli-schemas)   | JSON schemas (draft 2020-12) of the Leyyo files (texts, settings, cluster.yaml) for completion in VS Code and IntelliJ; leyyo editor maps them                                                                                                                                               |
| [sync](https://github.com/leyyo-dev/cli-mono/tree/main/workspaces/sync)                 | [`@leyyo/cli-sync`](https://www.npmjs.com/package/@leyyo/cli-sync)         | the contract of a server that `leyyo sync` registers with: the definitions and the manifests of packages, their digests and errors                                                                                                                                                           |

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
