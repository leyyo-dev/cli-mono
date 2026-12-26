# Contributing

A Leyyo monorepo (the leyyo `mon` rules). Its packages live in `workspaces/<folder>` and each has its
own version; the root `workspaces` field lists them in build order. The developer tools (bump, commit,
publish, banner, generate) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing
a CI runs needs it.

## Dependencies

- `@leyyo/core` comes from the registry; it is a peer dependency of every package, and a dev
  dependency for its own tests.
- Inside this repository packages resolve to their source through the `__SCOPE__/__NAME__-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Every Leyyo monorepo has its own condition, so packages of another one resolve to their `dist/`.

## Code

English, JSDoc on every export, `.ts` extensions in relative imports, `import type`, full
strictness, no `any`, standard TC39 decorators, `@leyyo/core` imported first. FQNs come from each
package's `src/leyyo/namespace.ts` (prefix `__FQN__` in `base`, `__FQN__.<role>` in the others), never
typed by hand: `@Fqn(FQN)`, `@ErrorDef(FQN, { ... })` and `@Config(FQN, ...)` add the class name,
`FQN.of('X')` names anything else.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`. Every test name starts with its
  id, `[__ID__-t12] ...`, taken with `leyyo id __ID__ N --kind t` (the org's `docs/ids.json`); a
  `describe` title carries none. Tests assert with `node:assert` and `testMatch` of
  `@leyyo/core/testing`.
- Test runs are quiet: test workers write nothing to stdout (`vitest.setup.ts`).

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of
each package it changes and leaves the others as they are. Stage the files (`git add`), then
`leyyo commit "<message>"` raises the build number of the changed packages when needed
(`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook
(`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves
the version of a package that did not change.
