<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
          ░██░██
          ░██
 ░███████ ░██░██       ░██░████░██    ░██░████████ ░████████  ░███████ ░██░████
░██    ░██░██░██░██████░███    ░██    ░██░██    ░██░██    ░██░██    ░██░███
░██       ░██░██       ░██     ░██    ░██░██    ░██░██    ░██░█████████░██
░██    ░██░██░██       ░██     ░██   ░███░██    ░██░██    ░██░██       ░██
 ░███████ ░██░██       ░██      ░█████░██░██    ░██░██    ░██ ░███████ ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cli
🟩 bin

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/cli-runner

The `leyyo` and `leyyo-all` commands. They find `cluster.yaml` in the current folder or a parent
(see `@leyyo/cli`).

Install it once per machine: `npm i -g @leyyo/cli-runner`. Nothing a CI runs (`npm ci`,
`npm run build`, `npm test`, `npm run check`) needs it; it is for the developer's desk.

| `leyyo <command>` (this project)                                 | What it does                                                                                              |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `bump [minor\|major\|patch\|beta\|rc\|x.y.z]`                    | raises the version of every version file (the build number by default) and the lock file                  |
| `commit "<message>" [--staged]`                                  | `git add -A` (or only the staged files), raises the build number when needed, commits                     |
| `publish [-m "<message>"] [--registry k] [--minify] [--dry-run]` | commits (with a message), pushes, tests, builds, publishes what the registry lacks (Verdaccio by default) |
| `assets`                                                         | `src/assets` → `dist/assets` in every package folder                                                      |
| `banner`                                                         | the ASCII banner at the top of every README                                                               |
| `minify`                                                         | terser over `dist/**/*.js` with source maps; class and function names kept                                |
| `guard` / `guard install`                                        | the pre-commit version check / sets up `.githooks/pre-commit`                                             |
| `clean-check`                                                    | fails unless the tree matches a pushed commit                                                             |
| `status` (default)                                               | version, git state, staged message, what it uses and serves (needs `cluster.yaml`)                        |
| `stage <message>` / `unstage`                                    | stages or drops the message of the next commit or publish                                                 |
| `version [--registry k]`                                         | local version of each package and the one in the registry                                                 |
| `clear-dist` / `clear-nm`                                        | deletes `dist/` / `node_modules/` (the lock file stays)                                                   |

| `leyyo-all <command>` (every project)                | What it does                                    |
| ---------------------------------------------------- | ----------------------------------------------- |
| `show` (default)                                     | version, git state and staged message of each   |
| `graph`                                              | what each project uses, in publish order        |
| `pull`, `install`, `check`, `lint`, `format`, `test` | the command in every project, one after another |
| `clear-dist` / `clear-nm`                            | deletes `dist/` / `node_modules/` everywhere    |
| `publish [--force] [--registry k] [names...]`        | the cascade publish of `@leyyo/cli`             |

`help` lists the commands. Publishing to npm (`--registry npm`) is the developer's own call.
