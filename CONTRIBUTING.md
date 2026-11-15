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
- `workspaces/base` (`@leyyo/cli`) is the base of the monorepo (the leyyo `mon.3.11`). The static
  manifest reader (`readManifest`, the listings, the checks, `fillTypes`; ts-morph) is the light
  workspace `@leyyo/cli-manifest` in `workspaces/manifest`, the exception of `mon.3.11`: it
  depends only on `@leyyo/core` and `ts-morph`, and both the base and `@leyyo/build` (the
  `leyyo-build` bin, every project's dev dependency) depend on it as a peer, linked with `"*"`.
  So `@leyyo/build` never depends on `@leyyo/cli` and a project does not install the engine of
  the CLI (`@leyyo/common-http`, `@leyyo/i18n`, figlet, js-yaml, terser) to build. The base
  depends on no other workspace; it imports the reader from `@leyyo/cli-manifest` and does not
  re-export it. The tests of the reader live in `workspaces/manifest/test` (their ids kept);
  `@leyyo/build` keeps only `runBuild` and `writeManifest` and their tests.
- The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are.
- The CLI runs `git` and `npm` through a `Shell`; tests give a fake one and never touch real
  repositories.
- Tests import `describe`/`test` from `vitest` (never `it`) and assert with `node:assert`
  (`import { strict as assert } from 'node:assert'`) and `testMatch` of `@leyyo/core/testing`
  where it has no form; never Vitest's `expect`. ESLint asks for `test` and an assertion in every
  test. The tests `leyyo generate` writes follow the same rule; only a file snapshot keeps
  `expect(...).toMatchFileSnapshot`.
- Test projects are written with `testKit.tempFolder` of `@leyyo/test` (inside the temp folder of
  each test file, `vitest.setup.ts`), the guard tests use `guardSuite` of `@leyyo/test/vitest` and
  the errors a call throws are read with `testTool` of `@leyyo/core/testing`.
- Each test file runs in a temp folder of its own (`leyyo-test-cli-mono-XXXXXX`, made by
  `vitestKit.useTempRoot` of `@leyyo/test` in `vitest.setup.ts`, set as `TMPDIR`), removed with everything
  in it when the file ends. A run cut short (Ctrl-C, a crashed worker) leaves its folder behind; the
  next run removes the folders of this repository nothing changed for a day. Nothing else of the
  machine's temp folder is touched.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of
each package it changes and leaves the others as they are. Stage the files (`git add`), then
`leyyo commit "<message>"` raises the build number of the changed packages when needed. The
pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in
`HEAD` or moves the version of a package that did not change.
