<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
          ░██░██
          ░██
 ░███████ ░██░██
░██    ░██░██░██
░██       ░██░██
░██    ░██░██░██
 ░███████ ░██░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cli
🟩 monorepo
🟩 publish

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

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
  (`project.stage(message)`, kept in `.git/leyyo-staged`, never committed); every project that
  uses a changed one is affected.
- `cluster.publish({ registry, only })` publishes the changed and affected projects in
  order: the ranges of the packages just published are raised (`^<version>`, links `*` stay),
  then `npm install`, `npm run version:bump`, `npm run check`, a commit with the staged message
  (or `use <projects>`), `git push` and `npm run publish:<registry>`. A changed project without
  a staged message stops it (`leyyo.cli.publish.not-staged`): every changed project gives its own
  message, nothing bypasses it; a project that fails skips the projects using it.
- `cli.one(args, pwd)` and `cli.all(args, pwd)` are the commands of `@leyyo/cli-runner`. A
  `leyyo-all` command that fails in any project (and a publish with a failed or skipped project)
  throws `CliCommandError` naming them, so `leyyo-all` exits with 1.
- `nodeShell` ends a captured command after 2 minutes (`CAPTURE_TIMEOUT_MS`) and a shown one
  after 30 minutes (`RUN_TIMEOUT_MS`); `leyyo new` asks the registry for 10 seconds at most.
- `generate(pwd, kind, name, { flags, isDryRun, shell })` writes a new file of a kind (28 of them,
  `generateKinds()`) with its export, its
  text and its test, and answers the files and notes; `generateKinds()` lists the kinds. The
  files of a run are drafted first, so a run that would overwrite a file writes nothing. The
  kinds are described in the README of `@leyyo/cli-runner`.
- `newProject(parent, name, options)` creates the monorepo `<name>-mono` from the templates in
  `src/assets/templates/mono` (`*.tpl`, `dot-x` for `.x`, placeholders `__SCOPE__`, `__NAME__`,
  `__GITHUB__`, `__DESCRIPTION__`, `__AUTHOR__`, `__FQN__`, `__CORE__`); `leyyo new` and
  `@leyyo/create` run it. The templates follow leyyo/http-mono's root; change them when the root
  files of the leyyo monorepos change.
- `dependencyInfo(shell, root, { scope, registry })` lists the dependencies of a scope (`@leyyo`
  by default): where they are named and with which ranges, their copies in every `node_modules`
  (links counted once) and the registry's version; `updateDependencies(shell, root, options)`
  raises the old ranges to `^<version>` and runs `npm install`. They are `leyyo info` and
  `leyyo update`.
- `doctor(root, { isFix })` checks a project against the mechanical rules and answers the
  problems with their rule ids (`cli.3.2`, `g:npm.5.5`, `txt.1.7`...); with `isFix` it fixes what
  it can. The scripts it expects are the ones of the `leyyo new` templates.
- `fillPackages(dirs, pwd, { isWrite, isUpdate }, shell)` runs `fillTypes` (see "Manifest" below) on
  every package and formats the written files with Prettier. It is `leyyo fill`; `doctor` reports
  the same findings under `leyyo.cli.fill`.
- `start(shell, root, { workspace, isProd })` runs the application's `dev` script (or `build`
  and `start`); `addPackage(shell, pwd, spec, options)` adds a package with its `@leyyo` peers.
  They are `leyyo start` and `leyyo add`.
- `runTask(shell, root, task, args, { workspace, isBuild })` runs a task of the application
  (`tasks` of `@leyyo/core`, e.g. `entity.schema`): its `start` script with `LEYYO_TASK` and
  `LEYYO_TASK_ARGS`, so the application opens its connections, runs the task and exits; without a
  task it lists them. It is `leyyo run [<task> [args]] [--build] [-w <workspace>]`; the words and
  flags after the task are the task's (`leyyo run entity.schema --dry-run`).

## Manifest

The static manifest of a Leyyo package (ts-morph, `src/manifest/`): its classes, definitions,
errors, literals, config and routes, for listings and build-time checks. `@leyyo/build` writes it
with this reader; the reader lives here, so the engine depends on no other workspace.

`readManifest(dir)` reads the sources of a package (`src`, with ts-morph, without running them)
and answers what it defines:

- classes with a role: errors (their parent, message and params), DTOs, config sections (their
  keys `<PREFIX>_<FIELD>`, types, defaults and secrets), settings, contracts (their routes),
  controllers, remotes, services (their hooks), hosts, overriders, providers (their area);
- entities of leyyo/entity-mono (`@Entity`), with their model: isolation, pair keys and their
  fields (`@InPair`, the `name` field, `null` for a computed key), portion (`inPortion` relations
  and enums), relations and enum fields, search paths by level (`@Search('high' | 'middle')`),
  `@Filterable` and `@Sortable` fields, and the standard routes when the package defines them
  (`@HttpApi(path) class X extends EntityApi(Entity)`, served by `EntityController(X, Entity)`);
- definitions: literals and enums (their values, followed into other files), types, validators,
  pipes, decorators (targets, repeat), middleware (enricher, check, interceptor; contexts), class
  rules, units, context fields, views, groups and provider areas;
- the FQN of each, from a string, `FQN.of('X')` or `@Fqn(FQN)` and the prefix of `src/fqn.ts`.

`listOf(word, manifests)` and `renderListing(listing, 'table' | 'json' | 'md')` make the listings
of `leyyo list <word>` (`errors`, `literals`, `enums`, `entities`, `models` (entities, literals
and enums), `config`, `routes`, `services`, ... `all`);
`manifestProblems(dir, manifest)` finds missing English texts (`txt.1.5`), files not named after
the stereotype of their class (`g:fil.1.1`) and config sections outside `src/config` (`env.3.1`);
`leyyo doctor` reports them.

`leyyo-build manifest [dir]` (the bin of `@leyyo/build`) writes `dist/leyyo.manifest.json` at the
end of every package's `build` (`cli.3.5`), so the manifest ships with the package.
It also carries the project group of the package (`project`, from `readProject` of
`@leyyo/core`: `"leyyo": { "project": "gateway" }` of its package.json, else `{name}` of the
`{name}-mono` it is built in), which a running service reads as `systemInfo.project`, since its
image has no monorepo.
`dependencyManifests(dir)` reads the manifests of the dependencies (a package of the same monorepo
from its sources), and `crossProblems(manifest, deps)` finds an FQN defined twice, here or by a
dependency; `leyyo doctor` reports them, `leyyo list --deps` lists the dependencies too.

`decoratorProblems(manifest, deps)` checks every decorator used on a class or a member against
its definition in the manifest of the package it is imported from: its targets
(`leyyo.core.decorator.invalid-target`), `repeat` (`repeated`), `requiresClass` (`requires-class`,
also through the classes a class extends; skipped when one of them is unknown) and conflicts
(`conflict`). `manifestProblems` also finds an `import()` in a lifecycle hook that is neither
awaited, returned nor in `lifecycle.defer(...)` (`lifecycle.defer`). Definitions are read also
inside `builtin(...)` and `registry.$leyyo.defineSystem(...)`; decorators made by a helper at run
time (`methodDef('GET', 'Get')`) are not seen and not checked.

`fillTypes(dir, deps, { isWrite, isUpdate })` writes the TypeScript type of a field into its
empty `@Field()` (`@Field() totals!: Record<string, OrderObject>` becomes
`@Field('Record<string, company.OrderObject>')`), as a type expression of `@leyyo/core`: names
defined here or in a dependency are written with their FQN, `?` adds `| undefined`, `Date` is
`date`, type parameters of the class stay and its `@Dto()` gets `params`; a field without a type
is read from its initializer. A type already written is kept when it narrows the TypeScript type
(`text`, `integer`, `List<T>`, a short name, fewer union members); otherwise it is a mismatch,
replaced only with `isUpdate`. A type with no expression (a function, an interface without an
FQN) is left empty and reported. `unfilledFields(dir)` lists the empty `@Field()`s;
`leyyo-build manifest` fails on them before writing the manifest, as the classes would fail when
loaded (`leyyo.core.dto.no-type`).
