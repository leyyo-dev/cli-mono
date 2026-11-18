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
- `fillPackages(dirs, pwd, { isWrite, isUpdate }, shell)` runs `fillTypes` of `@leyyo/cli-manifest` on
  every package and formats the written files with Prettier. It is `leyyo fill`; `doctor` reports
  the same findings under `leyyo.cli.fill`.
- `start(shell, root, { workspace, isProd, isMigrate, isSeed })` runs the application's `dev`
  script (or `build` and `start`); `isMigrate` / `isSeed` (`leyyo start --migrate` / `--seed`)
  set `SQL_MIGRATE_ON_START=true` / `SQL_SEED_ON_START=true` in its environment
  (`@leyyo/sql-migrate`), the same as setting them by hand; `addPackage(shell, pwd, spec, options)` adds a package with its `@leyyo` peers.
  They are `leyyo start` and `leyyo add`.
- `runTask(shell, root, task, args, { workspace, isBuild })` runs a task of the application
  (`tasks` of `@leyyo/core`, e.g. `entity.schema`): its `start` script with `LEYYO_TASK` and
  `LEYYO_TASK_ARGS`, so the application opens its connections, runs the task and exits; without a
  task it lists them. It is `leyyo run [<task> [args]] [--build] [-w <workspace>]`; the words and
  flags after the task go to it as given (`leyyo run orders.import --count 5 -m note`), only
  `--build` and `-w` are the CLI's, and after `--` everything is the task's. The task, like the
  application of `leyyo start`, runs without a time limit; builds keep theirs.
  `leyyo migrate` and `leyyo seed` are its shortcuts for `leyyo run sql.migrate` and
  `leyyo run sql.seed` (`@leyyo/sql-migrate`), with the same `--build` and `-w`; what follows them
  goes to the task unchanged: `leyyo migrate --mysql` runs the mysql connection `main`,
  `leyyo migrate --mysql reports` the one named `reports`, `leyyo migrate` every connection.

## Manifest

The static manifest of a Leyyo package (its classes, definitions, errors, literals, config and
routes) is read by [`@leyyo/cli-manifest`](../manifest/README.md), a peer dependency of this
package: `leyyo list`, `leyyo doctor` and `leyyo fill` build on it.
