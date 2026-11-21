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

# @leyyo/create

npm create @leyyo <name>: a new Leyyo monorepo from the templates of the leyyo command line

```bash
npm create @leyyo sales
```

creates `sales-mono` in the current folder: the root of a Leyyo monorepo (package.json, tsconfig,
ESLint, Prettier, Vitest, knip, the commit hook) and its base workspace `workspaces/base`
(`@leyyo/sales`), then runs `git init` and writes the README banners. It is `leyyo new` of
`@leyyo/cli-runner` without installing the CLI; the flags are the same:

| Flag                 | Default                                  |
| -------------------- | ---------------------------------------- |
| `--scope @velo`      | `@leyyo`                                 |
| `--github velo-dev`  | `leyyonet`                               |
| `--doc "<sentence>"` | `The <name> packages of Leyyo`           |
| `--fqn velo.x`       | `<scope>.<name>`                         |
| `--author "<name>"`  | `git config user.name`                   |
| `--core ^4.1.44`     | the latest `@leyyo/core` of the registry |
| `--no-git`           | runs `git init`                          |
| `--no-banner`        | writes the banners                       |
