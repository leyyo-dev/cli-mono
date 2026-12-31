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
  depends only on `@leyyo/core`, `@leyyo/cli-sync` and `ts-morph`, and both the base and `@leyyo/build` (the
  `leyyo-build` bin, every project's dev dependency) depend on it as a peer, linked with `"*"`.
  So `@leyyo/build` never depends on `@leyyo/cli` and a project does not install the engine of
  the CLI (`@leyyo/common-http`, `@leyyo/http`, `@leyyo/i18n`, figlet, js-yaml, terser) to build. The base
  depends on no other workspace; it imports the reader from `@leyyo/cli-manifest` and does not
  re-export it. The tests of the reader live in `workspaces/manifest/test` (their ids kept);
  `@leyyo/build` keeps only `runBuild` and `writeManifest` and their tests.
- `@leyyo/cli-sync` (`workspaces/sync`) is the contract of the server `leyyo sync` registers with: types,
  errors and the digest at its root, the routes in `@leyyo/cli-sync/api`. A server installs it, so it
  depends on no other workspace, and only `/api` needs `@leyyo/common-http` (an optional peer).
- Editor support lives here, next to the engine, so the terminal, CI and the editor show the same
  findings (user, 2026-11-15; not a separate `editor-mono`): `@leyyo/cli-ts` (`workspaces/ts`, a
  TypeScript language service plugin for VS Code and IntelliJ: completions such as the FQN prefix
  of `defineNamespace`, diagnostics, quick fixes), `@leyyo/cli-eslint` (`workspaces/eslint`, the
  mechanical rules, also in CI) and `@leyyo/cli-schemas` (`workspaces/schemas`, JSON schemas of
  the texts, the settings and `cluster.yaml`). They hold no logic of their own: a quick fix runs
  `generate` of `@leyyo/cli` (the code of `leyyo generate`), a diagnostic runs a check of the engine or
  the manifest reader, which `leyyo doctor` runs too, or walks the AST of the language service with
  the names of `@leyyo/cli-manifest/names` (the plugin cannot run the ts-morph reader per
  keystroke). The areas bring their editor features through `"leyyo": { "editor": { "entry" } }`
  (`EditorEntry` of `@leyyo/cli-ts`). The engine never depends on them. tsserver
  loads a plugin with `require`; `require` of the ESM engine works on Node 26 (checked
  2026-11-15), so VS Code needs `typescript.tsserver.nodePath` on a Node 26 when its own Node is
  older.
- The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are.
- `leyyo extract` writes `src/leyyo/gen/lazy.ts` beside `types.json` (`generateLazy` of
  `workspaces/manifest/src/lazy.ts`): a `lazyRecords.register(...)` of `@leyyo/core` per `@Lazy()`
  class, with the literal options of its area's decorator. An area that becomes lazy adds its
  decorator to `LAZY_KINDS` there and reads `lazyRecords.of(kind)` at its start. A host area
  (`Listener`/`OnEvent`, later `@Worker`/`@OnJob`, ...) names its method decorator too; its record's
  `data` is `{ options, methods: [{ member, args }] }`, sorted by member and then by the arguments,
  and the area builds the same from a loaded class for `lazyRecords.verify`. The methods are read
  from the class and from the classes of the package it extends, as the registry of the core reads
  the loaded class (`lazyRecords.hostDataOf`): a decorated method hides the base's decorator on the
  same member (`inherit: 'override'`), an override without the decorator keeps it; a base outside
  the package is a problem (its decorators cannot be read from the source). An area that needs
  several method decorators names them all (`GraphqlResolver`: its operations and their `@Input` /
  `@Output`, for the schema `@leyyo/graphql` builds at start); each method of its record then
  names its decorator too, `{ member, decorator, args }`, sorted by member, decorator and
  arguments, and the area compares a loaded class with the record in its own terms.
  `Controller` (`hasRoutes`) records `options` and `routes`, each route with `member`, `method`,
  `path`, `version` and, when set, `isEventStream`, `uploadStorage` and `bodyLimitBytes`
  (`@BodyLimit`, read statically: a number or a `const` of one; server-633), read from the controller
  and the classes of the package it extends (its contract), sorted by member, method, path and
  version; a base outside the package is a problem, and so is a route that another controller of
  the package serves (the lazy side is the one reported, as the server mounts it after the eager
  ones). The server builds the same from a loaded class. A package whose package.json names
  several entries (`main`, `exports`, `bin`) gets `src/leyyo/gen/lazy.<entry>.ts` per entry
  instead (`entryModules` there, cli-651): the records the entry's imports reach, the routes
  checked per entry, since the server mounts every record of the modules an entry imports.
- `leyyo extract` also writes `src/leyyo/gen/models.ts` (`generateModels` of
  `workspaces/manifest/src/models.ts`): the `{Model}Lookup` and `{Model}Ref` aliases of the
  entities, literals and enums that the package does not write itself (leyyo `nam.6.3`), read
  statically from the decorators (`@InLookup`, the `lookup` option of `@Entity`, `inRef`, the `id`
  field) and the `display` option of `defineLiteral` / `defineEnum`, in a `-types` package also
  from the literal markers and the exported enums. It never fails `leyyo extract`; what it leaves out
  is a warning. Packages of the `@leyyo` scope get nothing.
- The manifest records the direction of a driver (`ConnectionDirection` of `@leyyo/core`,
  broker-308) from its `static direction`, read statically (`workspaces/manifest/src/driver-direction.ts`):
  its own, else the one of the class it extends, in the package or in an installed package (its
  `src` when linked, else the `.js` of its `dist`; only the files that name the class are read). A
  class with `create` and a direction that is not named `*Provider` is a `driver` entry, a
  `*Provider` carries it beside its `area`. Only `'inbound'`, `'outbound'` and `'mixed'` written as
  literals count; any other value leaves the direction out and is a warning of `leyyo extract`.
  `leyyo list provider` and `dist/llms.md` show it.
- A field of the manifest that names a class holds a reference (`ManifestReference`: `Name`,
  `file#Name`, `ns.Name`, `@package/Name`; `docs/design.md`, "The references of a manifest entry
  follow one rule"). Read one with `manifestRef` of `workspaces/manifest/src/manifest-ref.ts` (`parse`,
  `nameOf`, `ofObject`, `resolve`, `isSame`, `callOf`), never with a string test of your own; the extractor
  writes one with `_ref`. A new field that names a class takes the same form.
  Never key or look up a class by its name alone, two of a package may share it: in the sources ask
  `packageClasses` (`find`, `refOf`), in a manifest compare `manifestRef.ofObject`.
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

- The end-to-end tests of the templates (`workspaces/base/test/new-templates.test.ts`) install the
  published CLI, so after a change that a published CLI cannot run they are skipped until it is
  published. To run them before, build, pack every workspace into one folder (`npm pack
--pack-destination <folder>`) and name it: `LEYYO_CLI_PACKS=<folder> npx vitest run new-templates`.
- A path of leyyo in a package (`src/leyyo/...`, a generated module) comes from
  `projectLayout` of `@leyyo/cli-manifest/names`, never from a string typed in another place.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of
each package it changes and leaves the others as they are. Stage the files (`git add`), then
`leyyo commit "<message>"` raises the build number of the changed packages when needed. The
pre-commit hook refuses a commit that leaves a changed package at its version in
`HEAD` or moves the version of a package that did not change. The one exception is `leyyo reset <x.y.z>`: a
fresh start of every package at one version, which commits only the versions and ranges it sets
and which the hook takes through `LEYYO_RESET`, only together with the one-shot token
`.git/leyyo-reset` that `leyyo reset` writes for its own commit (the hook removes it as it reads
it), so a `LEYYO_RESET` left exported in a shell never makes a later commit a reset. Workspaces
may be listed as globs (`packages/*`); an excluding entry (`!packages/x`) is refused.
