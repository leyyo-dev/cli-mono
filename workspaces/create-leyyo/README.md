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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# create-leyyo

npm create leyyo <name>: the same as npm create @leyyo <name>, a new Leyyo monorepo

```bash
npm create leyyo sales
```

npm turns `npm create leyyo` into this package (`create-leyyo`), and `npm create @leyyo` into
`@leyyo/create`. This package has no code of its own: its command runs `create` of
[`@leyyo/create`](../create/README.md), so both create `sales-mono` the same way and take the same
flags (`--scope`, `--github`, `--doc`, `--fqn`, `--author`, `--core`, `--no-git`, `--no-banner`).
