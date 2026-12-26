<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                     ░██
                                     ░██
 ░███████ ░██░████░███████ ░██████░████████░███████
░██    ░██░███   ░██    ░██     ░██  ░██  ░██    ░██
░██       ░██    ░█████████░███████  ░██  ░█████████
░██    ░██░██    ░██      ░██   ░██  ░██  ░██
 ░███████ ░██     ░███████ ░█████░██  ░████░███████

░██
░██
░██ ░███████ ░██    ░██░██    ░██ ░███████
░██░██    ░██░██    ░██░██    ░██░██    ░██
░██░█████████░██    ░██░██    ░██░██    ░██
░██░██       ░██   ░███░██   ░███░██    ░██
░██ ░███████  ░█████░██ ░█████░██ ░███████
                    ░██       ░██
              ░███████  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 create
🟩 scaffold
🟩 monorepo
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (@leyyo/create).

# create-leyyo

npm create leyyo <name>: the same as npm create @leyyo <name>, a new Leyyo application (or
monorepo)

```bash
npm create leyyo my-api
```

npm turns `npm create leyyo` into this package (`create-leyyo`), and `npm create @leyyo` into
`@leyyo/create`. This package has no code of its own: its command runs `create` of
[`@leyyo/create`](../create/README.md), a dependency of this package pinned to one version (so a current one, with a
current `@leyyo/cli`, is installed with it), so both create `my-api` the same way and take the
same flags (`--mono`, `--scope`, `--github`, `--doc`, `--fqn`, `--author`, `--core`, `--no-git`,
`--no-install`, `--no-banner`).
