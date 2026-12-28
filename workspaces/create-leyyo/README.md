<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                  888
                                  888
                                  888
 .d8888b 888d888 .d88b.   8888b.  888888 .d88b.
d88P"    888P"  d8P  Y8b     "88b 888   d8P  Y8b
888      888    88888888 .d888888 888   88888888
Y88b.    888    Y8b.     888  888 Y88b. Y8b.
 "Y8888P 888     "Y8888  "Y888888  "Y888 "Y8888

888
888
888
888  .d88b.  888  888 888  888  .d88b.
888 d8P  Y8b 888  888 888  888 d88""88b
888 88888888 888  888 888  888 888  888
888 Y8b.     Y88b 888 Y88b 888 Y88..88P
888  "Y8888   "Y88888  "Y88888  "Y88P"
                  888      888
             Y8b d88P Y8b d88P
              "Y88P"   "Y88P"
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
