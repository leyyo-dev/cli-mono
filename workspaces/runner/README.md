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

| `leyyo <command>` (this project) | What it does                                                |
| -------------------------------- | ----------------------------------------------------------- |
| `status` (default)               | version, git state, staged message, what it uses and serves |
| `stage <message>` / `unstage`    | stages or drops the commit message of the next publish      |
| `version [--registry k]`         | local version of each package and the one in the registry   |
| `publish [--force]`              | publishes this project and every project that uses it       |
| `clear-dist` / `clear-nm`        | deletes `dist/` / `node_modules/` (the lock file stays)     |

| `leyyo-all <command>` (every project)                | What it does                                    |
| ---------------------------------------------------- | ----------------------------------------------- |
| `show` (default)                                     | version, git state and staged message of each   |
| `graph`                                              | what each project uses, in publish order        |
| `pull`, `install`, `check`, `lint`, `format`, `test` | the command in every project, one after another |
| `clear-dist` / `clear-nm`                            | deletes `dist/` / `node_modules/` everywhere    |
| `publish [--force] [--registry k] [names...]`        | the cascade publish of `@leyyo/cli`             |

`help` lists the commands. Publishing to npm (`--registry npm`) is the developer's own call.
