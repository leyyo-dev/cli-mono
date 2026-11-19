# Design

Decisions behind the commands of the CLI that are not obvious from their code. What a command
does is in the READMEs of `workspaces/base` and `workspaces/runner`; the reasons are in
`docs/use-cases.md`; open work is in `docs/todo.md`.

## `leyyo dev`: the local environment of one service (2026-11-18)

Decided by the user on 2026-11-18 (leyyo/common-mono todo [50]).

- **Its own catalog, not the README.** The CLI ships `workspaces/base/src/assets/dev/catalog.json`
  instead of parsing the docker catalog (`~/projects/manage/docker/README.md`): a published CLI
  cannot depend on a file of one developer's machine, and a JSON file is checked by the tests.
  Its defaults equal the entries of the docker catalog (image tags, `my-{name}`, `yelmer` /
  `Fener77!!`, host ports, `~/xDocker/my-{name}` folders, the network `my`), so a container made
  by `leyyo dev` is the one the catalog describes and the two never fight over a name or a port.
  The catalog's intro says so, and a change of an entry there changes the copy too.
- **Overrides in two layers.** `~/.leyyo/dev.json` (the developer's: data root, passwords, ports)
  and `leyyo.dev` of the application's package.json (the project's: servers to add or remove,
  its own ports, drivers of its own). package.json rather than a `.leyyo/dev.json` of the
  project: it is already where leyyo reads a project's settings (`leyyo.cli`), and the project
  part is small. Placeholders (`{{port:5432}}`, `{{password}}`) let one override reach both the
  `docker run` and the `.env`.
- **Servers from the drivers.** The dependencies of the application name its servers through the
  `drivers` table; no scan of the code. A driver whose config falls back to another's keys
  (`@leyyo/queue-pgboss` on `SQL_POSTGRES_*`) gets those keys too, so it works without the other
  driver installed.
- **The docker rules of the catalog, never more.** Pull a missing image, run a missing container,
  start a stopped one, unpause a paused one, use a running one; never stop, remove or create
  again a container (other projects share it). A container that exists with another image or
  ports is used as it is. Ctrl-C stops only the service: the containers run detached (`-d`), out
  of the process group of the terminal.
- **The `.env`: only missing keys.** A key that is missing is appended, an empty one filled; a
  key with another value is kept and reported, never overwritten, since the developer may point
  it at another server on purpose. No marker to tell "a value `leyyo dev` wrote" from "a value the
  developer wrote": the file stays plain and a second run changes nothing.
- **Ports before anything starts.** An application port (`PORT`, `SERVER_PORT`, `appPorts`,
  else 8040) equal to any host port of the catalog, needed or not, is an error (docker catalog
  `dck.3.6`), as are two servers of the service on one host port.
- **Readiness.** The first host port, then a command in the container where the server has one
  (`pg_isready`, `redis-cli ping`, ...): Docker Desktop accepts connections on a published port
  before the server inside listens, so a port alone is not enough. A timeout is a runtime failure
  (`DevNotReadyError`), not a developer error. A one-time setup step that fails only warns: a data
  folder that outlived an earlier container is set up already.
- **The dashboard: Aspire Dashboard.** One container, OTLP over gRPC and HTTP in, a UI for
  traces, structured logs and metrics, data in memory only; no login and no OTLP key, for local
  use only. The service gets `OTEL_EXPORTER_OTLP_ENDPOINT` in its process environment, not in
  `.env`, so `--no-dashboard` leaves no trace in the file and a run without `leyyo dev` sends
  nowhere unexpected.
- **One service in v1.** Several services together are todo [22].

## Editor support: `@leyyo/cli-eslint`, `@leyyo/cli-schemas`, `leyyo editor` (2026-11-18)

Decided by the user on 2026-11-18 (todo [8]).

- **Single files in ESLint, the rest in doctor.** The checks that read one file moved from the
  manifest reader to rules of `@leyyo/cli-eslint`: `leyyo/file-name` (`g:fil.1.1`),
  `leyyo/config-folder` (`env.3.1`), `leyyo/hook-import` (`lifecycle.defer`), `leyyo/topic-name`
  (`g:nam.9.1`, `nam.2.1`), with three new ones: `leyyo/developer-error-key`,
  `leyyo/developer-warning-key` and `leyyo/prefer-fqn-of`. What needs several files or the
  package stays in doctor: the texts of `src/assets/i18n` (`txt.1.5`), registered literals and
  enums, FQNs defined twice, decorator targets, package.json, `.gitignore`, banners. The manifest
  no longer carries `hookImports`.
- **No logic in the plugin.** The checks are `sourceNames` of `@leyyo/cli-manifest/names` and
  the roles of `@leyyo/cli-manifest/roles`, both without ts-morph; a rule only walks the AST and
  hands them names. The file-name rule reads a file's classes and definers as `readManifest` does
  (`DEFINER_KINDS`), so the stereotype of a file is the same in both.
- **One run, by the project's ESLint.** `leyyo doctor` runs the `leyyo/*` rules through the
  project's own ESLint (`doctorLint`, which replaced `doctorSizes`), so its levels, its limits and
  its disable comments count, and each finding is reported once, by its rule id. `error` fails
  doctor, `warn` is a recommendation; `--fix` writes the rules' fixes. When the config lacks the
  plugin but it is installed, doctor runs it at the recommended levels and warns to add it (the
  checks do not vanish for a project not yet set up); when it is not installed, one warning says
  so. Not installed was chosen over a failure: the 40-odd leyyo repositories do not have the plugin
  yet, and `leyyo-all doctor` would fail on all of them for a setup step.
- **Fixes against suggestions.** A fix only where the meaning cannot change: the case of a
  developer error key (no word split), `-` to `.` in a warning key (as the user decided), a
  template literal without expressions to quotes. A name others compare (a topic, a key whose words
  split) or an awaited import changes behaviour, so it is a suggestion. File names and folders are
  moves, so they get neither.
- **Conservative FQN rule.** `prefer-fqn-of` checks only the package's own prefix of `src/namespace.ts`,
  only where an FQN is given (`@Fqn`, `@Config`, `@Settings`, `@Entity`, the definers, `builtin`,
  `token`, an `fqn:` property) and only `<prefix>.<Name>` with a PascalCase last segment, so text
  roots (`x.error`), developer error keys and other packages' FQNs are never flagged; it is `warn`.
  Run over every leyyo repository on 2026-11-18 it found 49 places, all in FQN positions.
- **Names given by variables are left alone.** `@OnJob(queue)` cannot be checked statically; the
  manifest check reported it as an empty name, the rule does not. A conditional of two literals
  (`isX ? 'a.b' : 'a.c'`) is a literal key for `err.2.4`.
- **`env.3.1` for every config class.** The manifest check skipped a file with two config sections;
  the rule follows the rule text (every section in `src/config/`), which flags two such files in
  sql-mono and one in doc-mono.
- **Schemas as data.** `@leyyo/cli-schemas` ships JSON files and a `catalog.json`; `leyyo editor`
  reads them from the project's `node_modules`, never the package's code, so the engine does not
  depend on it. The settings schema of a project (its `@Settings` FQNs and fields, typed by their
  defaults) is generated into `node_modules/.cache/leyyo/`, never committed. The texts schema was
  checked against the 78 text files of the leyyo repositories.
- **IntelliJ run configurations, not External Tools.** External Tools live in the IDE's own
  settings, not in a project, so a project cannot bring them; `.idea/runConfigurations/*.xml` are
  shell run configurations IntelliJ reads from the project. The commit message is asked in the
  terminal (`read`), in VS Code by a `promptString` input. Only the entries `leyyo editor` owns are
  replaced (by label, input id, schema name, `leyyo_*.xml`); a `.vscode` file with comments is left
  alone with a note rather than rewritten without them. The XML forms follow what IntelliJ writes;
  they were checked by tests, not yet in a running IntelliJ.

## Editor support: `@leyyo/cli-ts` and `"leyyo": { "editor" }` (2026-11-18)

The first step of the TypeScript plugin (todo [7], decided by the user on 2026-11-18).

- **One contract for the plugin and the areas.** The FQN features are an `EditorEntry` like the
  ones the areas bring: completions, diagnostics and quick fixes as plain objects (offsets,
  messages, text edits), mapped to the language service's types by the plugin. An entry gets the
  `typescript` of the running tsserver (`context.ts`), never one it imports, since `SyntaxKind`
  numbers change between versions. Every diagnostic has the code 97000 and the source `leyyo`, the
  rule id (`leyyo.fqn.name`, `<area>.<check>`) in the message; one code is enough because a fix is
  asked by span and the entry finds its finding there again, and VS Code asks fixes only for the
  codes of `getSupportedCodeFixes`, which the plugin extends with that one.
- **`"leyyo": { "editor": { "entry" } }`.** Next to `"leyyo": { "cli" }` (`prd.4.2`): the plugin
  reads the package.json of the dependencies of the tsconfig's package and of its monorepo root
  without running them, and loads only the declared modules, with `require` (the language service
  is synchronous), from the project's `node_modules`. The module exports `editor` or a default; a
  module that fails, or an entry that throws, is logged in the tsserver log and left out.
- **How tsserver loads a plugin.** It resolves the name with the Node 10 resolution (`main`, not
  `exports`), `require`s it and calls the result only when it is a function (no `default` is read;
  TypeScript 6.0, `Project.enableProxy`). So `@leyyo/cli-ts` has `"main": "./dist/index.js"` and
  its index exports `init` as `'module.exports'`, which `require()` of an ES module returns. Checked
  by a test that starts tsserver on a project with the plugin in its tsconfig (`--conditions` so
  the workspaces load from their sources, a package in `node_modules` re-exporting `src/index.ts`).
- **Pure functions over the language service's AST, the names shared.** The places where an FQN is
  given (`FQN_CALLEES`) moved from `leyyo/prefer-fqn-of` into `@leyyo/cli-manifest/names`, with
  `sourceNames.fqnRenamed`; the prefix is `sourceNames.fqnPrefixOf`, which the manifest reader and
  `Workspace.fqnPrefix` of the engine now use too (three copies of the regular expression became
  one). The todo asked to export `fqnPrefix` from `@leyyo/cli`; the light `names` module was taken
  instead, because the plugin reads the prefix on every keystroke and `@leyyo/cli` (with
  `@leyyo/http`, `@leyyo/i18n`, terser) is loaded only for the quick fix. The prefix comes from the
  program's `src/namespace.ts` (what the editor holds, saved or not), else from the disk. The manifest
  reader is not run in the editor: it builds a ts-morph project of its own, too slow per keystroke.
- **What is checked.** The class name only where a class decorator gives the FQN: other
  definitions name their FQN in several ways (`ReportUnit` of `reportUnit`, `OrderStatus` of
  `OrderStatusItems`), so they get completions, never a warning. Twice: one definition per definer
  call or `fqn:` option of a call; a use (`ctx.fail(FQN.of('X'))`, `[{ fqn }]` handed to a function,
  `token`) and a `builtin` wrapper do not count, tests and declaration files neither. Run over the
  284 packages of the leyyo repositories on 2026-11-18 it found five, all in
  playbook-mono's `orders.api.ts` (`@Fqn('leyyo.playbook.orders.Order')` on `OrderDto`).
- **"Add FQN" as edits.** The fix runs `generate(dir, 'fqn', prefix, { isDryRun: true })` and
  hands the editor a new `src/namespace.ts`; it never writes from tsserver, so the developer sees it and
  undoes it like any edit. The prefix is `defaultFqnPrefix` of `@leyyo/cli`, the one `leyyo new`
  gives (`@velo/orders` → `velo.orders`). `@leyyo/cli` is an optional peer: without it the warning
  stays and names the command. A types-only package (`"leyyo": { "fqn" }`) is not warned.
- **`leyyo editor`.** With `@leyyo/cli-ts` installed it adds the plugin to `compilerOptions.plugins`
  of `tsconfig.base.json` (inherited by the workspaces) or `tsconfig.json`, inserted into the text
  because the tsconfigs have comments; a file with `plugins` of its own gets a note. VS Code gets
  `typescript.tsdk` (it loads tsconfig plugins only with the project's TypeScript), never over the
  developer's own; `typescript.tsserver.nodePath` is a machine path, so it is only documented.
