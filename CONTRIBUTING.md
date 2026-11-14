# Contributing

Leyyo monorepo of the command line (the leyyo `mon` rules). The engine `@leyyo/cli` lives in
`workspaces/base`, the commands `@leyyo/cli-runner` in `workspaces/runner`. `@leyyo/core` comes
from the registry (leyyo/common-mono publishes it); `@leyyo/cli` is linked from `workspaces/base`
(`"*"`). The developer tools (version, commit, publish, banner) are this repository's own CLI,
installed globally (`npm i -g @leyyo/cli-runner`); there is no `commands/` folder.

- Inside this repository packages resolve to their source through the `@leyyo/cli-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
- `create-leyyo` (`workspaces/create-leyyo`) is the one package outside the `@leyyo` scope: npm
  turns `npm create leyyo` into `create-leyyo` only. It has no code of its own: its `index.ts`
  re-exports `create` of `@leyyo/create` (a peer dependency), which its bin runs.
- `workspaces/base` (`@leyyo/cli`) is the base of the monorepo (the leyyo `mon.3.11`): it depends
  on no other workspace. The static manifest reader (`src/manifest/`: `readManifest`, the
  listings, the checks, `fillTypes`) lives there; `@leyyo/build` (the `leyyo-build` bin) depends
  on it as a peer, linked with `"*"`, and keeps only `runBuild` and `writeManifest`. Its tests of
  the reader stay in `workspaces/build/test` (their ids never change) and import it from
  `@leyyo/cli`.
- The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are.
- The CLI runs `git` and `npm` through a `Shell`; tests give a fake one and never touch real
  repositories.

## Before committing

`npm run check` must pass. Every commit raises the version, the same in every workspace:
`leyyo commit "<message>"` raises the build number when needed. The pre-commit hook
(`leyyo guard`) refuses a commit whose version is not greater than the one in `HEAD`.
