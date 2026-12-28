<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
         888 d8b
         888 Y8P
         888
 .d8888b 888 888
d88P"    888 888
888      888 888
Y88b.    888 888
 "Y8888P 888 888
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cli
🟩 monorepo
🟩 publish
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (a command-line tool).

# @leyyo/cli

The engine of the leyyo command line. A cluster is the set of projects under the folders of a
`cluster.yaml`; a project is a folder with a package.json, usually a monorepo, whose packages are
its workspaces (and the libraries of an Angular workspace in it).

```yaml
# ~/projects/cluster.yaml
name: leyyo
root: .
folders: [leyyo]
prefixes: [xx-, yy-, zz-] # legacy folders are skipped
registry:
  default: verdaccio
  available:
    verdaccio: http://localhost:4873
    npm: https://registry.npmjs.org
```

- The graph links a project to the projects whose packages it uses (dependencies, peer and dev);
  `cluster.projects` lists users after the projects they use.
- A project is changed when git has uncommitted files or a message is staged for it
  (`project.stage(message)`, kept in `.git/leyyo-staged`, never committed; cli-t230); every project that
  uses a changed one is affected.
- `cluster.publish({ registry, only })` publishes the changed projects, the pending ones
  (committed but not pushed or not in the registry) and the projects that use them whose ranges
  the new versions leave (a major, a minor on 0.x), in dependency order: those ranges become
  `^<version>` (links `*` stay), then `npm install` and `npm run check`; the package.json files
  and the lock are staged (a project where they hold a change nobody staged fails), `leyyo commit`
  commits what is staged with the staged message (or the projects that made it publish; the build
  number is raised), and `leyyo publish` pushes, tests (with coverage), builds, checks that the built packages load
  in Node.js, runs the root's `test:dist` script when it has one (the tests against the built packages; a failure stops the release before anything is published), writes the coverage of every package (`coverage/leyyo.coverage.json`, published in this run or not) and publishes what the registry lacks. A changed project without a staged message
  stops it (`leyyo.cli.publish.not-staged`): every changed project gives its own message, nothing
  bypasses it; a project that fails skips the projects using it, and only a project whose publish
  put a package into the registry counts as published.
  **Behaviour change (2026-12-25):** a range is only raised, never lowered: a used project whose
  checkout is older than the range changes nothing (cli-t1028; before, its users were published with
  a lower range). A project to publish that is behind its upstream, as the last `git fetch` knows it,
  stops the publish before it does anything, a dry run too (`leyyo.cli.publish.behind`, cli-t1029).
  A commit that fails gives the raised ranges and the lock back too, on disk and staged (cli-t1030).
  Each project asks the registry before its commit too: a range whose lowest version lacks an import,
  or a version below the `latest`, stops it with nothing committed and its files put back (cli-t1036).
  A project without a `package-lock.json` has none again after a failure; a publish that goes on
  commits the new one (cli-t1037).
- `cli.one(args, pwd)` and `cli.all(args, pwd)` are the commands of `@leyyo/cli-runner`. A
  `leyyo-all` command that fails in any project (and a publish with a failed or skipped project)
  throws `CliCommandError` naming them, so `leyyo-all` exits with 1. A flag a command does not take is
  refused before it does anything (`leyyo.cli.unknown-flag`), since 2026-12-25 also one with a single
  dash: `publish -dry-run` was taken as a word and published (cli-t1031). A word that starts with a
  dash goes after `--`; a commit message goes to `-m`.
- `nodeShell` ends a captured command after 2 minutes (`CAPTURE_TIMEOUT_MS`) and a shown one
  after 30 minutes (`RUN_TIMEOUT_MS`); `leyyo new` asks the registry for 10 seconds at most.
- `generate(pwd, kind, name, { flags, isDryRun, shell })` writes a new file of a kind (42 of them,
  `generateKinds()`) with its export, its
  text and its test, and answers the files and notes; `generateKinds()` lists the kinds. The
  files of a run are drafted first, so a run that would overwrite a file writes nothing. The
  kinds are described in the README of `@leyyo/cli-runner`.
- `newProject(parent, name, options)` creates the application `<name>` from the templates in
  `src/assets/templates/app`: `src/main.ts` serving `GET /hello` and, through `WebHost` of
  `@leyyo/app-web`, the files asked for at the root of the host (`/favicon.ico`, `/robots.txt`,
  `/llms.txt`, `security.txt`, the API catalog; cli-529), `src/leyyo/attach.ts`
  (`BaseAttach` of `@leyyo/core`, applied by `src/main.ts` before the start) adding the HTTP server on the port the server reads itself (`SERVER_PORT`, else
  `PORT`, 1 to 65535, 8040 by default; a bad value fails the start with `ConfigLoadError` naming
  `SERVER_PORT`), a test on the test kit, `npm run dev`
  (`leyyo extract --watch --run`; the server ends with npm however npm is stopped, also by `SIGKILL`),
  `npm start` (`prestart` builds a checkout without `dist/main.js`, cli-1046), `npm test` (its
  `vitest.config.ts` sets
  `LEYYO_LAZY=off`, so the `@Lazy()` classes load before the start in tests),
  `src/leyyo/gen/lazy.ts`, the records of the `@Lazy()` classes that `leyyo extract` writes (empty at
  first, imported first by `src/main.ts`, left out of Prettier), `npm run check` starting with
  `leyyo extract --check` (the step a CI runs: a stale `types.json` or lazy module fails it instead of
  being written by `npm test`), `npm run fix` starting with `leyyo extract`, a commit hook
  `.githooks/pre-commit` running `npx --no leyyo extract --check` and a `prepare` script that runs
  `leyyo extract` on `npm install`, so the first `npm run check` finds the generated files up to date,
  and sets `core.hooksPath` to `.githooks` (`git init` sets it too), `AGENTS.md` with
  `CLAUDE.md` and `.cursor/rules` pointing to it, and the namespace derived from the package name
  (`namespaceTool.derive` of `@leyyo/core`) locked in package.json. With `isMono` (`--mono`) it
  creates the monorepo `<name>-mono` from `src/assets/templates/mono`, whose hook guards the
  versions, whose base package has its guard and its namespace in
  `src/leyyo/`, whose packages version on their own, whose test
  names are plain (`[<project>-tN]` numbers are written only in a `@leyyo/*` project and in a
  repository that numbers its tests already), whose `npm run check` starts with
  `leyyo extract --check`, whose Vitest leaves out Vite's `module` condition, and which has no `docs/` (leyyo
  keeps one to-do list for every project). Templates are `*.tpl`,
  `dot-x` for `.x`, with the placeholders `__PACKAGE__`, `__SCOPE__/`, `__NAME__`, `__TEST_ID__`, `__BUILD_FLAGS__`, `__GITHUB__`,
  `__DESCRIPTION__`, `__AUTHOR__`, `__FQN__`, `__NAMESPACE_ARG__` and the versions `__V_*__`
  (the monorepo's `__CORE__`, `__BUILD__`, `__RUNNER__`, `__ESLINT__`); without `--github` the repository
  fields are left out, without `--scope` the package has none. `leyyo new` and `@leyyo/create`
  run it. The monorepo templates follow the roots of leyyo/lock-mono and leyyo/delayed-mono;
  change them when the root files of the leyyo monorepos change.
  `template` (`NewTemplate`: `crud`, `scheduler`, `serverless`, `events`; `leyyo new --template`, cli-420)
  writes the files of `src/assets/templates/kinds/<template>` over the application template (the
  same target wins) and changes what `TEMPLATE_SPECS` of `new-project.ts` says: the packages it adds
  (asked from the registry with the others), the packages, files and scripts it leaves out, the
  lines it adds to `.gitignore` and the placeholders of `AGENTS.md` (`__ENTRY__`, `__RUN_DEV__`,
  `__RUN_BUILT__`). A template with `isMono`, or an unknown one, is `leyyo.cli.new.invalid-option`.
  `test/new-templates.test.ts` makes each template, installs it from the local registry
  (`http://localhost:4873`), builds it, runs its `npm run check` and answers one request with the
  built application (cli-t827 to cli-t829; skipped when the registry does not answer or its CLI is older than the
  layout of the templates; `LEYYO_CLI_PACKS` runs them on local tarballs, see `CONTRIBUTING.md`).
  `platform` (`leyyo new --platform`, server-34) is the id of a platform of `platformCatalog` of
  `@leyyo/platform` that has a preset (`platformPresets` of `local/platform-presets.ts` reads the
  catalog; the CLI keeps no list of platforms): `src/main.ts` imports the preset and then
  `./caller-ip.ts` before `./leyyo/attach.ts`, `src/caller-ip.ts` adds `CallerIp` of
  `@leyyo/caller-ip` for every call (the only reader of the header a preset names; without it the
  start warns `leyyo.platform.preset.unread`), `@leyyo/platform` and `@leyyo/caller-ip` join the
  dependencies at the registry's latest versions and the README gets the section
  `Deploying to <platform>` on the reader, `CALLER_IP_TRUSTED_PROXIES` and `CALLER_IP_GEO`.
  `src/caller-ip.ts` also gives `CALLER_IP_GEO=false` as a default (`config.preset`), so the
  application never loads the address data of `@leyyo/caller-ip` (about 100 MB) unless the
  deployment sets `CALLER_IP_GEO=true` (cli-925, cli-t929). It goes with every template whose application keeps the package
  the platform runs (`packageName` of the entry, `@leyyo/server-node`), so not with `serverless`;
  that, `isMono` and a platform without a preset are `leyyo.cli.new.invalid-option`, naming the
  platforms (cli-t885, cli-t886; cli-t887 installs, builds and checks one and starts it with the
  platform's variable set).
  An application gets a `.env` (ignored by git) with `IS_LOCAL=true`, so its first `npm run dev`
  writes text log lines and Node says nothing of a missing `.env`; `leyyo new .` keeps a `.env`
  the folder has (cli-t740).
- `dependencyInfo(shell, root, { scope, registry })` lists the dependencies of a scope (`@leyyo`
  by default): where they are named and with which ranges, their copies in every `node_modules`
  (links counted once) and the registry's version; `updateDependencies(shell, root, options)`
  raises the old ranges to `^<version>` and runs `npm install`, the packages together: a raise
  whose new version needs a peer of the scope the project would not get comes back with its
  `misfits` and is not written. They are `leyyo info` and `leyyo update`.
- `codemods` is the map from package versions to codemods (cli-t833): `codemods.list()`,
  `codemods.find(name)` and `codemods.due(changes)`, the codemods whose `release` (a package and
  a version) the raises of `updateDependencies` cross, oldest first; `isAbove(version, range)`
  tells a release past a range from one below it. A breaking release adds its `Codemod` (`name`,
  `description`, `release`, `run(dir, { isWrite })`) to the list in `src/local/codemods.ts`.
  `layout` moves a package to `src/leyyo/` (`namespace.ts`, `guard.ts`, `attach.ts`, `gen/`), points
  the imports there and writes its own FQNs as `FQN.of('Name')`.
- `packageSearch.find(shell, cwd, words, { kind, scope, registry, cacheDir })` finds the exported
  objects of the published packages of a scope in their manifests on the registry (fetched with
  `npm pack` once per version, cached in `~/.cache/leyyo/manifests`), with their FQN, package,
  version and site page; `leyyo search`.
- `leyyoMcp.serve(context, transport?)` serves the project to coding agents over MCP (stdio by
  default) with the tools of `leyyoMcp.tools`: docs, list, manifest, search, doctor, fill,
  explain, the catalog of the running application, the to-dos of the last run and generate; `leyyoMcp.call(context, name, args)` answers
  one call without a transport. `leyyo mcp`. The plugin for Claude Code
  (`plugins/leyyo` of the repository) starts it and adds two skills.
- `runtimeCatalog.read(shell, root, { workspace, isBuild })` is the catalog of the built
  application (cli-t836, cli-t837): its start script runs as the task `cli.catalog`
  (`catalogTask`, defined by the same `--import` hook as `leyyo explain`; `appTask.run` is the
  runner both share), which writes the decorators of the registry (category, targets, repeat,
  inherit, tags, stereotype, contexts, `aliasOf`, `requiresClass`, `conflicts`), the stereotypes
  with what carries each and, when the core of the application exports `knownFqns`, its FQNs;
  `runtimeCatalog.part(catalog, part, contains?)` narrows one part by a text.
- `agentContext.refresh(root)` lists the `dist/llms.md` of the `@leyyo/*` packages the project
  names and has installed, with their versions, in its `AGENTS.md` between
  `<!-- leyyo:llms:start -->` and `<!-- leyyo:llms:end -->` (appended when the markers are
  missing; no `AGENTS.md`, nothing written), so a coding agent reads the docs of the versions
  installed and of nothing else. `leyyo add` and `leyyo update` run it (cli-437).
- `doctor(root, { isFix })` checks a project against the mechanical rules and answers the
  problems with their rule ids (`cli.3.2`, `g:npm.5.5`, `txt.1.7`...); with `isFix` it fixes what
  it can. The scripts it expects are the ones of the `leyyo new` templates. In an application a
  `src/assets/leyyo/types.json`, a `src/leyyo/gen/lazy.ts` or a `src/leyyo/gen/models.ts` that is
  missing or out of date (also a module edited by hand) is a warning under `leyyo.cli.gen`; a stale
  lazy module would start the `@Lazy()` classes by their old declaration, a stale models module
  types the lookups and refs wrong. `isFix` writes them with one run of `leyyo extract`. A field that
  a handler or an `@Infer` class reaches and whose type comes from a package without Leyyo records
  fails here and in `leyyo extract`: an input would lose it, so declare its type in the application
  (cli-t1049). **Behaviour change (2026-12-26):** it was a warning before; in a library it still is.
  An application that deploys to a platform with a preset in `platformCatalog` of
  `@leyyo/platform` gets the warnings of `leyyo.cli.platform` (server-34, cli-925): the platform
  is seen by a deployment file in the folder (`deployFiles` of its `PlatformEntry`: `fly.toml`,
  `Procfile`, `heroku.yml`, `railway.json`, `railway.toml`, `render.yaml`; the CLI keeps no list
  of them, cli-t926), by its variable in `env` (`platformCheck.detect`; `process.env` by default)
  or by the import of its preset. Each warning says of the sources what a start warning of
  `@leyyo/platform` says of the running process, and names it:

  | Start warning                    | What doctor sees                                                                                                                                                                                                        | What to do                                                                                                                               |
  | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
  | `leyyo.platform.preset.missing`  | a platform seen by a file or its variable; no source imports its preset and no leyyo package of the dependency tree does (cli-t974)                                                                                     | `isFix` writes the import into `src/main.ts` once `@leyyo/platform` is a dependency                                                      |
  | `leyyo.platform.preset.unread`   | the project loads a preset; no source imports `@leyyo/caller-ip` and no package a source imports brings it (cli-t973; the message says when it is not a dependency either)                                              | `leyyo add @leyyo/caller-ip`, then `pipeline.use(registry.get(CallerIp))` or `@CallerIp()`; or remove the preset. Never fixed (cli-t927) |
  | `leyyo.platform.proxy.untrusted` | a platform seen, `CALLER_IP_TRUSTED_PROXIES` named nowhere: not in one of its deployment files, not in `env`, not in a file of `config/`, not in a `config.preset(...)` of the sources or of a leyyo package (cli-t971) | set it in the deployment to the address or range the proxy connects from, never the platform's whole private range (cli-t928)            |

  A type import loads nothing and does not count. The `.env` of the project is not deployed and
  does not end the reminder (the message says where it names the key). A dashboard or a secret
  store of the platform is never seen, so there the reminder of `CALLER_IP_TRUSTED_PROXIES`
  stays. When the project has a config source that only a run of the application shows, the
  reminder says `CALLER_IP_TRUSTED_PROXIES is not seen statically` and names the source, instead
  of saying that the key is missing (cli-t972).

- A file of a dependency that cannot be read (its `package.json`, `leyyo.manifest.json` or
  `types.json` is no JSON) is skipped, and every other check runs (cli-t983). `doctor` answers it
  as a warning under `leyyo.cli.unreadable` with the package, the file, the line and the fix:
  install the package again, or build it when it is linked. Every other command logs the same
  warning when it ends. A broken `package.json` of the project itself is an error,
  `leyyo.cli.project.broken-json`, with its file and line; in `doctor` a problem under `mon`.
- `leyyo doctor` runs ESLint in a process beside the other checks (after them with `--fix`) and
  parses each package once, so a run takes about as long as ESLint needs to load the project's
  config: about 2 s for a monorepo of 9 packages, under 1 s for an application.
- `staticProject` is what `doctor` knows of a project without running it (common-2069); every
  check of doctor that reads a config key or asks whether a package is loaded asks it, so they
  all see the same sources.
  - `staticProject.config(dir, key, env?)` answers the `places` that give a key, the strongest
    first, in the order of `config.load` of `@leyyo/core`: a `config.preset(..., { isFixed: true })`,
    the variables of the run, the `.env` of the project, `config/<environment>.json`,
    `config/default.json`, the files of other environments, a `config.preset(...)`. A file of
    `config/` gives a key flat (`{ "MRP_ORDERS_TIMEOUT_MS": 34 }`) or by section path
    (`{ "mrp.work-orders": { "timeout": 34 } }`): the place of the second has `path`
    (`mrp.work-orders.timeout`) beside its `file`, and is found through the config sections of
    the manifests (`configPath`, `keyCase`, `isConfigKey`, `configKey`: the project's own from
    its sources, a package of the tree from its `dist/leyyo.manifest.json`). As in the core, the
    flat key of the files of the run stands over a value by path, and a value by path over a
    plain preset (cli-t978, cli-t979, cli-t980). Presets are
    read from the syntax of the sources (`src`, no tests) and of the built code of the leyyo
    packages of the dependency tree (those that need `@leyyo/core`; `e.preset({...})` of minified
    code too); a comment that names a key gives nothing. `value` is the value of the strongest
    place that holds for the environment of the run (`DEPLOY_ENV`, else `NODE_ENV`); a computed
    value (`KEY: proxies()`) is given without a value.
  - `unread` names what cannot be read without running: a `config.preset(...)` whose values or
    keys are not written out (a variable, a spread), a config file with a value by a section
    path no manifest names or by a key no `@ConfigKey` of its section is seen to read (the
    manifest of a package built before 2026-12-24 names no path; a file whose every value is
    mapped is not listed), `config.useSources(...)`,
    and a config package of the tree (`@leyyo/app-config*`). `doubts` adds why `value` may not be
    what a run reads. A finding judged by such a value says "not seen statically"; a key no
    place gives is never reported as missing while `unread` has an item.
  - `staticProject.usage(dir, name, sources)` says how a project loads a package or a module of
    one: `{ by: 'source' }` when a source imports it, `{ by: 'package', via }` when another
    package brings it. A package (`@leyyo/caller-ip`) counts when it is in the installed tree
    through the `dependencies` or `peerDependencies` of a dependency of the project that a
    source imports (`via: ['@acme/base', '@leyyo/caller-limit']`); a dependency nothing imports
    loads nothing, and `devDependencies` are no part of the tree. A module of a package
    (`@leyyo/platform/fly`) counts when the code of a leyyo package of the tree imports it.
  - `staticProject.share(work)` runs `work` with one reading of each project: the tree, the
    sources, the presets, the config files and the manifests are read once, whatever is asked.
    `doctor` collects its findings inside one; nothing is kept after it, so the next run reads
    the files again (cli-t981).
  - The checks that use it:

    | Check                                | Asked of `staticProject`                                                                                   |
    | ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
    | `leyyo.cli.platform`                 | `CALLER_IP_TRUSTED_PROXIES`; whether a preset module and `@leyyo/caller-ip` are loaded                     |
    | `leyyo.cli.graphql`                  | whether `@leyyo/graphql-http` or `@leyyo/graphql-ws` is loaded (cli-t974)                                  |
    | `leyyo.core.propagation.over-budget` | `PROPAGATION_MAX_BYTES`; the message says when the value it counted with is not seen statically (cli-t975) |
    | `leyyo.log.call-rule-*`              | `LOG_LEVELS_CALL` of every place that gives it; the finding names the file of the place (cli-t975)         |
    | `leyyo.cli.transport`                | the `<PREFIX>_INSECURE_REASON` and `TRANSPORT_TRUSTED_*` keys of the presets of `src` (cli-t976)           |

- `readmeGuarantees.find(text)` (and `findIn(dir)`) is the promise check of `doctor`
  (common-1598): a README sentence that says what a library `never` or `always` does, or that
  something runs `once` (`exactly once`, `at most once`, `runs once`, `once per ...`), names the
  test that proves it, as a test id in the sentence (`(core-t123)`). `doctor` warns once per
  library README (`leyyo.cli.guarantees`, with the lines) and never fails for it (cli-t630). Prose only: code
  fences, tables, headings, quotes, comments and code spans are skipped, and `once the ...` means
  "as soon as". No promise either (cli-678): an instruction to the reader (a sentence that starts
  with `Never`, `Always` or `Fix:`, a clause after `;` or `:` that starts with `never` or `always`
  and a verb, `...; never edit the generated file by hand`), advice after the reader as subject
  (`Applications import it from the /sdk entry and never install it themselves`, `Services read
caller, never the headers`), `always` of a test run (`Tested with ...: the memory store always,
MongoDB when its variables are set`), and the definitions of a `DeveloperError` (`a mistake in
the code or its setup, never a runtime failure`) and of a test package (`never a dependency of
production code`). A known defect that breaks a promise goes to the package's `limits.md`
  instead.
- `transportExceptions.find(root, folder, sources)` lists the exceptions of the transport policy
  of `@leyyo/core` (common-1660) written in a package, what `transportPolicy.exceptions()` and the
  health check `transport-exceptions` list at runtime: every `<PREFIX>_INSECURE_REASON` key of its
  env files (`.env`, `.env.*`) and config files (`config/*.json`, their flat keys) and of the
  `config.preset({ ... })` calls of the code of `src` (cli-t976), every
  `insecure:` option in the code of `src` (with its `reason` when it is a literal), and
  `TRANSPORT_TRUSTED_HOSTS` with `TRANSPORT_TRUSTED_REASON` of the same file, else of its base
  file (`.env`, `config/default.json`). A blank key of an example file (`.env.example`,
  `.env.sample`, `.env.template`) is a placeholder and skipped. `doctor` answers them as
  `transportExceptions` and `leyyo doctor` prints them as one section (`transport exceptions`,
  info, never failing; cli-t682); a blank reason, an `insecure` without `reason` and trusted hosts without
  a reason are warnings (`leyyo.cli.transport`; cli-t680, cli-t681), since the core refuses a
  blank reason in `staging` and `production`.
- `packageStability` is the stability check of `doctor` (`key.1.7`): a published library of the
  leyyo scope (`@leyyo/*` or `create-leyyo`, not `private`, a component type) carries exactly one
  keyword, `stable` or `experimental`, and one README line under the keyword lines that says the
  same, `Stability: stable — follows semantic versioning from 1.0.` or
  `Stability: experimental, no stability promise yet.` (the older
  `Stability: experimental — 0.x, no stability promise yet.` is still read as experimental and left
  as it is); a private package or an application
  carries none, and `--fix` removes it there. `expectedOf(dir, folder, json)` tells the keyword
  from the package's role: `stable` for the six stable drivers (`@leyyo/broker-kafka`,
  `@leyyo/cache-redis`, `@leyyo/sql-postgres`, `@leyyo/server-node`, `@leyyo/server-express`,
  `@leyyo/server-fastify`), `experimental` for any other driver (its `src` declares a
  `{Provider}{Driver}Setup` class of the data source rule or a `class X extends <Area>Provider`),
  `stable` for a base, a `-types` package, a `-testing` package and a single package, and `undefined` for the rest,
  which `doctor` reports as "set it by hand". `--fix` writes only a missing keyword (or replaces
  both); a single keyword already there is never changed, and the README line is written from
  it, with a `🟩 <keyword>` line when the README has green keyword lines (cli-t684). A driver becomes stable
  only by the user's word, then by adding it to the list in `src/local/stability.ts`.
  `newProject` with `isMono` marks the base workspace `stable`.
- `changelog.add(dir, version, message, now)` adds `## <version> (YYYY-MM-DD)` (the local day) with
  the message on top of the sections of `CHANGELOG.md` in `dir`; a new file starts with
  `# Changelog`, the text above the first section stays above it, the older sections are never
  rewritten, and a version that has its section already adds nothing (cli-t555). `changelog.addToFiles(dir)`
  adds `CHANGELOG.md` to the package's `files` when it lists them (npm packs the file on its own
  without a list). `leyyo commit` calls both for every published package whose version it raises
  (by the build number, by `bump` or by hand) and stages the files; an unstaged change in one of
  them stops it with `leyyo.cli.commit.unstaged`, and a failed commit puts them back (a changelog
  it created is removed, from the index too). A private package gets no changelog, and
  `leyyo reset` writes none.
- `doctorLint.find(root, { isFix })` runs the `leyyo/*` rules of `@leyyo/cli-eslint` (the size of
  classes and the naming rules of single files) with the project's own ESLint and config and
  answers `{ problems, fixed }`: a finding at `error` fails `leyyo doctor`, one at `warn` is a
  recommendation; with `isFix` the fixes of the rules are written. A config without the plugin
  gets the rules at their recommended levels and a warning; a project without the plugin one
  warning that says to install it.
- `leyyo doctor` warns about a `@Controller` of an application that `src/main.ts` never loads
  (`leyyo.cli.controller-unserved`, cli-t763): a controller is mounted once its file is loaded, so
  one written by hand or moved that nothing imports is served nowhere while the checks pass. An
  import in `src/main.ts`, through a barrel or another file, or a lazy `import('./x.ts')` serves
  it; a type import does not.
- `leyyo doctor` hints at a class whose leyyo decorators are all on its instance members (a DTO of
  `@Field`s, a plain class with a `@Deprecated()` method; `leyyo.cli.member-only-class`, a warning,
  cli-t771 to cli-t773): the core links such a class when its first instance is made
  (common-1728), so the start never checks it (variants, deprecations). A class decorator
  (`@Fqn(FQN)`, `@Dto()`) or a leyyo decorator on a static member links it at its definition. Only
  the names a file imports as values from a `@leyyo/*` package count (`Field as F`, `core.Field` of
  `import * as core`); a name alone, a local function or a type import does not. Read from the
  source with the TypeScript parser, never by loading the code.
- `leyyo doctor` reviews the fields of every package with `fieldReview` of `@leyyo/cli-manifest`
  (cli-t803): a validator decorator the type of its field already applies is a warning
  (`leyyo.cli.fill`) that `--fix` removes, one run for the whole package, never a pipe; a class
  whose `@Field`s say exactly what its TypeScript types say is offered for `@Infer()`
  (`leyyo.cli.infer`, a warning only: the developer drops the `@Field`s and adds the decorator).
- `editorFiles.write(root, { isIdea, isVscode })` is `leyyo editor`: VS Code tasks and IntelliJ
  run configurations for the repository commands, and the mappings of the schemas of
  `@leyyo/cli-schemas` installed in the project (plus `node_modules/.cache/leyyo/settings.schema.json`,
  the project's own `@Settings` classes); merged into the existing files by label, input id,
  schema name and `leyyo_*.xml`, so the developer's entries stay and a second run writes nothing.
- `fillPackages(dirs, pwd, { isWrite, isUpdate }, shell)` runs `fillTypes` of `@leyyo/cli-manifest` on
  every package and formats the written files with Prettier. It is `leyyo fill`; `doctor` reports
  the same findings under `leyyo.cli.fill`.
- `convertNest(dir, { isWrite, fqn, shell })` is `leyyo convert nest`: it turns a NestJS project
  into a Leyyo one with ts-morph and answers a `ConvertReport` (`renderConvertReport` writes it as
  text): module files go (their controllers and providers are imported by the entry point, the
  module file is deleted unless something of it is left), `@Injectable` keeps its name
  (`Scope.REQUEST` → `'call'`), constructor injection becomes `@Inject(X) accessor` fields
  (`forwardRef` → `lazyRef`), the lifecycle hooks become `@OnBootstrap`, `@OnReady`, `@OnDrain`,
  `@OnShutdown`, a controller gets `@Controller({ path })` of `@leyyo/server` and an FQN, its routes
  the decorators of `@leyyo/common-http` and one input DTO each (`@Param` → `@Path`, `@Query`,
  `@Headers('x')` → `@Header('x')`, a whole `@Body()` DTO extended; `ParseIntPipe` →
  `leyyo.core.Integer`), class-validator DTOs `@Field` with the rules of `@leyyo/rule-validator`
  and `@leyyo/rule-format`, and `@IsCountry` and `@IsCurrency` of `@leyyo/caller-geo`, the enums of `@IsEnum` a `defineEnum`, the exceptions the errors of
  `@leyyo/core` (an own `XException` renamed `XError` and its `x.exception.ts` moved to
  `x.error.ts` with ts-morph `move()`, written as `git mv` in a git repository), the entry point
  `lifecycle.start()` with the `NodeHttpProvider` (`enableCors()` → `cors`), relative imports the
  `.ts` extension and `import type` for the names that are only types (in every file of `src`), the
  `X-` form of a header the core names plainly its plain name (`headers['x-api-key']` →
  `headers['api-key']`, `headerAliases` of `@leyyo/core`), and the FQNs come from `src/leyyo/namespace.ts`,
  written with the prefix (`@Fqn(FQN)`, `FQN.of('Name')`). A single project gets the toolchain of
  `leyyo new` from the same templates (`appTemplates`): tsconfig.json on ES modules with the TC39
  decorators transformed (the strictness options it set stay), tsconfig.build.json, Vitest, ESLint,
  Prettier, `.nvmrc`, `src/assets/`, the scripts (`dev`, `check`, ...) and dev dependencies, Jest
  and the NestJS build removed; a workspace of a monorepo keeps its root's and only loses
  `experimentalDecorators` and `emitDecoratorMetadata`.
  String keys of providers become typed tokens in `src/tokens.ts` (custom providers
  `container.provide` in the entry point), the keys `@nestjs/config` reads `@Config` sections in
  `src/config/` (grouped by prefix, `registerAs` by namespace) read by `@InjectConfig`, guards,
  interceptors, pipes and middleware `defineCheck`, `defineInterceptor`, `definePipe` and
  `defineEnricher` under their names (`pipeline.use` for the global ones: `useGlobal*` and the
  `APP_GUARD`, `APP_INTERCEPTOR`, `APP_PIPE`, `APP_FILTER` providers), their `ConfigService` reads
  `config.get(Section).field`, a guard a check tagged `security` (a controller with routes no guard ran
  before gets a `review unsecured-routes` note, never `@Public()`; cli-t645), `@EventPattern` a
  `@Listener` of `@leyyo/broker`, the NestJS `Logger` `logger.named(fqn)`, `@Req()` the request of
  the handler context, `HttpException` subclasses the error of their status, `each: true` the
  `.items` rules, and `@nestjs/graphql` the decorators of `@leyyo/graphql` with a test of the
  schema against the `autoSchemaFile`. package.json loses NestJS and gets `"type": "module"`, a
  monorepo's `{name}-types` workspace takes the DTOs the routes expose, and the project's Prettier
  formats the written files (the lines of the markers read again after it).
  Every place is an item of `leyyo-convert.json` (`{ version: 1, source, items }`, the source of
  truth; `leyyo-convert.md` is generated from it) with a marker in the code, one prefix for one
  search: `// leyyo-convert#N:start <kind> [reason]` with `// > key: value` lines and
  `// leyyo-convert#N:end` around code, or a one-line note `// leyyo-convert#N:<kind> [reason] >
key: value` (`#` in YAML and `.env`). The ten kinds (`ConvertKindItems`): the notes `replaced`
  (one summary per file), `new`, `moved`, `redundant`, and the open kinds `manual`,
  `unsupported`, `unknown` (the original code stays live in its region, so it fails `tsc` once
  `@nestjs/*` is gone), `review`, `contract` (the new code in its region, the old as `> was:`) and
  `config`; the reason codes (`ConvertReasonItems`) and the keys (`ConvertKeyItems`) are fixed
  literals. Ids are unique in the project and never reused; a second run leaves the regions as
  they are (cli-t96, cli-t94). Without `isWrite` nothing is written. `checkConvert(dir)` (`leyyo convert nest
--check`, and `leyyo doctor` as `leyyo.cli.convert`) checks the pairs, the ids and the record,
  closes the items whose marker is gone, reports manual, unsupported and unknown as errors and
  review, contract and config as warnings; `clearConvert(dir, { isWrite })` (`leyyo convert
clear`) removes the notes and, once nothing is open, the record.
- `start(shell, root, { workspace, isProd, isMigrate, isSeed })` runs the application's `dev`
  script (or `build` and `start`); `isMigrate` / `isSeed` (`leyyo start --migrate` / `--seed`)
  set the `*_MIGRATE_ON_START=true` / `*_SEED_ON_START=true` of every area of `@leyyo/migrate`
  (`SQL_`, `DOCUMENT_`, `WIDECOLUMN_`, `GRAPHDB_`, `COLUMNAR_`, `SEARCH_`, `VECTOR_`, `TIMESERIES_`) in its environment, the same as setting them by hand; `addPackage(shell, pwd, specs, options)` adds one package or several (`leyyo add a b c`; with `isDev`, `--dev`, as dev dependencies only, cli-t1038) with their `@leyyo` peers (so `@leyyo/server` brings `@leyyo/platform`, its peer since 2026-12-23; `@leyyo/server-node` no longer names it). `@leyyo/platform` added to an application is noted with what makes a preset work: the import of the preset, `@leyyo/caller-ip` (with its `leyyo add` when the application lacks it) and `CALLER_IP_TRUSTED_PROXIES` (cli-925, cli-t930). A host package that only an import loads (`@leyyo/graphql-http`, `@leyyo/graphql-ws`) also gets `import '<name>';` in the entry of an application (`src/main.ts`), once; `leyyo doctor` warns of an application with `@GraphqlResolver` classes that loads neither (`leyyo.cli.graphql`).
  They are `leyyo start` and `leyyo add`.
- `runTask(shell, root, task, args, { workspace, isBuild })` runs a task of the application
  (`tasks` of `@leyyo/core`, e.g. `entity.schema`): its `start` script with `LEYYO_TASK` and
  `LEYYO_TASK_ARGS`, so the application opens its connections, runs the task and exits; without a
  task it lists them. It is `leyyo run [<task> [args]] [--build] [-w <workspace>]`; the words and
  flags after the task go to it as given (`leyyo run orders.import --count 5 -m note`), only
  `--build` and `-w` are the CLI's, and after `--` everything is the task's. The task, like the
  application of `leyyo start`, runs without a time limit; builds keep theirs.
  `leyyo migrate` and `leyyo seed` are its shortcuts for `leyyo run <area>.migrate` and
  `leyyo run <area>.seed` (`@leyyo/migrate`), with the same `--build` and `-w`: the area is their
  first word when it is no flag (`leyyo migrate document`), `sql` without one; what follows goes
  to the task unchanged: `leyyo migrate --mysql` runs the mysql connection `main`,
  `leyyo migrate --mysql reports` the one named `reports`, `leyyo migrate document --mongodb` the
  MongoDB store `main`, `leyyo migrate` every connection (`leyyo.cli.migrate.invalid-area` for an
  area that is no kebab-case word).
- `explain(shell, root, target, { workspace, isBuild })` is `leyyo explain` (cli-414): it runs the
  application's `start` script as the task `cli.explain` with `NODE_OPTIONS=--import=` its hook
  (`explain-hook`, which calls `explainTask.install`: the task is defined in the application's own
  `@leyyo/core` before its entry runs, never in npm's process), reads the answer the task writes to
  `LEYYO_EXPLAIN_OUT` and adds the places of the decorators from the manifest of the sources.
  `explainCollector.collect(core, target)` is what the task runs, on the core it is given (it
  imports only the types of `@leyyo/core`): the registry, `compileHandler` (planned again with
  `typedBySchema` when the core refuses the handler, so its route and pipeline still show), the
  container, the stereotypes and the type records; `explainRenderer.text(explanation)` is the text
  of the terminal. The JSON shape (`Explanation`, `version: 1`) is in the README of
  `@leyyo/cli-runner` (cli-t781 to cli-t788).
- `dev(shell, root, { workspace, isDashboard, isEnv, isDryRun, isStop, isMigrate, isSeed, home, probe })`
  is `leyyo dev`, the local development environment of one service (see below); `mergeEnv(text,
blocks)` is its `.env` merge and `loadDevCatalog(project, home)` its catalog with the overrides.
  `devServices.run(shell, root, { names, runner, isOrdered, isRestart, ... })` is `leyyo dev` of
  several services of a monorepo and `serviceRunner.run(specs, { spawn, signals, out, err,
isColor, stopWaitMs, probe, readyTimeoutMs, readyStepMs, isRestart, restartBaseMs, restartMaxMs,
restartResetMs })` the runner of their processes, whose lines it merges (a spec may name `after`
  and its `port`); `serviceOrder.of(calls)` is the start order of services that call each other,
  with the cycles it found.
- `hubSigner.sign(...)` signs a downstream message of the hub by
  hand, for an operator who sends it without the central application (a level change through the
  Kafka console producer): `hubSigning.sign` of `@leyyo/core` with the key of the file (an Ed25519
  private key as PEM, or the shared HMAC key), else of `HUB_SIGNING_KEY`, printed as one line of
  JSON with its `$signature`. The services open it on that channel only, within
  `HUB_SIGNATURE_MAX_AGE_MS` of the signing. No key, a key file that cannot be read, a message that
  is no JSON object and an empty channel are `leyyo.cli.hub.no-key`, `leyyo.cli.hub.key-file`,
  `leyyo.cli.hub.bad-json` and `leyyo.cli.hub.no-channel` (cli-t757, cli-t758; cli-538).

## `leyyo dev`

`leyyo dev [<name>...] [-w <app>] [--no-dashboard] [--no-env] [--dry-run] [--stop] [--migrate] [--seed] [--restart] [--no-wait]` in a service
project starts the service with what it needs, in one command:

1. **The servers.** The driver packages among the application's dependencies name their servers
   (the table below); `add` and `remove` of the overrides change the list. Before anything runs,
   a port of the application (`PRJ_PORT`, `PORT` or `SERVER_PORT` of its `.env`, `appPorts` of
   the overrides, else 8040, the default of `@leyyo/server`) that is a host port of the catalog
   fails with `leyyo.cli.dev.port-taken`, as does a host port two of its servers share.
2. **The containers** run through docker compose, in the compose project `leyyo-resources` of
   leyyo's test containers (`test-containers/compose.yaml` of leyyo/docker-compose) and its
   network `ly`. `leyyo dev` writes the compose file of its catalog and overrides to
   `~/.leyyo/dev/compose.yaml` (one service per server, `ly-postgres` in the profile `postgres`;
   rewritten on every run) and runs
   `docker compose -p leyyo-resources -f ~/.leyyo/dev/compose.yaml --profile <name>... up -d --no-recreate <container>...`
   for the missing and stopped containers of the service: compose pulls a missing image (with
   the platform of an amd64-only image), creates a missing container and starts a stopped one; a
   paused one is unpaused, a running one used. `--no-recreate` keeps every container of the
   project as it is, also one that leyyo's compose file started: a container is never made
   again, stopped or removed (cli-t131). A container of the same name made without compose (`docker run`, an
   older `leyyo dev`) is started with plain `docker start`, used as it is and reported (remove it
   to let compose make it). Then each is waited for: its first host port, then its health where
   its service has a healthcheck (`ly-mongo` sets up its replica set, `ly-mssql` its database
   there), then its readiness command (`docker exec`, e.g. `pg_isready`), 120 seconds by default
   (`DevNotReadyError` past it). Without `docker compose` (the compose plugin of docker v2)
   `leyyo dev` stops with `leyyo.cli.dev.no-compose`; there is no `docker run` fallback.
   `leyyo dev --stop` stops the running containers of the service that the project owns
   (`docker compose ... stop`; they stay, with their data) and starts nothing.
   `docker compose -p leyyo-resources -f ~/.leyyo/dev/compose.yaml ps` lists the containers of
   the project, the first lines of the file say so too.
3. **The `.env`** of the application gets the variables of its drivers (the "Env" blocks of the
   catalog). Only missing keys are written, appended under a comment `# leyyo dev: ly-postgres
(@leyyo/sql-postgres)`, and empty ones (`KEY=`) filled where they stand; comments, blank lines
   and the order stay. A key the developer set to another value is kept and reported (`kept in
.env`), never overwritten (cli-t134). `--no-env` leaves the file alone.
4. **The dashboard**, the Aspire Dashboard (`ly-aspire-dashboard`, image
   `mcr.microsoft.com/dotnet/aspire-dashboard:13.6.5`): OTLP over gRPC on 48889 and over HTTP on
   48890, the UI on `http://localhost:48888`. It runs without a login and without an OTLP key,
   for local use only, and keeps its data in memory only (no volume; a restart starts empty).
   `--no-dashboard` leaves it out.
5. **The service** runs as `leyyo start` runs it (its `dev` script, `--migrate` and `--seed` as
   there), with `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:48890` added to its environment,
   so `@leyyo/app-otel` sends its traces to the dashboard. Ctrl-C stops the service; the
   containers keep running for the next start.

`--dry-run` prints the docker commands and the `.env` changes and runs or writes nothing (the
compose file neither); it still asks docker (`docker ps`) what exists, and without docker lists
every step.

### Several services (a monorepo)

At the root of a monorepo with several applications (`x-bare-app`, `x-nest-app` workspaces; a
playbook is one) `leyyo dev` runs them all together, `leyyo dev orders web` those named (a folder
or package name each). One name, `-w <app>` and a run inside the folder of one application run
that one alone, as above. `devServices.run(shell, root, { names, ...the options of dev, runner })`
is the code (cli-t897 to cli-t907, cli-t909 to cli-t917). `--restart` and `--no-wait` are flags
of this case only; one service alone runs in the terminal as before.

- **The servers** are the union of what the services need, each container once: every service is
  prepared as above (its own catalog and `leyyo.dev`, its own `.env`), and a container an earlier
  service of the run made ready is used by the later ones without another docker command. Two
  services that set one server differently in their `leyyo.dev` stop the command
  (`leyyo.cli.dev.server-differs`): the container is one. `--stop` stops the running containers
  of all the services named; `--dry-run` reports every step and starts nothing.
- **The ports.** Each service keeps its own: `PRJ_PORT`, `PORT` or `SERVER_PORT` of its `.env`,
  else `appPorts` of its `leyyo.dev`, else the default its config section names for one of those
  keys (`port = 3000` of the `PrjConfig` of `leyyo new`), else 8040. Two services on one port stop
  the command before anything starts, naming both (`leyyo.cli.dev.port-shared`); `leyyo dev`
  never moves a service to another port. A `.env.example` is never read as the `.env`: a
  service without a `.env` listens on its default. When that is why two share a port (no `.env`
  beside a `.env.example` that names a port), the `fix` of the error names the example to copy
  and its port, and `examples` of its params the files; nothing is copied for the developer.
- **The addresses.** A service whose remote reads its address from a config section
  (`@Remote({ baseUrl: () => config.get(OrderRemoteConfig).baseUrl })`, what `leyyo generate remote`
  writes) gets the local URL of the service of the run whose controller serves the remote's
  contract, `http://127.0.0.1:<port>`, in the variable of that field (`ORDER_REMOTE_BASE_URL`).
  The sources are read statically (`baseUrlConfig` of a remote in the manifest); the contract is
  matched by its class name. What cannot be read so (a remote with another `baseUrl`, a config
  section of another package, a gRPC or plain `fetch` call) is named in `leyyo.dev` of the
  caller: `{ "calls": { "ORDERS_URL": "orders" } }`, the variable and the service (folder or
  package name), which also picks one when several services serve the contract (without it none
  is given, with a warning). The address goes into the environment of the service's process,
  never into its `.env`: the `.env` holds what the developer set for running the service alone,
  and the address is only right while the other service runs here. A variable the caller's
  `.env` or the shell already sets to another value is left as it is and reported (`kept`).
  - **Always `http://`.** No config section of a leyyo server says that it serves TLS in
    development, so there is nothing to read an `https` address from.
    A service that does serve TLS locally is reached by the address the developer sets in the
    caller's `.env`, which is kept.
  - **Services outside the run.** A remote whose contract no service of the run serves (it
    lives in another repository, or was left out with `leyyo dev orders web`) and a `calls`
    entry that names no service of the run get no address. The start summary names each with
    the variable to set, as a warning when neither the caller's `.env` nor the shell sets it
    (`not in the run; no address given  service=web key=BILLING_URL ... fix=Set BILLING_URL=...
in apps/web/.env`) and as a plain line when one does. `outsideAddresses` of a service in the
    result holds them (`key`, `remote`, `contract`, `calls`, `isSet`). A remote whose `baseUrl`
    is not read from a config section has no variable to name and is not listed.
- **The order.** A service starts after the services it was given the address of are ready: the
  port of each accepts connections (the port `leyyo dev` read for it) and, for a service with
  `@leyyo/app-infra` in its `dependencies`, its startup probe (`/{context path}/infra/startup` or
  `/infra/startup`, on `SERVER_INTERNAL_PORT` when it is set) no longer answers 503, so a server
  that listens before its connections are up is waited for. The context path is
  `PRJ_CONTEXT_PATH` or the package name without the scope; a probe that is found at neither
  place leaves the port to decide. `starts after  service=web after=[orders]` says so in the
  summary. Nothing is declared for it: the order is the calls the addresses already show (the
  remotes and `calls`). An address the developer kept gives no order (the caller does not call
  the service of the run).
  - A service that does not answer within a minute, or that ended before it answered, is a
    warning; those that wait for it start anyway (`notReady` of the result).
  - The port of a service others wait for is asked once before the service starts. One that
    answers already is held by something else (an earlier run of the service, another
    program), so it cannot say when the service is ready: a warning names the service and the
    port (`the port answers before the service was started: something else holds it ...
service=orders port=8041`), the service is started all the same (its own error says whether
    it could listen) and those that wait for it start without a wait (`portHeld` of the
    result). The port of a service nobody waits for is not asked.
  - Services that call each other in a cycle have no order: the cycle is named
    (`the services call each other; they start together  cycle=web -> orders -> web`) and its
    members wait for none of it; the services outside the cycle keep their order.
  - A stop while a service still waits ends the run without starting it.
  - `--no-wait` (`isOrdered: false`) starts all at once, as before 2026-12-23.
- **`OTEL_SERVICE_NAME`.** Each process gets its own: the value its `.env` sets, else its
  package name without the scope (`@acme/orders` -> `orders`, what `systemInfo.serviceName` of
  `@leyyo/core` is, so the leyyo telemetry and an OpenTelemetry SDK that reads the variable name
  the service alike), else its name in the run. A value the shell sets is not passed on: one
  name for every service of the run tells them apart nowhere.
- **The lines.** Every line a service writes carries its name in front, padded to one width
  (`orders | listening on 8041`), stdout to stdout and stderr to stderr; the names are coloured
  only on a terminal without `NO_COLOR`. The services run without a terminal of their own, so
  their own colours are off unless they honour `FORCE_COLOR`.
- **Ends and stops.** A service that ends is reported with its exit code and the others keep
  running (each `dev` script watches and restarts its own server, as alone); the command ends
  when all ended and fails when one ended on its own with another code than 0.
  - **`--restart`** (`isRestart`). By default nothing is started again: a `dev` script that
    ended could not run at all, and a loop of restarts would bury its error under new lines.
    With `--restart` a service whose `dev` script ended with another code than 0 is started
    again after 1 s, then 2 s, 4 s, ... up to 30 s; one that stayed up for a minute starts from
    1 s again. A script that ended with 0, or that could not be started at all (no `npm`), is
    not started again. The exit that counts is the last one (`restarts` of it says how often);
    a stop ends a wait, and the service then counts as failed.
  - **It does not compete with the watch.** The `dev` script of `leyyo new`
    (`leyyo extract --watch --run`, as `tsx watch`) stays alive when its server crashes and starts
    the server again on the next change of a file; the runner never sees that crash and never
    restarts on a file change. `--restart` only acts when the watch process itself ended.
  - No key restarts one service by name: the runner does not read the keyboard (the services
    run without stdin). Saving a file of the service does it through its watch. Ctrl-C, `SIGTERM`
    and a closed terminal send `SIGTERM` to every service (each runs in a process group of its own,
    stopped as a group), wait 8 s for them to drain and kill what is left; a second signal kills at
    once. A requested stop is not a failure. The containers keep running.

### The catalog and its overrides

The CLI carries its own catalog, `src/assets/dev/catalog.json`: per server its image (pinned as
in leyyo's test containers, `test-containers/README.md` of leyyo/docker-compose), container name
(`ly-{name}`), ports (container -> host, the host ports of the `ly-*` containers: `ly-postgres`
35432, `ly-redis` 36379, ...), user and password (`leyyo` / `Foobar123!!` where they can be set),
data (the named volumes `ly-{name}-data`, `ly-{name}-{part}` for several paths; folders under
`dataRoot` when the overrides set one), network (`ly`), the further keys of its compose service
(`compose`: `hostname`, `entrypoint`, `healthcheck`, `mem_limit`, `ulimits`) and readiness
check; per driver package its server and the variables it reads. The services set themselves up
as leyyo's compose file has them (the replica set of `ly-mongo` and the database of `ly-mssql` in
their healthchecks, the cluster and buckets of `ly-couchbase` in its entrypoint); an override may
still give `setup`, commands run once in a container just created (`docker exec`; a failed step
only warns; cli-t685, cli-t132). The compose file
made from it equals the services of leyyo's compose file (a test compares the two with
`docker compose config` where that file is checked out), so compose takes a container either of
them made as its own.

Two files override it, each the same shape, the second over the first:

- `~/.leyyo/dev.json`, the developer's own: a data folder instead of the volumes, a password, a
  port;
- `leyyo.dev` in the application's package.json, the project's: the servers it needs besides or
  instead of those of its drivers, its own ports, and `calls`, the services it calls when several
  run together (the variable of an address -> the service; "Several services" above).

```json
{
  "dataRoot": "~/docker-data",
  "network": "ly",
  "servers": {
    "postgres": { "ports": { "5432": 5433 }, "password": "secret" },
    "typesense": { "image": "typesense/typesense:29.0", "ports": { "8108": 8108 } }
  },
  "drivers": {
    "@velo/sql-extra": {
      "server": "postgres",
      "env": {
        "EXTRA_URL": "postgres://{{user}}:{{passwordUrl}}@{{host}}:{{port:5432}}/{{database}}"
      }
    }
  },
  "add": ["redis"],
  "remove": ["kafka"],
  "appPorts": [8041],
  "calls": { "ORDERS_URL": "orders" }
}
```

A server override changes only the fields it gives (`ports`, `containerEnv`, `serviceEnv` and
`compose` merge); a server that is not in the catalog needs at least an image and its ports. Texts may
hold `{{name}}`, `{{host}}` (`127.0.0.1`), `{{user}}`, `{{password}}`, `{{passwordUrl}}`,
`{{database}}` and `{{port:<container port>}}`, so a moved port or a changed password reaches the
compose file and the `.env` alike. An override that changes a container which exists already
(a port, a password) reaches it only after the container is removed: `--no-recreate` never
makes it again (cli-t131).

### Drivers and their servers

| Driver package                                                                            | Server (container)                         | Variables                                                                                                            |
| ----------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `@leyyo/sql-postgres`                                                                     | `ly-postgres` (`postgres:16-alpine`)       | `SQL_POSTGRES_HOST`, `_PORT`, `_DATABASE`, `_USER`, `_PASSWORD`                                                      |
| `@leyyo/queue-pgboss`, `@leyyo/pubsub-postgres`                                           | `ly-postgres`                              | `SQL_POSTGRES_*` without the password, `QUEUE_PGBOSS_PASSWORD` / `PUBSUB_POSTGRES_PASSWORD`                          |
| `@leyyo/sql-mysql`                                                                        | `ly-mysql` (`mysql:8.4`)                   | `SQL_MYSQL_*` (user `root`)                                                                                          |
| `@leyyo/sql-mssql`                                                                        | `ly-mssql` (SQL Server 2025, amd64)        | `SQL_MSSQL_*` (user `sa`, database `master`)                                                                         |
| `@leyyo/sql-oracle`                                                                       | `ly-oracle` (`gvenzl/oracle-free:23-slim`) | `SQL_ORACLE_*` (service `FREEPDB1`)                                                                                  |
| `@leyyo/cache-redis`, `cache-ioredis`, `queue-bullmq`, `pubsub-redis`, `timeseries-redis` | `ly-redis` (`redis:8`)                     | `CACHE_REDIS_URL`, `CACHE_IOREDIS_URL`, `QUEUE_BULLMQ_URL` (`/1`), `PUBSUB_REDIS_URL`, `TIMESERIES_REDIS_URL` (`/2`) |
| `@leyyo/cache-memcached`                                                                  | `ly-memcached` (`memcached:1.6`)           | `CACHE_MEMCACHED_SERVER`                                                                                             |
| `@leyyo/broker-kafka`                                                                     | `ly-kafka` (`apache/kafka:4.1.0`)          | `BROKER_KAFKA_BROKERS`                                                                                               |
| `@leyyo/broker-rabbitmq`                                                                  | `ly-rabbitmq` (`rabbitmq:4-management`)    | `BROKER_RABBITMQ_URL`                                                                                                |
| `@leyyo/broker-nats`, `@leyyo/pubsub-nats`                                                | `ly-nats` (`nats:2`, host port 44222)      | `BROKER_NATS_SERVERS`, `PUBSUB_NATS_SERVERS`                                                                         |
| `@leyyo/document-mongodb`                                                                 | `ly-mongo` (`mongo:8`, replica set `rs0`)  | `DOCUMENT_MONGODB_URL`, `DOCUMENT_MONGODB_DATABASE`                                                                  |
| `@leyyo/document-couchbase`                                                               | `ly-couchbase` (`couchbase/server:8.0.3`)  | `DOCUMENT_COUCHBASE_URL`, `_USERNAME`, `_PASSWORD`, `_BUCKET`                                                        |
| `@leyyo/bucket-minio`                                                                     | `ly-minio`                                 | `BUCKET_MINIO_ENDPOINT`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY`, `_NAME`                                             |
| `@leyyo/search-elastic`                                                                   | `ly-elasticsearch` (`elasticsearch:9.1.5`) | `SEARCH_ELASTIC_NODES`                                                                                               |
| `@leyyo/columnar-clickhouse`                                                              | `ly-clickhouse` (`clickhouse-server:25.8`) | `COLUMNAR_CLICKHOUSE_URL`, `_USER`, `_PASSWORD`, `_DATABASE`                                                         |
| (the dashboard)                                                                           | `ly-aspire-dashboard`                      | `OTEL_EXPORTER_OTLP_ENDPOINT`, in the service's environment, not in `.env`                                           |

Not in the copy (yet): servers with a hand-written config folder or an image built locally
(`ly-mosquitto`, `ly-opensearch`), cloud emulators and services that need an account; a project
adds them with `servers` and `drivers` of its overrides.

## Manifest

The static manifest of a Leyyo package (its classes, definitions, errors, literals, config and
routes) is read by [`@leyyo/cli-manifest`](../manifest/README.md), a peer dependency of this
package: `leyyo list`, `leyyo doctor` and `leyyo fill` build on it.
