# Design

Decisions behind the commands of the CLI that are not obvious from their code. What a command
does is in the READMEs of `workspaces/base` and `workspaces/runner`; the reasons are in
`docs/use-cases.md`; open work is in `docs/todo.md` of leyyo/common-mono.

## `leyyo dev`: the local environment of one service (2026-11-18)

Decided by the user on 2026-11-18 (leyyo/common-mono todo [50]).

- **Its own catalog, not the README.** The CLI ships `workspaces/base/src/assets/dev/catalog.json`
  instead of parsing leyyo's catalog of test containers (`test-containers/README.md` of
  leyyo/docker-compose): a published CLI cannot depend on a file of one developer's machine, and
  a JSON file is checked by the tests. Its defaults equal the services of
  `test-containers/compose.yaml` (image tags, `ly-{name}`, `leyyo` / `Foobar123!!`, the `ly-*`
  host ports, the named volumes `ly-{name}-data`, the network `ly`; switched from the `my-*`
  containers of the global catalog on 2026-11-28), so a container the compose file started is
  used by `leyyo dev` as it is. A change of a service there changes the copy too.
  - **Through compose (2026-11-28, cli-546).** `leyyo dev` renders a compose file from the
    catalog and its overrides (`~/.leyyo/dev/compose.yaml`; rendered, not shipped, so the
    overrides reach it) and runs `docker compose -p leyyo-resources ... up -d --no-recreate`: its
    containers carry the labels of leyyo's project, so either compose file takes the other's
    containers as its own. The services equal those of leyyo's file after `docker compose
config` (a test compares them when that file is checked out), so their config hashes match
    too; `--no-recreate` keeps a container that differs anyway (another version, an override).
    The one-time setups moved into the services as leyyo's file has them (the healthchecks of
    mongo and mssql, the entrypoint of couchbase). No `docker run` fallback: the compose plugin
    ships with Docker Desktop and the docker packages; a container made by `docker run` is
    started as it is. A developer cannot point `leyyo dev` at another compose file: the
    rendered file is the one place the catalog and the overrides meet.
- **Overrides in two layers.** `~/.leyyo/dev.json` (the developer's: a data folder, passwords, ports)
  and `leyyo.dev` of the application's package.json (the project's: servers to add or remove,
  its own ports, drivers of its own). package.json rather than a `.leyyo/dev.json` of the
  project: it is already where leyyo reads a project's settings (`leyyo.cli`), and the project
  part is small. Placeholders (`{{port:5432}}`, `{{password}}`) let one override reach both the
  compose file and the `.env`.
- **Servers from the drivers.** The dependencies of the application name its servers through the
  `drivers` table; no scan of the code. A driver whose config falls back to another's keys
  (`@leyyo/queue-pgboss` on `SQL_POSTGRES_*`) gets those keys too, so it works without the other
  driver installed.
- **The docker rules of the catalog, never more.** Compose pulls a missing image, creates a
  missing container and starts a stopped one; a paused one is unpaused, a running one used;
  nothing is created again (`--no-recreate`) or removed (other projects share the containers). A
  container that exists with another image or ports is used as it is. Ctrl-C stops only the
  service: the containers run detached (`-d`), out of the process group of the terminal. The
  only stop is the developer's own `--stop`, and only of the running containers of the service
  that the compose project owns (`docker compose stop`, never `down`): they keep their data, and
  a container made outside the project is never touched.
- **The `.env`: only missing keys.** A key that is missing is appended, an empty one filled; a
  key with another value is kept and reported, never overwritten, since the developer may point
  it at another server on purpose. No marker to tell "a value `leyyo dev` wrote" from "a value the
  developer wrote": the file stays plain and a second run changes nothing.
- **Ports before anything starts.** An application port (`PRJ_PORT`, `PORT`, `SERVER_PORT`,
  `appPorts`, else 8040) equal to any host port of the catalog, needed or not, is an error (docker
  catalog `dck.3.6`), as are two servers of the service on one host port.
- **Readiness.** The first host port, then a command in the container where the server has one
  (`pg_isready`, `redis-cli ping`, ...): Docker Desktop accepts connections on a published port
  before the server inside listens, so a port alone is not enough. A timeout is a runtime failure
  (`DevNotReadyError`), not a developer error. A server whose compose service has a `healthcheck`
  is waited for until healthy too: the services of mongo and mssql set themselves up there, as
  leyyo's compose file has them. A one-time `setup` step of an override that fails only warns: a
  data folder that outlived an earlier container is set up already.
- **The dashboard: Aspire Dashboard.** One container, OTLP over gRPC and HTTP in, a UI for
  traces, structured logs and metrics, data in memory only; no login and no OTLP key, for local
  use only. The service gets `OTEL_EXPORTER_OTLP_ENDPOINT` in its process environment, not in
  `.env`, so `--no-dashboard` leaves no trace in the file and a run without `leyyo dev` sends
  nowhere unexpected.
- **One service in v1.** Several services together: the next section.

## `leyyo dev`: several services of a monorepo (2026-12-23)

leyyo/common-mono todo cli-22, the monorepo case. Decided by the agent of cli-22 unless a line
says otherwise; the task set the frame (all applications or those named, one container per
server, each service on its own port, addresses to the callers, merged lines, a graceful stop).

- **When it is several.** No name at the root of a project with two or more applications, or
  several names. One name, `-w` and a run inside the folder of one application are one service,
  through the code of v1 unchanged (its terminal, its colours, no name in front). Before, the
  root of such a monorepo was the error `leyyo.cli.start.which-app`; `leyyo start` still is.
- **The single-service code, once per service.** `dev` was split into `devPlanOf` (reads one
  service: catalog, servers, ports; no side effect), `devPrepare` (docker and `.env`) and the
  start. Several services are planned first, all of them, then prepared one after the other;
  `devPrepare` takes the set of containers the run already made ready and skips those. So each
  service keeps its own `leyyo.dev` and `.env`, and no second way to compute a compose command
  exists. The compose file is written once per service, each time from that service's catalog;
  two services that change one server differently are refused before anything starts
  (`leyyo.cli.dev.server-differs`), since `--no-recreate` would silently keep the first.
- **Ports are read, never given.** A service listens where its own config says; `leyyo dev` only
  has to know the port, to refuse a collision and to build the address. It reads `PRJ_PORT`,
  `PORT`, `SERVER_PORT` of the `.env`, `appPorts`, then the initial value of the config field
  that owns one of these keys (read from the sources: the 3000 of `leyyo new`), then 8040.
  `PRJ_PORT` was named in the v1 decision above but not read by its code; it is read now, for one
  service too. Setting `PORT` per child was rejected: a service would run on another port
  together than alone, and its README, bookmarks and callers outside the run would be wrong.
- **Addresses from the remotes.** The CLI wrote nothing for remotes before; what exists is the
  shape `leyyo generate remote` writes: `@Remote({ baseUrl: () => config.get(XRemoteConfig).baseUrl })`
  over a config section with a prefix. The manifest reader now records that read on the remote
  (`baseUrlConfig`: section and field, from the text of the option; any other form records
  nothing), the section's entry already has the key of the field, and a controller's entry the
  contract it serves. Caller and callee are matched by the class name of the contract: the two
  sides import it from one shared package or keep a copy each, and an FQN would differ between
  copies. Exactly one other service must serve it; a service that serves the contract itself (a
  generated resource has both) calls the other one, or itself when it is the only one.
  `calls` of `leyyo.dev` (variable -> service) is the explicit form for everything else and wins.
- **Through the environment, not the `.env`.** The existing design writes only server keys into
  `.env` and gives what belongs to the run (`OTEL_EXPORTER_OTLP_ENDPOINT`) through the process
  environment "so a run without `leyyo dev` sends nowhere unexpected". The address of a sibling
  service belongs to the run in the same way: it is wrong as soon as the service runs alone. The
  dev script of `leyyo new` loads `.env` with `--env-file-if-exists`, which never overrides the
  environment, so a value in the environment would win over the developer's `.env`; therefore a
  variable the `.env` (or the shell) sets to another value is not given at all, and is reported,
  as `.env` keys are kept in v1.
- **A failed service does not stop the others.** A `dev` script is a watch
  (`leyyo extract --watch --run`): a server that crashes is restarted by it on the next change, and
  the script itself ends only when it cannot run at all. Stopping five services because one has a
  syntax error would cost more than it saves; the developer sees the line with the code and
  Ctrl-C is one key. The command ends when all ended, and then fails (`CliCommandError`) if one
  failed, so a script or CI that runs it sees it.
- **Stop.** v1 blocks in `execFileSync` with the terminal inherited, so Ctrl-C reaches the
  service through the terminal's process group. Lines can only be prefixed through pipes and an
  event loop, so each service is spawned detached, leading a group of its own, and the runner
  forwards: `SIGINT`, `SIGTERM`, `SIGHUP` (the three of `leyyo extract --watch --run`) send `SIGTERM`
  to each group, 8 s later `SIGKILL` to what is left (the watch gives its server 5 s itself), a
  second signal kills at once, and an exit of the CLI by any other way kills the groups. A stop
  the developer asked for ends with 0 unless a service had failed before it. Not covered: the
  CLI killed with `SIGKILL` leaves the services running until they next write to the closed pipe.
- **Colours.** Only the service name is coloured, and only when stdout is a terminal and
  `NO_COLOR` is unset. The services write to pipes, so what they colour themselves is off;
  `FORCE_COLOR` is not set for them (it would also colour a run piped to a file).
- **Playbooks.** A playbook (leyyo/playbook-mono) is a monorepo whose workspaces are
  applications, so the same code runs it; nothing is written for it. Its applications need a
  `dev` script each (`leyyo.cli.start.no-script` names the one without).
- **Not built on 2026-12-23, first round.** A readiness order, a restart, `OTEL_SERVICE_NAME`
  and the services outside the run: the next section. Still not built: an address the runner
  finds for a service of another repository, and `https` addresses.
- **A run on leyyo/playbook-mono (2026-12-23, dry).** Its two applications have a `dev` script
  each now. With a `.env` of their `.env.example` the dry run plans both (7250 and 7251, the
  containers of hook once, `OTEL_SERVICE_NAME` per service); it gives no address and no order,
  since neither application has a `@Remote` or a `calls` entry. Without the
  `.env` files it refuses: the section "a held port, a real stop, a missing `.env`" below.

## `leyyo dev`: order, restart, service names, services outside the run (2026-12-23)

leyyo/common-mono todo cli-22, what was left and needs no outside decision. Every decision here
is by proposal, by the session that works the todo, not by the user yet.

- **The order comes from the calls, no new field.** The manifest has no `needs` or `depends` of
  an application; what exists is what the addresses already use: the remotes (`remoteContract`,
  `baseUrlConfig`) and `calls` of `leyyo.dev`. A service starts after the services it was
  _given_ the address of. An address the developer kept points elsewhere, so it gives no order.
  A second list of "who waits for whom" beside the remotes would go stale; `calls` is the one
  place for what the code does not show.
- **Ready is the port, then the startup probe.** An application with `@leyyo/app-infra` answers
  503 at `/{context path}/infra/startup` until it has started (2026-12-24, cli-t1000). The context
  path is a value of the code the CLI cannot read, so two places are asked (the convention's and
  the root) and only a 503 delays: a 404 or no HTTP leaves the port to decide. `/ready` is not
  asked: a database that is down would hold back the callers for a minute. The port: a TCP connection to `127.0.0.1:<port>` is the
  probe the containers already use (`DevProbe`). A port something else holds would count as
  ready at once; it is named since the second round (`portHeld`, below).
- **No registry of outside addresses, no restart key** (2026-12-24). The address of a service of
  another repository is one variable in the caller's `.env`, which the summary names; a registry
  would be a second place that goes stale. A key needs stdin in raw mode, which changes how
  Ctrl-C arrives; the watch restarts on a change and `--restart` after a crash. An `https`
  address waits for a dev TLS setting of the servers; until then the developer sets it.
- **A wait never stops the run.** One minute per service (`readyTimeoutMs`), then a warning and
  the callers start anyway; the same when the service ended before it answered. A container
  that does not come up is an error (`DevNotReadyError`) because nothing works without it; a
  slow sibling service is the state the developer is there to look at. One minute, not the two
  of a container: a `dev` script that has not opened its port by then is usually broken, and
  the price of being wrong is one warning line.
- **A cycle is named, never refused.** Two services that call each other are a legal design
  (each serves a contract the other reads). `serviceOrder` finds the strongly connected groups,
  names one closed path of each (`web -> orders -> web`) and drops the waits inside the group
  only, so a gateway outside the cycle still starts after it. `--no-wait` turns the order off
  for a developer who wants the old start.
- **The order lives in the runner, the reading in `devServices`.** A spec carries `after` and
  `port`; the runner waits and spawns. `devServices` computes the same order for the summary and
  the dry run, so `--dry-run` says who would wait for whom. The runner runs `serviceOrder` again
  on what it is given: a cycle handed to it directly must not hang it.
- **No restart by default; `--restart` with a doubling wait.** A `dev` script is a watch that
  keeps running when its server crashes and starts it again on the next change, so the script
  itself ends only when it cannot run at all (a missing script, a broken `leyyo extract`). Starting
  that again at once hides the error under a loop of new lines; today's rule "a failed service
  does not stop the others" stays the default. `--restart` is for the case the developer knows
  is passing (a server that was not up yet): 1 s, 2 s, 4 s, ... up to 30 s, back to 1 s after a
  minute up. The two never compete: the watch restarts the server on a file change and the
  runner never sees it; the runner restarts the watch process only when it ended with another
  code than 0. An end with 0 is an end, and a process that could not be spawned (127) is not
  tried again. The exit of a restarted service is its last one; a stop during a wait leaves it
  failed, so the command still fails as it would have without the flag.
- **No restart key.** The runner does not read stdin (the services are spawned with stdin
  ignored and the terminal stays in cooked mode for Ctrl-C). A key or a prompt would need raw
  mode, which changes how Ctrl-C arrives; not worth it while saving a file restarts a service.
- **`OTEL_SERVICE_NAME` is the package name without the scope.** That is what
  `systemInfo.serviceName` of `@leyyo/core` is and what leyyo's OTLP log exporter
  (leyyo/log-mono, `workspaces/otel`) puts into `service.name`, so the leyyo telemetry and any
  OpenTelemetry SDK that reads the variable agree. The `.env` of the service wins. A value of the shell does not: it would give every
  service of the run one name, the one thing the variable must prevent; the developer who wants
  another name writes it into that service's `.env`. One service alone (`leyyo dev` in its
  folder) is not given the variable: its code path is the one of v1, unchanged.
- **Outside the run: named, not guessed.** A remote whose contract no service of the run serves
  and a `calls` entry without a service of the run get no address; the runner cannot know where
  another repository's service listens. Before, a `calls` entry outside the run was one info
  line and such a remote was silent. Now both are in the start summary with the variable to set
  (a warning when it is unset, a plain line when the developer set it) and in
  `outsideAddresses`. A registry of services across repositories was not built: it is a
  decision of its own (where it lives, who writes it).
- **`http://` only.** No config section of `@leyyo/server` says "serve TLS", so there is no
  setting to read `https` from; the runner hands out `http://127.0.0.1:<port>`. A service that
  serves TLS locally is reached by the value the developer sets, which is kept.

## `leyyo dev`: a held port, a real stop, a missing `.env` (2026-12-23)

leyyo/common-mono todo cli-22, second round of what was left. Every decision here is decided by
proposal (2026-12-23), by the session that works the todo, not by the user yet.

- **A held port is named, not refused.** The known weakness of "ready is the port": a port
  something else holds answered at once, so the callers started as if the service were up. The
  runner now asks the port of a service others wait for once before it starts the service; an
  answer then cannot be the service's (`portHeld` of the result, a warning with the port and
  the fix). The service is still started and its callers start without a wait.
  - Not a refusal: "a wait never stops the run" holds here too. The service itself says
    whether it could listen (`EADDRINUSE` in its own lines); a stop of five services for one
    port left by an earlier run costs more than the warning.
  - Not a wait for the port to become free and then taken: the runner cannot tell "the old
    process ends" from "the new one listens" on a port alone, and the wait would hide the
    cause.
  - Only awaited services are asked: the port of a service nobody waits for decides nothing
    in the runner, and its own error names the port.
  - Still open in the probe: a server that listens before its connections are up is ready too
    early. That needs a health path the manifest does not have.
- **A real SIGINT is proven on real processes.** The stop was proven with injected signals and
  fake processes, and with real processes under an injected signal (cli-t907). cli-t960 starts
  the runner in a process of its own with the signals and the `spawn` of that process, and
  sends that process a real `SIGINT`. That is what the terminal's Ctrl-C delivers: the services
  lead groups of their own, so the terminal reaches only the CLI. What it shows: each service
  drains on `SIGTERM`, the shell that started it ends too, the run answers `stoppedBy` and the
  process ends with 0; and a process that exits any other way leaves no service behind. Not
  shown by a test: a key pressed in a real terminal (the tty line discipline), and services
  that hold real containers.
- **`.env.example` is named, never read as the `.env`.** A dry run on leyyo/playbook-mono
  (2026-12-23) stopped with `leyyo.cli.dev.port-shared`: neither application has a `.env`, so
  both would listen on the server's 8040, while their `.env.example` files say 7250 and 7251.
  The refusal is right (the processes would collide); what was missing is the reason. The
  `fix` now names the example to copy when a service has no `.env` and its example names a
  port. Reading the port from `.env.example`, or copying it, was rejected: the `dev` script
  loads `.env` only, so the service would still listen elsewhere, and an example holds
  placeholders a developer must fill, which `leyyo dev` cannot.
- **Skipped, with the question each needs.** Addresses for services of another repository (a
  registry: where does it live and who writes it); `https` addresses (no dev TLS setting of a
  server exists to read); a restart key (stdin in raw mode changes how Ctrl-C arrives; the
  decision above stands); a run with real containers in a real terminal (a person at a
  terminal).

## Editor support: `@leyyo/cli-eslint`, `@leyyo/cli-schemas`, `leyyo editor` (2026-11-18)

Decided by the user on 2026-11-18 (todo [8]).

- **Single files in ESLint, the rest in doctor.** The checks that read one file moved from the
  manifest reader to rules of `@leyyo/cli-eslint`: `leyyo/file-name` (`g:fil.1.1`),
  `leyyo/config-folder` (`env.3.1`), `leyyo/hook-import` (`lifecycle.defer`), `leyyo/topic-name`
  (`g:nam.9`, `nam.2`, `nam.9.1`; `transportNames`, which `leyyo generate` runs too, cli-10), with three new ones: `leyyo/developer-error-key`,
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
- **Conservative FQN rule.** `prefer-fqn-of` checks only the package's own prefix of `src/leyyo/namespace.ts`,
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
  program's `src/leyyo/namespace.ts` (what the editor holds, saved or not), else from the disk. The manifest
  reader is not run in the editor: it builds a ts-morph project of its own, too slow per keystroke.
- **What is checked.** The class name only where a class decorator gives the FQN: other
  definitions name their FQN in several ways (`ReportUnit` of `reportUnit`, `OrderStatus` of
  `OrderStatusItems`), so they get completions, never a warning. Twice: one definition per definer
  call or `fqn:` option of a call; a use (`ctx.fail(FQN.of('X'))`, `[{ fqn }]` handed to a function,
  `token`) and a `builtin` wrapper do not count, tests and declaration files neither. Run over the
  284 packages of the leyyo repositories on 2026-11-18 it found five, all in
  playbook-mono's `orders.api.ts` (`@Fqn('leyyo.playbook.orders.Order')` on `OrderDto`).
- **"Add FQN" as edits.** The fix runs `generate(dir, 'fqn', prefix, { isDryRun: true })` and
  hands the editor a new `src/leyyo/namespace.ts`; it never writes from tsserver, so the developer sees it and
  undoes it like any edit. The prefix is `defaultFqnPrefix` of `@leyyo/cli`, the one `leyyo new`
  gives (`@velo/orders` → `velo.orders`). `@leyyo/cli` is an optional peer: without it the warning
  stays and names the command. A types-only package (`"leyyo": { "fqn" }`) is not warned.
- **`leyyo editor`.** With `@leyyo/cli-ts` installed it adds the plugin to `compilerOptions.plugins`
  of `tsconfig.base.json` (inherited by the workspaces) or `tsconfig.json`, inserted into the text
  because the tsconfigs have comments; a file with `plugins` of its own gets a note. VS Code gets
  `typescript.tsdk` (it loads tsconfig plugins only with the project's TypeScript), never over the
  developer's own; `typescript.tsserver.nodePath` is a machine path, so it is only documented.

## `leyyo convert nest`: the constructs of todo [3] and [23] (2026-11-22)

Decided by the user on 2026-11-22 (the four choices) and in the work after it.

- **Tokens in `src/tokens.ts`.** Every string key of a provider (`@Inject('TIME_ZONE')`,
  `{ provide: 'TIME_ZONE' }`) is one `token<T>(fqn)` there: the constant in UPPER_SNAKE, the FQN
  `<prefix>.<PascalCase>`, the type from the first injection that says it, else from the provided
  literal, else `unknown`. One file because a key is shared by the module that provides it and the
  classes that inject it. A constant already used as a key (`export const SHOP_NAME = 'SHOP_NAME'`)
  becomes the token in place, so its imports stay. A later run adds only the tokens the file lacks.
- **Custom providers in the entry point.** `useValue`, `useClass`, `useFactory` (+ `inject` →
  `deps`), `useExisting` (a factory of the other key) and `scope` map one to one to
  `container.provide`; the names the provider uses are imported by the entry point. Any other
  option (`durable`, ...) keeps the provider in its module, in a `manual` region that names its
  token.
- **Config by prefix.** The keys `get` / `getOrThrow` read with a literal are grouped by their first
  word when two or more share it (`BRANCH_OPEN_HOUR`, `BRANCH_LABEL` → `BranchConfig`, prefix
  `BRANCH`), the rest go to `AppConfig` with the prefix `''` (so `PORT` stays `PORT`); NODE, NPM,
  YARN and PNPM never make a group (reserved by core). The field type comes from the generic, else
  from the default; a default is the initializer, `getOrThrow` makes the field required, a plain
  `get` without a default optional (NestJS answered `undefined`). `registerAs('mail', ...)` is
  `MailConfig` with the prefix of its namespace; a key that is not `<PREFIX>_<FIELD>` gets
  `@Alias`. A `registerAs` file in `src/config/` that holds only that call is replaced by the
  section; elsewhere the section is written in `src/config/` and the old statement stays in a
  region until nothing imports it. A `ConfigService` is replaced only when every use of it is such
  a read; the reads become fields of one `@InjectConfig` accessor per section (applied only when
  the whole constructor converts).
- **package.json is written.** The packages of NestJS (and rxjs, class-validator,
  class-transformer, reflect-metadata) are removed and `"type": "module"` set; adding the Leyyo
  packages stays a `leyyo add` (it needs the registry for the ranges). The `packages` item closes
  when every package of its `leyyo add` is in package.json.
- **DTOs to `{name}-types`.** In a monorepo with exactly one sibling workspace named `*-types`, a
  file moves when it holds a DTO a route takes whole or answers, holds only DTOs, enums and types,
  and imports only files that move too (moved with ts-morph and `git mv`, imported by the package
  name, exported from the types index, the types package added as a dependency). Whether a front end
  uses a DTO cannot be known; the routes' DTOs are the contract, so they move.
- **Pipeline classes keep their names.** A guard becomes the check `export const OpenGuard =
openGuardDef.factory(...)`, so every import stays and `@UseGuards(OpenGuard)` is `@OpenGuard()`;
  the same for interceptors, pipes (field pipes on the input DTO) and middleware (enrichers). The
  services of the constructor are read with `container.get(X)` in the callback. What stays, in a
  `manual` region: the `ExecutionContext` beyond `switchToHttp().getRequest()`, the `Reflector`
  (`SetMetadata`), the response or `next` passed on, an rxjs chain other than one `map` / `tap`, a
  pipe that reads the `ArgumentMetadata` or takes a value that is no string, number or boolean.
- **Listeners.** A controller of only `@EventPattern` / `@MessagePattern` methods is a `@Listener`;
  a pattern that is no topic of `nam.9` is kept (its producers send it) in a `review` region. A
  `@MessagePattern` that answers is request-reply, which a broker listener does not do: `manual`.
- **Validation messages stay a review.** A rule of Leyyo has one text (and its variants) in the
  language files, not one per field; writing the message there would change every field of the
  rule. The review names the alternative: an own rule with the message.
- **ValidationPipe.** Leyyo casts, validates and drops undeclared fields by default, so `whitelist`
  and `transform` are redundant; `forbidNonWhitelisted` is new code, `process.env['INPUT_EXTRA'] ??=
'reject'`, in a `review` region (to move to the environment of every deploy).
- **Logger messages.** `log` → `info`, `verbose` → `debug`; a message that is no string literal, or a
  second argument (a context or a stack in NestJS), wraps the call in a `review` region, since a
  Leyyo message is a fixed sentence with the variable parts in the fields.
- **One replaced note per file.** A later run that changes a file again keeps the id of its
  `replaced` note, adds its counts and appends its changes to the record's item.
- **Prettier after writing.** The project's own `node_modules/.bin/prettier` (or its monorepo's)
  formats the written `.ts` files; the lines of the markers are read again before the record is
  written, so `leyyo-convert.json` points at the formatted lines.
- **GraphQL.** Types keep their schema names with `@GraphqlName`; the thunks map to the types of
  `graphqlScalars` (`ID` → `leyyo.core.PlainText | leyyo.core.Integer`, `Int` →
  `leyyo.core.Integer`), lists to `T[]`, nullable items to `List<T | undefined>`, a union to the
  union of its members. The `@Args` of an operation become one input DTO (as the parameters of a
  route), `@Parent` `graphqlEngine.parentOf(ctx)`. NestJS publishes the keys of an enum, Leyyo its
  values through `graphqlEnum`: a key that differs is a `contract` item, the clients send the new
  name. The test of the schema checks both directions with `graphqlSdl.breakingChanges` (the SDL
  against the code finds removed and retyped fields, the code against the SDL the added ones); it is
  written only when the `autoSchemaFile` exists, else a `review` asks to write it first.
- **Subscriptions.** A `@Subscription` whose body is one `return pubSub.asyncIterableIterator('t')`
  (or `asyncIterator`) of a PubSub declared in the file (`const pubSub = new PubSub()` of
  `graphql-subscriptions` or `graphql-redis-subscriptions`) becomes an `async *` method with
  `@GraphqlSubscription` and `@Output` of one event, its body a loop over `iterate` of
  `@leyyo/pubsub`: `const events = await pubsubs.get().iterate<any>(channel, { signal:
ctx.get(GRAPHQL_SIGNAL) }); for await (const { data } of events) { if (filter) yield resolve }`.
  The payload of a PubSub of NestJS is untyped, so the loop reads it as `any` (one
  `eslint-disable-next-line` with its reason); `filter` and `resolve` are called in place on it,
  `(filter)(data, input)`, so their parameters take its type and the type of the arguments, and
  `await` is written only before an `async` one. `iterate` holds at most `maxHeld` events (the
  connection's `maxPending`, 1000) and stops its subscription when the signal aborts. Until
  2026-11-22 the converter wrote a helper `src/pubsub-iterator.ts` into the project, since
  `@leyyo/pubsub` had no iterator; `pubsub.iterate` of leyyo/pubsub-mono replaced it. `filter`
  and `resolve` keep their text when they are functions of the payload and the arguments; without
  `resolve` the payload's field of the subscription's name is sent, as NestJS does. One that reads `this` or a third parameter (the
  context, the info), a PubSub injected into the class, and a trigger that is no string literal stay
  `manual`.
- **PubSub publishes.** Every PubSub of NestJS is the main connection, `pubsubs.get()` (user,
  2026-11-22): the converter does not pick a driver, a `config pubsub-connection` item asks for one
  at bootstrap. A trigger becomes a channel `{type plural}.{trigger in kebab-case}` from the type of
  the resolver that iterates it (`commentAdded` of `@Resolver(() => Comment)` →
  `comments.comment-added`; user, 2026-11-22), a trigger that is a channel already stays; the map is
  made over the whole project first, so a publish in a service finds the channel of its
  subscription. `pubSub.publish('t', p)` → `pubsubs.get().publish(channel, { data: p })`; the
  declaration goes once every use converted, else it stays in a `manual` region. A publish on an
  injected PubSub stays `manual`, its `fix` naming the exact call.
- **Reference resolvers.** `@ResolveReference` → `@GraphqlReference` with the field sets of the
  type's resolvable keys (`@Directive('@key(...)')` or an already written `@GraphqlKey`), its one
  parameter typed with a DTO `{Type}Key` of the key fields (a field missing from a key is optional),
  `@Output` the type. A nested field set, a type without a resolvable key or a resolver without a
  type stay `manual`; a read of `__typename` is a `review` (the input pipeline drops what the DTO
  does not declare).

## The URL and the isolated mark of a lazy record (2026-11-28)

`leyyo extract` writes two more fields on each record of `src/leyyo/gen/lazy.ts` (leyyo/common-mono
common-1463, common-1475):

- **`url`, beside `load`, on every record.** A worker imports the file of an isolated class by
  itself; a function cannot cross into it. The URL is resolved at run time from the generated
  module (`new URL('./x.ts', import.meta.url).href`), not written as an absolute path: the module
  is committed and runs on other machines, and in a build the core reads the `.js` beside the
  missing `.ts`. It is written for every record, not only isolated ones, so a class that becomes
  isolated changes one line.
- **`isolated: true` only when the class carries `@Isolated()` and its area runs isolated
  records.** Today only the scheduler does; on a listener, worker, subscriber or controller the
  class loads and runs on the main thread, so `leyyo extract` reports `@Isolated()` there as a problem
  instead of writing a mark that nothing reads, and does the same for a scheduled job without
  `@Lazy()` (its worker imports the file by the URL of its lazy record). The check runs at the
  build, before the core's run-time warning (`leyyo.core.isolated.loaded.in.main`). A class without
  it gets no field, so the modules of projects without isolated classes change by the URL line only. The mark
  is part of the generated text, so adding or removing `@Isolated()` makes the module stale; it is
  not part of the hash of the declaration, which stays what the area reads at start.

## A stale lazy module is caught before the commit (2026-11-28)

`src/leyyo/gen/lazy.ts` is committed, and the start reads a `@Lazy()` class by its record; a module
left behind its sources starts the class by its old declaration until the class loads and the core
warns (leyyo/common-mono common-1475).

- **The application's `npm run check` starts with `leyyo extract --check`.** It is the step a CI runs.
  `npm test` runs `leyyo extract` and would write a stale module instead of failing on it, so the check
  comes before it. `npm run fix` starts with `leyyo extract`.
- **A commit hook in every application.** `leyyo new` writes `.githooks/pre-commit` with
  `npx --no leyyo extract --check` (`--no`: never a download, the local `@leyyo/cli-runner` only) and a
  `prepare` script that sets `core.hooksPath`; `git init` of `leyyo new` sets it too. The monorepo
  template keeps its version guard and has no check of `leyyo extract` yet.
- **`leyyo doctor` warns, `--fix` writes both files in one run.** A missing or out-of-date module
  (also one edited by hand) is a warning under `leyyo.cli.gen`, like a stale `types.json`, not an
  error: `dev`, `build` and `test` write it. One `leyyo extract` writes both files, so the second fix
  finds them written.

## Types of packages without records, and stale lazy modules at the start (2026-12-26)

- **An application fails on them, a library warns.** The field is left out of the record, so an
  input loses it. An application keeps only what its handlers and `@Infer` classes reach, so each
  one is a real loss (cli-t1049); a library records every exported interface, also those no input
  reaches, so an error would stop libraries nothing is wrong with (cli-t454).
- **A stale lazy module at the start stays a warning** of the core once the class loads: the start
  does not load a lazy class to compare it. `leyyo extract --check` in `npm run check` and the commit
  hook, and `leyyo extract` in `npm run build`, catch it before.

## Lazy hosts read their inherited handlers (2026-11-28)

The record of a `@Lazy()` listener, worker, subscriber or MQTT subscriber holds the methods of the
class and of the classes of the package it extends, read from the farthest base down to the class,
as `lazyRecords.hostDataOf` of the core reads the loaded class (common-1475). A method with the
decorator replaces the base's handler on the same member (`inherit: 'override'`), and an override
without the decorator keeps it; reading only the class's own methods would drop the inherited
handlers from the subscriptions and report every such record stale when the class loads. A base
outside the package is a problem, as for a lazy controller: its decorators cannot be read from the
source.

## The dev server ends with npm

`leyyo extract --watch --run` (`npm run dev`) starts the command in a process group of its own and
stops the group, not one process: a shell that started the server would otherwise leave the server
running on its port.

- **A guard leads the group.** `SIGKILL` reaches no handler, so a watch killed that way cannot stop
  anything. The command therefore runs under a small Node.js guard (`node -e`) that leads its group
  and holds one end of a pipe from the watch (fd 3). The kernel closes the pipe when the watch
  dies in any way; the guard then kills its group. It ignores `SIGINT`, `SIGTERM` and `SIGHUP`,
  which reach the whole group on a normal stop, and ends with the command's exit code, so the
  watch sees the command's code as before.
- **The parent is polled.** npm killed alone with `SIGKILL` leaves the watch running with a new
  parent; the watch looks at `process.ppid` once a second and stops as on `SIGTERM` when it
  changed. The timer is `unref`ed, so it never holds the process.
- **A stop drains first.** A stop sends `SIGTERM` to the group, waits 5 s (`STOP_WAIT_MS`) for the
  server to drain, then sends `SIGKILL`, and kills the group once more when the process exits by
  any other way.

## `leyyo extract`: what a record holds

- **An explicit `@Field(...)` wins over the TypeScript type.** The core reads the decorator at run
  time, so a record taken from the TypeScript type would describe a field other than the one the
  application casts. It also gives a field whose TypeScript type has no type expression (a
  relation's `BaseRef`, a mapped type) a record instead of a problem.
- **One FQN per type, the first one kept.** Two interfaces of one name in two files are two types
  for TypeScript (modules never merge), but one FQN for Leyyo; merging their fields would describe
  neither. The second declaration is a problem and the first stays, so the record of the first
  does not change while the developer renames one. Declarations of one interface in one file still
  merge, as TypeScript merges them. An `@Infer` class on a taken FQN is refused the same way.
- **Callbacks and platform globals are no data.** A field that may hold a function
  (`string | (() => string)`) cannot be cast from JSON, and a platform global (`AbortSignal`) is a
  runtime object; both are left out with a warning rather than failing the build, since an options
  interface often carries them next to its data fields. The globals are the names in scope of an
  empty script under `lib.esnext` and `lib.dom`, read once from the TypeScript checker; the same
  set warns on a format type named like a global (`Url`, `Text`).
- **Inline object types are named by their path** (cli-421). An object type written in place has
  no name of its own, and exporting an interface only for `leyyo extract` doubles the code. It is
  recorded under `{owner FQN}.{field}` (deeper ones further), and the object types of a union under
  `{path}.{value}` of the literal field that tells them apart (`Notice.started`; kebab-case values
  in camelCase, so the FQN stays one name in a type expression). The name comes from the source and
  never from a counter (`Notice.1`), as the core names the types it derives (`contractNames`): a
  counter would rename a member when another is added before it, and every stored record and client
  would follow. Where the source gives no stable name (no telling field, a value that is no FQN
  segment, a name taken) it is a problem, not a guess. An inline type that uses the owner's type
  parameters has no record, since a record of `Page<T>.meta` would have to fix `T`. The signatures
  of handlers and type arguments record no inline type.

## The assets module of an edge bundle

`leyyo-build assets <file> --module` writes the files a bundle needs as one module, the input of
`BundledAssetSource` of `@leyyo/core`.

- **One module, not a folder.** An edge runtime reads no files; the bundler takes a module in like
  any other import, so the files need no loader of the runtime.
- **The keys are the core's own lookups.** `<package>/<path>` for `locate(package)`,
  `app/<path>` for `appLocation()`, `config/<file>` for the work folder, and
  `node_modules/<package>/package.json` for `installed(name)` with its version, so the core finds
  every file at the location it would on the disk.
- **Text as strings, the rest as base64.** Most shipped files are text (JSON, SQL, HTML), which a
  string keeps readable and smaller in the bundle; a file that is not valid UTF-8, or holds a NUL,
  is base64 decoded to a `Uint8Array` with `atob` when the module loads.
- **Named extras only.** Files of a non-Leyyo package (a viewer's CSS) are added only when a
  package.json names them in `leyyo.bundleFiles`; copying whole packages would fill the script
  size limit of the runtime with files nothing reads.
- **Stable output.** Sorted keys and no date: the same files give the same module, so it can be
  committed and a diff shows what changed.

## The coverage of a package

`leyyo-build coverage` writes `coverage/leyyo.coverage.json` of a package so a reader (the package
status of the leyyo site) finds its coverage in the package's folder and needs no CI artifacts.

- **From Vitest's `json-summary`.** It is the reporter that writes per-file counts in a small JSON
  file; the step reads it instead of running the tests again.
- **Summed over the package's own files.** A monorepo runs coverage once at its root; the root's
  `total` mixes all workspaces, so the step sums the file entries below the package's folder.
  `pct` follows Istanbul (floored to two decimals, `100` with nothing to cover), so the numbers
  read as Istanbul's do.
- **No date, the package's version.** The file names the version it measured and stays the same
  for the same run.
- **Fails without a summary.** A missing or foreign summary writes nothing and exits with 1, so a
  release step never keeps stale or empty numbers.
- **Outside `dist`.** The file lives in the package's own `coverage/` folder, which git ignores, so
  `clean` and a build never remove it, it is never committed and it never ships in the npm
  package.

## The stability of a published package (2026-11-28)

`leyyo doctor` checks that every published library of the leyyo scope says its stability once
(leyyo rule `key.1.7`): one keyword in package.json, `stable` or `experimental`, and one README
line under the keyword lines, `Stability: stable — follows semantic versioning from 1.0.` or
`Stability: experimental — 0.x, no stability promise yet.`

- **Published libraries only.** A package of `@leyyo/*` (or `create-leyyo`) with a component type
  and no `private`; an application, a monorepo root or a private package carries no keyword, and
  `--fix` removes one found there.
- **The role from the sources, not the name.** A driver is a package whose `src` declares the
  setup class of the data source rule (`{Provider}{Driver}Setup`) or a provider
  (`class X extends <Area>Provider`, not abstract); names alone do not tell a driver from an
  extension. A package without a dash in its name (the base of a monorepo) is never a driver.
- **Drivers start experimental.** A driver is `experimental` unless it is one of the six stable
  drivers of the 1.0 plan (`server-node`, `server-express`, `server-fastify`, `sql-postgres`,
  `broker-kafka`, `cache-redis`). A base, a `-types` package, a `-testing` package and a single package are `stable`.
  Anything else (an extension of an area, a helper) is not guessed: `doctor` reports it as one
  to set by hand.
- **Never overriding.** `--fix` writes a keyword only when none is there (or both are, by
  mistake); a keyword the developer set stays, and the README line is written from it. So a
  driver marked `stable` by hand is not turned back.
- **Stable by the user's word.** The list of stable drivers lives in `src/local/stability.ts` of
  `@leyyo/cli`; a driver moves to it only when the user says so, and the next `doctor --fix` in
  its repository then writes nothing new: the keyword is changed by hand or by removing it first.
- **New monorepos start right.** `leyyo new --mono` marks the base workspace `stable`.

## The changelog `leyyo commit` writes (2026-11-28)

`leyyo commit` adds a section to `CHANGELOG.md` of every published package whose version it
raises, from the commit message.

- **Where the version is raised.** The section is written when the version in the package.json
  differs from HEAD, whoever raised it: the build number of `commit`, `leyyo bump`, a version
  edited by hand. A private package (an application) gets none; `leyyo reset` writes none.
- **One section on top, the rest untouched.** `## <version> (YYYY-MM-DD)` (the local day), then the
  message without trailing spaces. A new file starts with `# Changelog`; the text above the first
  section stays above it, and the older sections are never rewritten, so a person may edit them.
  A version that has its section already gets none, so a second run adds nothing.
- **It ships.** `CHANGELOG.md` is added to `files` when the package lists them; npm packs it on its
  own without a list.
- **No surprise overwrites.** A changelog or package.json the commit would write that has an
  unstaged change stops it (`leyyo.cli.commit.unstaged`) before anything is written.
- **One step.** The changelogs are written inside the step of the version files: a failed commit
  writes them back and removes a changelog it created, from the index too.
- **From the next commit on.** Repositories get their changelogs with their next `leyyo commit`
  on this CLI; earlier versions are not written back.

## The ledger of removed objects (2026-11-28)

`leyyo build` keeps `leyyo.removed.json` at the root of every package that has or had a
deprecation: `deprecated` (what the build sees now) and `removed` (what an earlier build saw
deprecated and this one no longer finds).

- **At the root, committed.** A removed object is no longer in the sources, so only the last
  build can tell that it existed. `dist/` is cleaned on every build, so the ledger lives next to
  package.json and is committed; the build copies it to `dist/leyyo.removed.json`, so it ships
  next to the manifest.
- **Removed means not defined at all.** `scanPackage` of `@leyyo/cli-manifest` answers the
  objects of the package with the manifest (classes, public members, `@Alias` keys, literal and
  enum values). An FQN of the last `deprecated` that is not among them is removed, with the
  package's version as `removedIn`; one still defined but no longer deprecated just drops out.
- **Decorated deprecations only.** An object with only the JSDoc tag has no versions; the build
  already warns that it lacks `@Deprecated`, and it stays out of the ledger.
- **Never pruned.** The tools never delete an entry of `removed`; a person may edit or add one.
- **Deterministic.** Sorted, no timestamps, written only when its text changes: a build without a
  change leaves the committed file untouched. A package without deprecations gets no file.
- **`files` only when needed.** `dist/leyyo.removed.json` is added to `files` only when they exist
  and none of them ships `dist/`; npm packs everything without a list.
- **A warning, not a failure.** Removing before `removeIn` (semver order, `3.0` as `3.0.0`) warns
  and the build passes: an earlier removal may be meant, and then `removeIn` is moved.

## The SBOM a package ships

`leyyo-build sbom` writes `dist/leyyo.sbom.json`, the production dependencies of a package as
CycloneDX 1.6 JSON.

- **CycloneDX, as JSON.** One of the two formats `npm sbom` writes, and one that scanners read;
  the file follows spec version 1.6.
- **What the application gets from this package.** The package's `dependencies` and
  `optionalDependencies`, and their trees (a dependency's own dependencies, optional ones and
  peers); never its `peerDependencies` or `devDependencies`, which the application installs or
  never sees.
- **From the lockfile.** The nearest `package-lock.json` that knows the package (a monorepo's at
  its root, workspaces followed through their links) gives the versions, `integrity` and the
  tarball URL; without one, the installed tree (`node_modules`) as Node.js resolves it.
- **Each component.** A package URL (`pkg:npm/%40scope/name@version`, also its `bom-ref`), its
  license as an SPDX id, expression or name, the hashes of its tarball from `integrity` (hex) and
  the tarball URL; `dependencies` is the graph.
- **Deterministic.** No timestamp and no serial number, sorted components and edges: the same
  lockfile writes the same file, so it can be compared between versions.
- **Fails instead of guessing.** No name or version, or a dependency that is not optional and not
  found, writes nothing and exits with 1.
- **After the last build.** Like the coverage, the file lives in `dist`; no publish tool runs it
  yet.

## Lookup and ref types are generated beside the lazy module (2026-11-30)

leyyo `nam.6.3` gives every entity, literal and enum a `{Model}Lookup` and a `{Model}Ref` type;
without extra fields they are aliases, and `leyyo extract` writes them into one generated module,
`src/leyyo/gen/models.ts` (`generateModels`), rather than into the files of the models:

- **One module, not a region in each model's file.** A generated region inside a hand-written file
  would be rewritten by `leyyo extract` and Prettier both, and a model file would mix the developer's
  code with generated code. A module of its own has the life of `src/leyyo/gen/lazy.ts`: one text
  compared as it is (`--check`, the commit hook, `leyyo doctor`), committed, never edited by hand,
  kept with `export {};` once nothing is left in it.
- **The developer wins by name.** A type of that name declared or imported anywhere in the package
  (not counting imports of the module itself) means it was written by hand: an interface with extra
  fields (`interface ProductRef extends BaseRef<string> { brand: BrandRef }`) or one taken from a
  `-types` package. The module then leaves it out, so an import inside the package moves from the
  module to the hand-written file once; the package index exports both, so its users see no change.
- **Display is read, not declared**, as `entityMeta` decides it at run time: an entity is on
  `DisplayLookup` when a display key has a source (`@InLookup('icon')` on a field of the class or a
  class it extends in the package, or a key of the `lookup` option of `@Entity`); a literal or an
  enum when its `defineLiteral` / `defineEnum` gives `display` values written in place (leyyo
  `nam.6.5`, common-1578; options not written in place count as none).
- **An entity whose ref embeds fields gets no ref alias**: `BaseRef<string>` would drop the
  embedded refs (`inRef`), so `leyyo extract` warns and the developer writes the interface.
- **Only packages that depend on `@leyyo/entity-types`.** The aliases import it; a core or a driver
  with literals but no entities does not take a dependency for them. A package with entities but
  without it gets a warning.
- **Not for leyyo's own libraries** (user, 2026-11-30). A package of the `@leyyo` scope
  (`@leyyo/entity`, a driver) gets no module and no warning, also none about its index: its
  lookups and refs are typed by hand in its `-types` package. Applications and the libraries of
  the users keep the module.
- **The aliases belong to the package that declares the type** (user, 2026-11-30). A front end
  depends only on the `-types` package of a service, so a `-types` package (its name ends with
  `-types`, as `{name}-types` of a monorepo) writes the aliases of its own literals and enums: each
  literal marker (`// leyyo-define:literal` above `ITEMS` and the type, leyyo `lit.1.2`; a list
  without a type has no lookup) and each exported `enum` of `src`. It needs no `defineLiteral`
  call; without `@leyyo/entity-types` it gets a warning, as a package with entities does. The
  package that registers such a literal (`defineLiteral(ChannelItems, ...)` with `ChannelItems`
  imported from `@acme/shop-types`) writes nothing for it, so one name has one declaration: a
  consumer importing both packages never sees two `ChannelLookup`s.
- **Display of a `-types` type is stated where the type is.** The display values live in the
  registering package, which the `-types` package does not see (the dependency runs the other way),
  so its generated lookup is `BaseLookup<X>`. A literal whose values have display fields gets them
  by hand in the `-types` package (`export type ChannelLookup = DisplayLookup<Channel>;`, which
  wins by name), and the registering package warns while its `defineLiteral` / `defineEnum` gives
  `display` values and the installed `-types` package (its sources or declarations, found through
  `node_modules` as a workspace link or a dependency) has no `ChannelLookup` on `DisplayLookup`.
  Rejected: the registering package writing a `DisplayLookup` override of the same name (two
  generated types of one name in two packages clash for a consumer importing both), the `-types`
  package searching its consumers for the call (they are not its dependencies and may live in
  other repositories), and `DisplayLookup` for every literal (its optional fields would promise
  icons that no value has).
- **Exported by the library's index, not by a template.** Most packages never get the module, so
  `leyyo new` and the monorepo template do not add an export of a file that does not exist; a
  library that gets the module is warned until its index has `export type * from
'./leyyo/gen/models.ts';`. An application exports nothing and imports the module directly.

## Codemods by release, run by `leyyo update` (2026-12-19)

- The map lives in the engine (`workspaces/base/src/local/codemods.ts`), not in the packages that
  break: a project updates with the CLI it has, and the CLI must know the rewrite before the new
  version is installed (`--dry-run` shows it without installing anything). A codemod names its
  `release` (the package and the first version that needs the rewrite).
- A codemod is due when a written raise of its package starts in a range the release is above
  (`isAbove`) and ends at the release or past it. The old range decides, not the installed copy:
  a project without `node_modules` updates the same way, and a second copy never hides a release.
- They run after `npm install` and never stop the update: a codemod only reports and rewrites
  what it understands, as `leyyo convert nest` does; what it leaves is found by the build.
- `formats` has no release: `text` and `integer` still cast the same way, so no version needs it.

## The plugin for Claude Code (2026-12-24, cli-418)

- It lives in this repository (`plugins/leyyo`) and the repository is its marketplace
  (`.claude-plugin/marketplace.json`), so it needs no npm package. It has no `version`: with one,
  users would stay on it until somebody raised it.
- Its server is `bin/leyyo-mcp.mjs`, not `npx leyyo mcp`: Claude Code promises no working directory,
  and `npx` would download a package named `leyyo` in a project without the runner.
- The skills hold no API: they send the agent to the docs of the installed versions. The table of
  what is not NestJS is the one of `AGENTS.md.tpl` (cli-t998 compares them).
- `leyyo new` does not name the plugin yet: the marketplace is of use once the repository is public.

## The catalog of the running application (2026-12-19)

- `leyyo_catalog` of `leyyo mcp` reads the registry where `leyyo_list` reads the sources. It runs
  the application as `leyyo explain` does: the task `cli.catalog`, defined by the same `--import`
  hook (`explain-hook.ts`), after the lock, with nothing serving. `appTask` is the runner the two
  share; `host-core.ts` finds the core of the application for both tasks.
- The code that runs inside the application (`catalog-task.ts`) imports only the types of the
  core, so it reads the copy the application loaded. It reads FQNs with `getFqn`: the task runs
  after the lock and the process exits after it, so a read recorded as missing stops no `setFqn`.
- `@leyyo/core` 2.0.263 does not export `knownFqns`, so the catalog has no `fqns` on it; the task
  takes them when the core of the application has the function, without a change here.

## The platform catalog in the CLI (2026-12-23)

server-34, the CLI part: `leyyo new --platform` and the platform check of `leyyo doctor`.

- **One catalog, imported.** `@leyyo/cli` has `@leyyo/platform` as a peer dependency and reads
  `platformCatalog` and `platformCheck` from it (`platformPresets` of
  `workspaces/base/src/local/platform-presets.ts`): the platforms with a preset, their names, the
  preset modules, their values and sources, and the variable that shows a platform. The CLI has no
  lifecycle, so the start extension that `@leyyo/platform` adds on import never runs in it.
  (Decided by the agent of server-34: the CLI's own copy of the catalog is read, not the copy
  installed in the project; `leyyo new` has no project to read one from, and one source for both
  commands keeps them saying the same. `@leyyo/platform` needs `@leyyo/core` `^2.0.257`, so the
  lock of this repository moved the core from 2.0.247 to 2.0.267.)
- **Deployment files come from the catalog** (cli-925, below; until then the CLI kept them in a
  table of its own, `DEPLOY_FILES`). A `Procfile` is read by other platforms too (Railway,
  Dokku); the catalog gives it to Heroku, and the finding is only a warning.
- **Three signs of a platform.** A deployment file, the platform's variable in the environment
  of the run (`platformCheck.detect`, exactly the check of the start warning; true in a build on
  the platform) and the import of a preset. The first two without the import are the warning
  "preset missing"; any of the three is the reminder of `CALLER_IP_TRUSTED_PROXIES`.
- **Warnings, both.** The start warns and stops nothing; doctor does the same. The reminder ends
  when the variable is named in a deployment file of the platform seen or set where doctor runs.
  A deployment that sets it in the platform's dashboard or secret store keeps the reminder, which
  is why it cannot be an error. (Decided by the agent of server-34; a way to switch it off in the
  project is not built.)
- **`--fix` writes only the import.** Only when `@leyyo/platform` is among the dependencies; it
  never adds a dependency (that needs an install) and never writes `CALLER_IP_TRUSTED_PROXIES`.
- **`leyyo new --platform`.** The platforms are the entries of the catalog with a preset; the
  import goes before `./leyyo/attach.ts` in `src/main.ts`, the package into the dependencies
  with those of the template, a section into the README of the application or of the template.
  A template that leaves out the package the platform runs (`packageName` of the entry:
  `serverless` drops `@leyyo/server-node`) is refused, as is `--mono`. No deployment file
  (`fly.toml`, a Dockerfile) is written.
- **What holds per server provider.** `@leyyo/platform` is a peer dependency of `@leyyo/server`,
  which imports it (leyyo/server-mono, decided by the user, 2026-12-23), so the start check runs
  with every server package (`@leyyo/server-node`, `-express`, `-fastify`, `-koa`, `-hono`,
  `-elysia`, `-fetch`, the clouds) and none imports it itself; until then only
  `@leyyo/server-node` did. A preset module itself imports only `@leyyo/core` and gives its values
  to `config.preset`, whatever the provider, and the check of `leyyo doctor`, which reads the
  sources and the folder, is the same for all. A preset names only the client header, for good
  (the user, 2026-12-23). `leyyo new --platform` still asks for a template that keeps
  `packageName` of the entry (`@leyyo/server-node`): that is the package the catalog runs a
  container platform with, not the package that brings the check.

## The catalog's deployment files, the two start warnings and the reader of a preset (2026-12-23, todo cli-925)

`@leyyo/platform` 0.1.1 (leyyo/server-mono) carries `PlatformEntry.deployFiles` and gives two
more start warnings, `leyyo.platform.proxy.untrusted` and `leyyo.platform.preset.unread`.

- **One source of the deployment files.** `platformPresets` reads `deployFiles` of the entry;
  `DEPLOY_FILES` is gone and the CLI names no file. The peer and dev range of `@leyyo/platform`
  in `@leyyo/cli` is `^0.1.1`, the first version with the field (with 0.1.0 no file would show a
  platform, silently).
- **Read from the CLI's own copy, not from the project's** (decided by the agent of cli-925, as
  the agent of server-34 decided for the rest of the catalog): `@leyyo/platform` stays a peer
  dependency of `@leyyo/cli`, imported. `leyyo new` has no project to read a copy from; doctor
  runs on projects without `node_modules` (CI before the install, a fresh clone) and on projects
  without `@leyyo/platform`, exactly the ones the "preset missing" warning is for; and one copy
  for `new`, `doctor` and `add` keeps them saying the same. The cost: a platform added to a newer
  catalog is seen by doctor only after the CLI is updated; the start check of the application
  always uses the application's copy.
- **Doctor names the start warnings.** The rule stays `leyyo.cli.platform` (one family, all
  warnings); each message carries the key of the start warning it stands for and what to do.
  What doctor can know statically:
  - `leyyo.platform.preset.unread`: a source imports a preset and no source imports
    `@leyyo/caller-ip` (the start asks whether the package is loaded in the process). The
    message adds `leyyo add @leyyo/caller-ip` when the package is not among the dependencies.
    A type import does not count. A `@leyyo/caller-ip` brought by another package counts since
    common-2069 (the section on what doctor reads without running, below).
  - `leyyo.platform.proxy.untrusted`: `CALLER_IP_TRUSTED_PROXIES` neither named in a deployment
    file of a platform seen nor set where doctor runs. The start also accepts a value of the
    loaded config (a config file, a `config.preset`); doctor reads those too since common-2069
    (below), from the syntax, since the key is named in a comment of the generated
    `src/main.ts` and a search of the sources would end the reminder at once. The reminder is
    also given for a platform whose preset is not imported yet, where the start says only
    "missing".
  - Neither is fixed by `--fix`: where the reader goes (every call, or some controllers) and the
    address of the proxy are the application's and the deployment's.
- **`leyyo new --platform` installs and adds the reader** (a proposal of the agent of cli-925,
  taken by it, not by the user; to be confirmed). Until now no template installed
  `@leyyo/caller-ip`, so every generated application imported a preset that nothing read and, with
  `@leyyo/platform` 0.1.1, started on its platform with `leyyo.platform.preset.unread`. Now
  `@leyyo/caller-ip` joins the dependencies and `src/caller-ip.ts` holds
  `pipeline.use(registry.get(CallerIp))`, imported in `src/main.ts` after the preset and before
  the setup.
  - For every call, not per controller: the address feeds the rate limit, the IP rules and the
    access log, which are not a controller's business.
  - A module of its own, not lines in `src/main.ts`: the entry stays a list of imports, and the
    reader is removed by deleting one file and one import.
  - Only with `--platform`: an application without a proxy in front has no header to read, and
    the plain template stays without the package.
  - **The country and time zone lookup is off in the generated application** (asked by the
    coordinator of the session, 2026-12-23; how is the agent's proposal, to be confirmed):
    `@leyyo/caller-ip` looks them up by default, and the data (geoip-lite) takes about 100 MB on
    the first lookup, which a new application on a small instance must not load unasked.
    `src/caller-ip.ts` calls `config.preset({ CALLER_IP_GEO: 'false' })`. With `geo` off the
    enricher never calls `ipResolver.locate`, the only place that imports geoip-lite (a dynamic
    import; the top of the package has only its types), so no address data is loaded at all
    (read in leyyo/caller-mono, `enricher.ts`, `ip-resolver.ts`; caller-t136).
    - In code, not in `.env`: the template's `.env` is the settings of the machine, ignored by
      git and never deployed, and the template writes no deployment file (`fly.toml`), so a line
      there would leave the deployment on the default. A `config.preset` is committed, stands
      under every source and is what a preset of `@leyyo/platform` itself uses; the environment
      of a deployment (`CALLER_IP_GEO=true`) wins over it.
    - The generated README says that it is off, how to turn it on and what it costs.
  - The alternative, dropping the preset import from the template until the developer asks for
    the address, was not taken: `--platform` exists to get the caller's address right.
- **`leyyo add @leyyo/platform`** in an application gives a note: the preset to import, its
  reader (with `leyyo add @leyyo/caller-ip` when missing) and `CALLER_IP_TRUSTED_PROXIES`. The
  peers are followed from the installed package as before, so `leyyo add @leyyo/server` brings
  `@leyyo/platform` and `leyyo add @leyyo/server-node` no longer names it; nothing in the code
  named the old peer.
- Tests: cli-t926 (a mocked catalog: other files, and none), cli-t927, cli-t928 (doctor),
  cli-t929 (the template), cli-t930 (`leyyo add`); cli-t887 starts the generated application as
  on Fly.io and finds `proxy.untrusted`, no `preset.unread`, and neither once the key is set.

## What doctor reads of a project without running it (2026-12-23, todo common-2069)

The platform check (cli-925) read `CALLER_IP_TRUSTED_PROXIES` only from the environment of the run
and the deployment files, and counted `@leyyo/caller-ip` only when a source imported it. The same
two gaps were in every check of doctor that reads a config key or asks whether a package is
loaded. One helper answers both now, `staticProject` (`workspaces/base/src/local/static-project.ts`),
and every such check asks it.

- **The config sources that are read** (`staticProject.config`), in the order of `config.load`
  of `@leyyo/core`, the strongest first: a `config.preset(..., { isFixed: true })`, the variables
  of the run, the `.env` of the project, `config/<environment>.json`, `config/default.json`, the
  files of other environments, a `config.preset(...)`. The variables of the run stand over
  `.env` (Node's `--env-file` never replaces a variable that is set); until now
  `PROPAGATION_MAX_BYTES` was read the other way round.
- **Presets are read from the syntax, not searched as text**: the `x.preset({ ... })` calls of
  the sources and of the built code of the leyyo packages of the dependency tree (the packages
  that need `@leyyo/core`: `dist`, else `src` of a link). So the comment of the generated
  `src/main.ts` that names `CALLER_IP_TRUSTED_PROXIES` gives nothing (the reason cli-925 gave
  for not searching), and minified code (`e.preset({...},{isFixed:!0})`) is read. A file is parsed
  only when its text holds the key and `preset(`.
- **"Not seen statically", never "missing"** (decided by proposal (2026-12-23)). `unread` of the
  answer names the sources only a run shows: a `config.preset(...)` of `config` whose values or
  keys are not written out, a config file with a value by a section path or a config key that
  no manifest names, `config.useSources(...)`
  in the sources, a config package in the tree (`@leyyo/app-config*`). With one of them, the
  reminder of the platform reads "`CALLER_IP_TRUSTED_PROXIES` is not seen statically" and lists
  them; without, it is the reminder as before (a dashboard or a secret store of the platform can
  never be seen, which is why it stayed a warning). The budget finding of the baggage header,
  judged against a `PROPAGATION_MAX_BYTES` a run may read otherwise, adds what it counted with
  and why.
- **Config files: the flat keys, and the values by section path** (2026-12-24; until then the
  flat keys only). See "Config values by section path" below.
- **`.env` does not name the key for a deployment** (decided by proposal (2026-12-23)). `.env`
  is ignored by git and never deployed (cli-925), so a `CALLER_IP_TRUSTED_PROXIES` there keeps
  the platform reminder, which says where it is named. A config file and a preset travel with
  the application and end it; the variables of the run end it as before. The other checks read
  `.env`: they judge what the developer's run does.
- **A preset of an installed package counts whichever of its modules holds it** (decided by
  proposal (2026-12-23)). Whether the application imports that module would need the module
  graph of the package; the cost is a reminder that ends for a preset in a module the application
  never loads. Only the leyyo packages of the tree are read, never `devDependencies`.
- **A file of another environment** (`config/production.json` while doctor runs without
  `DEPLOY_ENV`) names `CALLER_IP_TRUSTED_PROXIES` for the platform reminder (a deployment has
  it), but gives no `value`: a check that counts with the value says so in its doubts.
- **A package is loaded through another package** (`staticProject.usage`): it is in the installed
  tree through the `dependencies` or `peerDependencies` of a dependency of the project, walked
  from the project's own `dependencies` and `peerDependencies` with `installedDir` (the
  resolution `dependencyManifests` uses). The first package of the way must be imported by a
  source, itself or a module of it (decided by proposal (2026-12-23)): a dependency nothing
  imports loads nothing, and without this every installed peer would count. Not known: whether
  the package on the way really imports the next one at run time; a wrong silence is possible
  there, a wrong warning no longer.
- **A module of a package** (`@leyyo/platform/fly`, a preset) cannot be asked of the dependency
  graph: `@leyyo/platform` is a peer of `@leyyo/server`, in every tree. It counts when the code
  of a leyyo package of the tree imports it (an import or re-export that is no type, `import()`,
  `require()`), read from the syntax.
- **The checks changed**: `leyyo.cli.platform` (the key, the reader, the preset module),
  `leyyo.cli.graphql` (the host packages), the baggage budget (`PROPAGATION_MAX_BYTES`), the call
  level rules (`LOG_LEVELS_CALL`, which was read from `.env` only: now from every place, the
  finding naming its file) and `transportExceptions` (the `<PREFIX>_INSECURE_REASON` and
  `TRANSPORT_TRUSTED_*` keys of the presets of `src`; its env and config files stay with its own
  reader, which keeps every file and line).
- **Not changed, on purpose**: `--fix` of the preset and of the GraphQL host still asks for the
  package among the project's own `dependencies` (it writes an import into the entry, and an
  application imports only what it declares), and the "not among the dependencies" part of the
  `preset.unread` message is about the same thing.
- `cli-925`'s note "none of leyyo's packages loads `@leyyo/caller-ip`" was wrong:
  `@leyyo/caller-gateway` and `@leyyo/caller-limit` depend on it.
- Tests: cli-t971 (config files, presets, a library's preset, `.env`), cli-t972 (not seen
  statically), cli-t973 (the reader through a package), cli-t974 (a preset module and the GraphQL
  host through a package), cli-t975 (the budget and the call level rules), cli-t976 (transport
  exceptions in a preset).

### Config values by section path (2026-12-24, todo common-2069)

A config file has the shape of a config server: `{ "mrp.work-orders": { "timeout": 34 } }` gives
`timeout` to the section whose `@Config` has `path: 'mrp.work-orders'`, and only to a field of it
marked `@ConfigKey`. Until now the manifest carried the environment key of a field (`env`) and
nothing of this, so such a file was a source "only a run shows".

- **What the core does** (`@leyyo/core`, `config/engine.ts` and `sources.ts`; read, not changed):
  `flattenConfig` reads one level, the root key is the path and the keys below it the config
  keys, and a deeper object is the value of its key, never a deeper path; the key of a field is
  the name written in `@ConfigKey('max-batch')`, else the field's name in `keyCase` of its
  `@Config`, else in the one of `config.configure({ keyCase })` (`as-is` by default: `maxBatch`);
  only the section's own fields have one, not those of a nested section; a list stays a JSON
  array; a section without a `path` reads nothing by path.
- **What the manifest carries, and nothing more**: of a config entry `configPath` (its `path`;
  `path` of an entry is already the one of a contract or controller) and `keyCase` when written;
  of a field `isConfigKey` (it has `@ConfigKey`) and `configKey` (the key, when written as a
  string, also as `{ name }`). A `forkConfig` section takes `path` and `keyCase` from its own
  options and the marks from the fields of its base. A key that is not written out as a string
  (`@ConfigKey(NAME)`) is not carried at all: the field's name would be the wrong key.
- **The format stays `version: 1`** (decided by proposal (2026-12-24)). The four fields are
  optional additions, no reader compares the version, and the manifests of every published
  package are read as they are. A manifest of the older writer has none of them: its sections
  have no known path, so a value by their path stays "not seen statically", never an error.
- **Where the sections come from** (`staticProject`): the project's own from its sources
  (`readManifest`), a linked package from its sources, an installed one from its
  `dist/leyyo.manifest.json`, over the whole dependency tree (`dependencies` and
  `peerDependencies`, as for the presets). They are read only when a file of `config/` holds an
  object, so a project without such a file pays nothing. The key case of the application is
  read from a `config.configure({ keyCase: '...' })` of its sources (decided by proposal
  (2026-12-24): a literal only; a computed one counts as `as-is`, and a key that then matches no
  field keeps the file unread).
- **Its place**: `kind: 'config-file'`, `file` the file, and `path` the path and the key as the
  core names it in its report, `mrp.work-orders.timeout` (decided by proposal (2026-12-24): the
  core's own form rather than a JSONPath, whose brackets a dotted path would need).
- **Which wins**, by the core's rule ("a field's value under the section's path wins over its
  environment keys when its layer is higher"): `default.json` and the file of the environment
  are one source, so in them the flat key stands over the value by path, also the flat key of
  `default.json` over a value by path of `production.json`; by path, the file of the
  environment stands over `default.json`. The variables of the run, `.env` and a fixed preset
  stand over it, a plain preset under it.
- **The value**: a text, a number or a boolean as it is, a list of them joined by commas (as the
  environment would give it); a flat key may be a list too now. A blank text is unset. Anything
  else (an object) gives the key without a value, said in `doubts`.
- **`unread`** names a file only for what could not be mapped: "gives values by a section path
  no manifest names (`a`, `b`)" and "gives `path.key`, which no `@ConfigKey` of the section is
  seen to read". A file whose every value is mapped is not named.
- **The three keys today**: `CallerIpConfig` (`@leyyo/caller-ip`), `PropagationConfig` and
  `LogConfig` (`@leyyo/core`) have no `path` and no `@ConfigKey`, so no file fills
  `CALLER_IP_TRUSTED_PROXIES`, `PROPAGATION_MAX_BYTES` or `LOG_LEVELS_CALL` by section path at a
  run either; a file that tries names a path no manifest has and stays unread. The tests map
  them through sections of a company package with the same keys.
- **One reading per run** (`staticProject.share(work)`): while `work` runs, the dependency tree,
  the sources, the presets, the parsed code of the packages, the config files, `.env` and the
  manifests of a project are read once, whatever is asked; `doctor` collects its findings inside
  one and fixes after it, so a fix is never judged by an older reading. Nothing is kept after
  `work` (no cache across runs: the next run reads again), and a question outside a `share`
  reads anew. Measured on this repo (9 workspaces; 18 `config` questions per run, two keys in
  each package, and 28 `presets`), four runs with and four without the one reading, by turns in
  one process (the machine under other work, load average 11 to 15): `staticProject` took 189
  to 227 ms of a run without it and 64 to 115 ms with it; the run itself 11.4 to 11.7 s and
  10.9 to 11.7 s. So the helper was about 2% of a run and is about 1% now; where the rest went
  is in "The run time of doctor", at the end.
- Tests: cli-t977 (the extractor), cli-t978 (the three keys through their checks), cli-t979
  (which wins, what stays unread, the key cases, older manifests), cli-t980 (a package built by
  `leyyo-build` in the test, the application's own section, the installed `@leyyo/core`),
  cli-t981 (`share`).
- A manifest of a dependency that is no JSON is skipped and told (the section "A broken file of a
  dependency", at the end). Not done: a value with `${VAR}` is given as written.

## What a generated remote takes plain (2026-12-23, todo cli-884)

`leyyo generate remote` writes `extends remoteContract.of(<Name>Api)` (cli-879). What that takes plain is
decided by the user, 2026-12-23: only the brands of formats (`Email`, `Uuid`; `Format` and
`Constrained` of `@leyyo/rule-types`), never a brand of the project (`UserId`, `OrderId`), which
keeps two ids apart and is still asked for at the call.

- **Nothing changes in the generator.** The rule is the type `Unbranded` of `@leyyo/rule-types`,
  which `remoteContract.of` of `@leyyo/http` uses; the generated file and its imports are the
  same, so no test of the generator changed.
- **The version asked for stays 2.0.66** (`REMOTE_CONTRACT_SINCE`): the generated code compiles
  from there on. A `@leyyo/http` before the one that carries this rule takes every brand plain;
  raise the constant to that version once it is published, if the stricter rule should be asked
  of generated remotes (open, the agent's note).
- **Not tested here:** a compile of a generated remote against a contract with a project brand
  needs `@leyyo/rule-types` and the new `@leyyo/http` in this repository's `node_modules`; the
  rule's tests are in leyyo/http-mono (http-t353 to http-t356).

## `leyyo publish` runs the tests of the build (2026-12-23)

Decided by the agent's proposal, 2026-12-23 (not the user's word; reversible): a root `test:dist`
script is part of a release. leyyo/common-mono has one (its tests against the bundled
`@leyyo/core`); nothing ran it, and it stayed red unnoticed from 2026-12-10 to 2026-12-23.

- **Where.** `publish` of `workspaces/base/src/local/release.ts`: `npm test` (with coverage),
  `npm run build`, `loadCheck`, then `npm run test:dist` when the root
  package.json has a non-empty script of that name, then the coverage files and the first
  `npm publish`. After the build, which minifies where the package's script says so, since the
  script tests what is published.
- **A failure** is the shell's error of the command, as it comes, exactly like a failing
  `npm test` (`CliCommandError` of the real shell); nothing is published and no coverage file is
  written. No error of its own: the output of the script already names the failing tests.
- **A dry run** builds and runs the load check as before and logs `would run` with
  `script: 'test:dist'`; it does not run the script (a dry run runs no tests, `npm test` neither).
- **Not in `leyyo check`.** `check` tests the sources and needs no build; `test:dist` needs the
  build of every workspace, which a release has anyway.
- **One path.** The cascade (`leyyo-all publish`, `cluster.publish`) calls the same `publish` for
  every project, and a project's workspaces and the libraries of an Angular workspace are only
  targets of it (`publishTargets`), not paths of their own: the script is the root's, run once per
  project, whatever the kind of its packages. A `test:dist` script of a single workspace is not
  looked at.
- **This repository has the script too** (`vitest run --mode dist`), so its own releases run it.
  It was red when this was written, for the same reason as in common-mono (nothing ran it): two
  test files loaded the build and the sources of `@leyyo/cli` together, which defines the FQNs of
  its errors twice (`floors.test.ts`, `text-catalogs.test.ts`; they test parts that are not
  exported and now take everything from the sources), and two tests asked for `explain-hook.ts`
  where the build names `explain-hook.js` (cli-t786, cli-t837). Green since: 785 of 785.
- Tests: cli-t931 (after the build, before the first publish), cli-t932 (no script
  or an empty one: not run), cli-t933 (a failure publishes nothing), cli-t934 (the dry run).

## A test that "timed out" after minutes ran through a sleep of the machine (2026-12-23)

`cli-t729` (`workspaces/manifest/test/gen.test.ts`) failed in a `leyyo publish` with "Test timed
out in 30000ms" and a duration of 559811 ms. It is not sensitive to load, and nothing in the test
or in `generateTypes` was changed (the agent's finding, 2026-12-23):

- The power log of the machine (`pmset -g log`) has "Entering Sleep state due to 'Maintenance
  Sleep' ... 560 secs" at 15:01:01, 57 s after the run started at 15:00:04, on battery: the test
  was the one running when the machine slept, and Vitest's clock counted the sleep. In the same
  run `cli-t887` took 566294 ms and `cli-t906` 10360125 ms, and the run 11461 s, through further
  sleeps until 18:11.
- The test is synchronous (two ts-morph programs, no child process, no shared folder, a temp
  folder of its own) and takes about 0.2 s, 1.1 s under coverage. Beside a full coverage run of
  the repository (load average 52 on 16 cores) it took 1.1 to 1.2 s in three runs, and its worker
  keeps a flat heap over the 73 tests of the file (140 to 470 MB, no growth).
- So a higher timeout, for the file or for the test, would hide nothing and fix nothing, and none
  was added. A release that must not be cut by sleep is started with the machine on power or
  under `caffeinate -s`; `leyyo publish` does not hold a power assertion itself (a closed lid on
  battery sleeps all the same).

## The references of a manifest entry follow one rule (2026-12-23)

A manifest named a class of another package in three ways: `parent` by its bare name (about 850
entries of the built manifests: `BadRequestError`, `BrokerBase<KafkaClient, BrokerKafkaOptions>`),
the types of a route likewise, and `ManifestRelation.fqn` only when the target was in the same
package. A reader could not tell `Plain` of one package from `Plain` of another. The rule
`fields[].type` already follows through `leyyo fill` now holds for every reference
(`ManifestReference` of `workspaces/manifest/src/manifest.ts`):

| Form            | Meaning                                  | Example                                     |
| --------------- | ---------------------------------------- | ------------------------------------------- |
| `Name`          | an object of the same package            | `OrderDto`                                  |
| `file#Name`     | the same, when two classes have the name | `billing/address#Address`                   |
| `ns.Name`       | another namespace, the target has an FQN | `leyyo.core.BadRequestError`                |
| `@package/Name` | another package, the target has no FQN   | `@leyyo/sql/SqlDriverBase`, `kafkajs/Kafka` |

- **Reading.** A value with a `#` is a class by its file (2026-12-24); otherwise one with a `/` is a
  package reference; otherwise a dotted one is an FQN; otherwise a local name. `@package/Name` is not an FQN. One class reads them, `manifestRef`
  (`workspaces/manifest/src/manifest-ref.ts`: `parse`, `nameOf`, `resolve`, `isSame`, `names`,
  `callOf`); no reader tests a string itself.
- **Fields.** `parent` of an entry and of a usage (`usages[].parent`), `input` / `output` /
  `throws` of a route, `contract`, `input` of a handler, `target` of an entity relation. No new
  property: the field takes the new form. `ManifestRelation.fqn` is gone: a target of the same
  package is its name and its FQN the one of its entry, a target of another package says it
  itself. `fields[].type` and `usages[].from` are as they were.
- **Decided by proposal, 2026-12-23.** The name is the one the package exports, not the alias of
  the import (`import { A as B }` is `@package/A`); a subpath stays in the reference
  (`@leyyo/core/testing/TestStage`; the object is what follows the last `/`); a default export is
  `@package/default`.
- **Which targets have no FQN** (the built manifests of the leyyo repositories, read 2026-12-23,
  515 of them): the base classes that are no entry at all (`BaseError`, `DeveloperError`,
  `BrokerBase`, `SqlBase`), drivers (230 entries), hosts (94), DTOs without `@Fqn` (109),
  providers (43), areas (12), contracts (10) and controllers (11). `@package/Name` names each of
  them: the package and the exported name are all it needs. The kinds `host`, `area` and `type`
  are in the data and now in the comment of `ManifestEntry.kind`.
- **How the FQN of a target is found.** By the import of the name: the manifest of the package it
  comes from (`dependencyFqns`, `workspaces/manifest/src/dependency-fqns.ts`), an installed one
  from its `dist/leyyo.manifest.json`, a linked one (the same monorepo) from its sources, read
  without resolving its own references, so two packages that depend on each other end. A linked
  package is read once while its `.ts` files keep their count, newest change and size. A package
  that is not installed, has no manifest, or gives the name no FQN leaves `@package/Name`. So the
  form of a reference depends on what is installed when the manifest is built: the build of a
  package runs with its dependencies installed, and both forms name the same object for a reader
  that has the manifests (`manifestRef.resolve`).

Decisions of the agent that wrote it (2026-12-23), each open to the user:

- **The type arguments of a parent stay, after the reference.** `extends BrokerBase<KafkaClient,
Options>` is `@leyyo/broker/BrokerBase<KafkaClient, Options>`: 247 parents of the built
  manifests carry them, and the site reads the native client of a provider from them
  (`commands/manifest-catalogs.cjs`). They are written as in the source, on one line, their names
  not rewritten; `manifestRef.parse` answers them apart (`typeArguments`) and every reader looks
  at the reference alone. `usages[].parent` has none, as before.
- **What is no single class stays as it is written**, and is no reference: a call
  (`PartialType(OrderDto)`, `EntityApi(Product)`, `HttpList.type(OrderDto)`,
  `remoteContract.of(OrderApi)` as a `parent`), a type written as a string (`'unknown'`,
  `'leyyo.core.Integer'`), a member of something that is no namespace import (`Statics.Inner`).
  The names inside a call are not rewritten. `manifestRef.parse` answers `expression` for them, so
  a quoted FQN is never taken for a reference.
- **A namespace import is read through**: `kit.PageDto` of `import * as kit from '@acme/kit'` is
  the reference of `PageDto` of `@acme/kit`.
- **A module of the package itself is local**: a relative path, `#x`, `~/x`, `@/x`, and the
  package imported by its own name. A default export of the package is named by its class.
- **`input` / `output` of a GraphQL operation take the same form**: they are read by the same
  decorators as a route's. Left as written, for the user to decide: `graphqlType`, `options` of a
  command, `service`, `baseUrlConfig.section`, `fallback`, `requiresClass`, `conflicts`
  (`crud.contract` and `crud.controller` are names of the package by construction).
- **A listing shows the name of the object** (`leyyo list error`: `BadRequestError`, not
  `leyyo.core.BadRequestError`), as before; the manifest holds the reference.
- **Two classes of one name in a package** were refused by `leyyo build` until 2026-12-24;
  they build now, see "Two classes of one name in a package" below.
- **`leyyo dev` compares contracts as references** (`_isSameContract` of `dev-services.ts`): the
  remote that imports the contract from the package of the service that serves it finds that
  service; two services that each keep a copy of the contract file still match by its local name,
  whatever FQN each copy has (`leyyo generate resource` writes one per service, below its namespace;
  cli-t906 runs it end to end).

The readers that changed: `checks.ts` (an error that extends `DeveloperError` or `LateSetupError`
of `@leyyo/core`, in each form, needs no text; a class of that name of another package does),
`decorators.ts` (the inherited class decorators, by package and name: the parent of each class is
resolved in the manifest that writes it), `extract.ts` (the standard routes of an entity by
`manifestRef.callOf` of the parent, no regular expression), `gen.ts` (the handler decorators an
undecorated override inherits: the dependency class by the import, then by the reference of each
parent), `listing.ts`, `dev-services.ts`.

**Old manifests.** There is no branch for them; they are rebuilt. Until every package is
republished, a reader that meets the old manifest of an installed dependency reads a bare
`parent` of another package as a class of that dependency itself, which is not there:

- nothing throws;
- `decoratorProblems` (`leyyo doctor`): a chain that passes through such a class is unknown, so
  `requires-class` is skipped for it, as it is for a class of a library without a manifest. A
  missing class decorator there is not reported; nothing is reported wrongly;
- `leyyo extract`: an undecorated override whose handler decorator sits two packages up, behind an
  old manifest, is not seen as a handler, so its record is missing from `types.json` (not
  measured on a real package). One package up still works: the usages of the class itself are
  read by its name;
- the FQN of a target is found in an old manifest as in a new one (`entries[].fqn` did not
  change), so the manifests built now are right whatever the age of the dependencies;
- `leyyo list` shows an old `parent` as it is written; the text check reads only the package's
  own manifest, which is always fresh.

Tests: cli-t935 to cli-t940, cli-t942, cli-t943, cli-t945 to cli-t948
(`workspaces/manifest/test/manifest-ref.test.ts`), cli-t941
(`workspaces/base/test/dev-services.test.ts`), cli-t944 (`workspaces/build/test/fill.test.ts`).

### Two classes of one name in a package (2026-12-24)

The refusal of 2026-12-23 stopped ordinary applications: `src/billing/address.ts` and
`src/shipping/address.ts` each with an `Address`, a `Mapper` per area that is not even exported.
TypeScript allows it and the classes have their own `@Fqn`s; 15 topics of vs-nest-mono no
longer built. Such a package builds now, without a message. Decided by the agent that wrote it
(2026-12-24), open to the user:

- **The form is the file: `billing/address#Address`**, below `src`, without `.ts`; what is no letter,
  digit or one of `_ . - / @ ~ +` is percent-encoded. Not the FQN: drivers, hosts, DTOs and base
  classes often have none, and two classes with one FQN by mistake could not be told apart in the
  message that says so. The file is the same on every machine, is in the entry (`file`) and needs no
  `src` to be read. A `#` is in no other form.
- **Only where the name is shared.** A unique name stays bare, so a manifest without such a pair does
  not change by a byte (74 packages of seven leyyo repositories compared).
- **`sameNames` of the manifest** lists the classes a name does not tell apart, those that are no
  entry too, with their file, line and what the entry points export each as. It is missing when there
  are none. `exports` answers `@acme/kit/Address` from another package: the reference keeps what the
  importer wrote, and the reader finds the class through it. When kit exports neither, the reference
  is unclear and the same as nothing; it is never guessed.
- **`packageClasses`** (`workspaces/manifest/src/package-classes.ts`) follows a name of a file to its
  class through imports, aliases, re-exports, `export *`, default exports, `imports` of package.json
  and `paths` of the tsconfig, from the syntax alone: no type checker, for the speed of
  common-2069.
- **Fields that were left as written** (`graphqlType`, `options`, `baseUrlConfig.section`, the class of
  a `@Field`) stay so, except where the name is shared.
- **Still a problem, told with both files:** two `@Lazy()` or `@Isolated()` classes of one name and
  two entities of one name (`leyyo extract` names its exports after them), and two classes with one FQN.
  The text of the last names both files and the way out: `FQN.sub('shipping')` or
  `FQN.of('ShippingAddress')`.
- **Contracts of `leyyo dev`:** two services that keep a copy of a contract match by its name; where
  one of them has two contracts of the name, by the file of the copy as well.
- **`leyyo explain`** finds the places of a class by its FQN; a class without one whose name is shared
  gets no place rather than the place of the other.

Tests: cli-t943, cli-t986, cli-t987, cli-t988, cli-t990
(`workspaces/manifest/test/same-names.test.ts`, `manifest-ref.test.ts`), cli-t989
(`workspaces/base/test/dev-services.test.ts`), cli-t944 (`workspaces/build/test/fill.test.ts`),
cli-t786 (`workspaces/base/test/explain.test.ts`).

## The build writes two files: the manifest and its summary (2026-12-23)

`leyyo build` writes `dist/leyyo.summary.json` beside `dist/leyyo.manifest.json`, in the
same run (`writeManifest` of `@leyyo/build`), with exactly five keys: `version` (the format of the
summary, `1`), `package` (name, version), `namespace` (`prefix`, `derivedFrom`), `project` and
`manifest` (`digest`, the content id of the manifest, 2026-12-31).

- **The rule (the user's).** A running service reads only the summary at its start; the details
  of the manifest are read only when a developer asks for them. A manifest of a large package is
  hundreds of kilobytes; a service parsed all of it at every start to take two values.
- **One direction.** The summary is derived from the manifest just built
  (`manifestSummaries.of(manifest)` of `@leyyo/cli-manifest`), never the other way. The manifest
  keeps everything as before, these keys and `fqnPrefix` too; the tools read the manifest only.
- **Exactly the manifest's values.** A key the manifest lacks (`namespace` of a package without
  one, `project` outside a group) is missing in the summary as well, never `null` or `""`.
  `fqnPrefix` is not repeated: it equals `namespace.prefix` whenever there is a namespace, and it
  was read at the start only as the fallback for manifests older than `namespace`.
- **No compatibility branch.** Nothing for packages built before this; they are rebuilt.
- **Kept in step.** `leyyo doctor` reports a built manifest without its summary or with one that
  differs (rule `cli.3.5`, fix: the build); `leyyo publish` stops on it after its build
  (`leyyo.cli.publish.summary-stale`), in a dry run too. Both ask
  `manifestSummaries.problemOf(dir)`, which compares the values, not the layout of the file. A
  package that is not built is not judged.
- **Decisions of the agent that wrote it.** The build got no `--check` mode: it had none for the
  manifest (it always writes), so the comparison lives in `manifestSummaries` and in the two
  commands above. The doctor finding is not fixable by `--fix`: the doctor never builds. The
  publish check is a step of its own after `loadCheck`, since `loadCheck` imports code and this
  reads two files.
- **Open, in `@leyyo/core` (not done here).** `namespaceTool.lockOf` and `readProject` still read
  `dist/leyyo.manifest.json`; they move to `dist/leyyo.summary.json` once this build is published.

## A broken file of a dependency (2026-12-24, todo common-2069)

`dependencyManifests` threw on a manifest that is no JSON, and `doctor`, `list --deps`, `gen` and
`fill` failed with it. Every JSON file read from a dependency (its `package.json`, its
`leyyo.manifest.json`, its `types.json`) now goes through `dependencyFile` of
`@leyyo/cli-manifest`:

- **Skipped and told.** A missing file is silent, as before. A file that is no JSON, cannot be read
  or is JSON and no manifest (no package name, no `entries`) is left out and noted for whoever
  opened `dependencyFile.collect()`, with the package, the line and the column.
- **In doctor** it is a finding of its own, `leyyo.cli.unreadable`; every other check runs.
- **In every other command** it is one warning per file after the command. Decided by proposal
  (2026-12-24): a listing without a package must say so.
- **A warning, not an error, never fixed by `--fix`.** Decided by proposal (2026-12-24): the file
  is not the project's, and the fix is an install or a build.
- **It was quieter elsewhere, not better.** One broken `package.json` of a dependency silently took
  every contributed command away (`contributionsOf` caught the error of the whole loop), and
  `leyyo info` left the package out without a word.
- **The project's own `package.json` stays an error**, of the root or of a workspace. It was a bare
  `SyntaxError` without the file, "no package.json" in doctor, and nothing at all in `leyyo info`;
  it is `leyyo.cli.project.broken-json` now, with the file, line and column (`ownPackage`), and a
  problem under `mon` in doctor.
- Node.js names no position for some mistakes and quotes the text instead; the position is then
  looked up by that quote, and is the end of the file for a cut one.
- Tests: cli-t982, cli-t983.

## The run time of doctor (2026-12-24, todo common-2069)

A profile (`node --cpu-prof`) of `leyyo doctor` on this repo (9 workspaces) named three costs:

| Cost                                                                                     | Share                           |
| ---------------------------------------------------------------------------------------- | ------------------------------- |
| the type checker, started by `isExported()` of ts-morph to ask what a file exports       | 41%                             |
| waiting for ESLint in its own process, after the checks                                  | 31%                             |
| the manifest of one package read again by each check (extract, fill, field review, deps) | in the first and in the parsing |

Each cut against the build before it, three runs of each by turns, wall time in seconds. The
machine was under other work; the load average stands beside each. This repo, unless said:

| Cut                                                                                      | Before             | After           | Load     |
| ---------------------------------------------------------------------------------------- | ------------------ | --------------- | -------- |
| 1. exports read from the syntax (`exportedNode`), no type checker                        | 16.3 / 16.5 / 15.9 | 7.7 / 8.2 / 8.2 | 35 to 11 |
| 2. one reading per run (`packageReading`), ESLint without type information               | 8.2 / 7.5 / 7.6    | 3.9 / 3.9 / 3.9 | 20 to 9  |
| 3. ESLint beside the checks, not after them                                              | 3.9 / 4.4 / 3.9    | 2.4 / 3.0 / 2.5 | 26 to 36 |
| 4. relative imports followed by path before the type checker is asked                    | 2.7 / 2.2 / 2.2    | 3.3 / 2.0 / 1.9 | 27 to 35 |
| 5. syntax trees shared by the single-file checks, the compile cache of Node.js           | 2.0 / 2.0 / 2.0    | 1.8 / 1.9 / 1.8 | 19 to 23 |
| 6. the declaration of a generic found by path (on `vs-nest-mono`, a far larger monorepo) | 11.7 / 11.1 / 11.1 | 6.3 / 6.2 / 6.3 | 8        |

Before all cuts and after them, by turns (load average 4 to 8, wall / CPU seconds):

| Project                                                          | Before                        | After                                  | Runs  |
| ---------------------------------------------------------------- | ----------------------------- | -------------------------------------- | ----- |
| this repo                                                        | 15.5 / 15.3 / 15.3 (CPU 21.7) | 2.8 (cold cache) / 1.7 / 1.7 (CPU 4.3) | 3 + 3 |
| one application (`crud/leyyo` of `vs-nest-mono`, standing alone) | 1.6 / 1.5 / 1.5 (CPU 2.3)     | 0.8 / 0.8 / 0.8 (CPU 1.5)              | 3 + 3 |
| the whole `vs-nest-mono`                                         | 95 (CPU 114), 2.5 GB          | 6.3 / 6.4 / 6.1 (CPU 11.5), 0.9 GB     | 1 + 3 |

The findings are the same: the output of `doctor`, `gen --check`, `fill --dry-run` and
`list all --deps --json` was compared before and after on ten projects (this repo, the application,
`rentals-app` of the site, rule-, http-, entity-, server-, common- and sql-mono,
`vs-nest-mono`), without a difference.

- **Decided by proposal (2026-12-24):**
  - ESLint runs without type information (`projectService: false`) unless a rule doctor asks for
    says `requiresTypeChecking`; none does today.
  - With `--fix` ESLint still runs after the checks: both write files.
  - The parsed files of one package at a time are kept (`packageReading.keep`), not of all: the
    memory of a run on a large monorepo stays that of its largest package.
  - The bins turn on the compile cache of Node.js (`module.enableCompileCache()`), in the CLI's
    own folder (`~/.cache/leyyo/node-compile-cache`), which `leyyo cache` trims;
    `NODE_DISABLE_COMPILE_CACHE=1` turns it off. `leyyo help` went from 0.31 to 0.20 s.
  - ts-morph is not loaded lazily. It costs 41 to 50 ms with the compile cache, and about 30
    static imports would have to change for it.
- **The floor.** ESLint alone takes 1.6 s on this repo, nearly all of it loading the project's own
  ESLint config and TypeScript. The checks run beside it, so doctor cannot end before it. In an
  application half of the 0.8 s is the records of `types.json`, which need the types of the
  packages it uses, so one TypeScript program.
- Tests: cli-t984 (the syntax answers as the type checker does), cli-t985 (what is shared, and
  that nothing is kept).

## The generator without the type checker (2026-12-29, nvl-1062, nvl-1057)

A profile of `leyyo extract` on the application of `vs-nest-mono` `workspaces/build-cost` with 200
areas (1,805 files) named three costs that grow with the project and say nothing new:

- **The type checker.** One question to it builds a program that reads the types of every
  dependency, and each save built it again. `declaredNames` answers from the text: the own file, a
  relative import, the declaration files of a package through its re-exports, default exports. It
  asks the type checker only for what the text does not say: a name inside a function, a global
  outside a short list, a base class made by a call, the values of a literal type.
- **The same walk by many steps.** `fileIndex` keeps the imports and the nodes of a kind for as
  long as the text of a file stays, by its syntax tree; in the dev loop that is from save to save.
- **A list made again per class.** The names of the endpoint decorators of every dependency were
  collected for each class; now once per run.

| Generator, median, load of an ordinary desk | Before   | After    |
| ------------------------------------------- | -------- | -------- |
| 200 areas, `leyyo extract --check`          | 2,143 ms | 1,429 ms |
| 200 areas, one save in the watch            | 965 ms   | 510 ms   |
| 32 areas, one save in the watch             | 164 ms   | 85 ms    |
| 32 areas, the first run of the watch        | 742 ms   | 225 ms   |

`leyyo build` itself went only from 2.45 to 2.4 s there: the compiler runs beside the extraction and
is the longer one now (2.08 s alone).

- **The same answers.** The files, problems and warnings of the extraction were compared before and
  after for the 679 packages of all repositories, without a difference.
- **An override of a dependency's handler** now takes its decorators from the manifest also when the
  declaration files of that package are installed; the type checker found the class there, which has
  no decorators, and stopped.
- Tests: cli-t1189 to cli-t1193.

## The lists of the READMEs, 2026-12-24

About 120 package READMEs in 15 repositories hold a block between `<!-- lists:start -->` and
`<!-- lists:end -->` (environment keys, errors, developer error codes, literals). A generator that
is lost wrote it once; kept by hand since, 96 of them were stale (common todo `[broker-11]`).

- **Decided by proposal (2026-12-24):**
  - The command is `leyyo-build lists`, not a `leyyo` command: it writes what the build of a
    package already knows, as `manifest`, `llms.md` and `sbom` do, and `@leyyo/build` is in every
    repository that has such a README. It is named after the marker.
  - No second extractor. The manifest got what it lacked (`aliases`, `isOnDemand`, `fallback` of
    `@Config`), `configSections` of `@leyyo/cli-manifest` follows a section through its bases, and
    `packageReference` finds the developer errors made through a helper, for `llms.md` too.
  - The manifest itself still holds only the fields a class declares: the inherited ones depend on
    the installed version of another package, and a manifest is made once and published.
  - The fields of a class a method makes, and the aliases in manifests older than this, are read
    from the code of the installed package (`FieldSource`), never by loading it.
  - Texts of a person inside the block are kept, not moved and not refused: they are common
    (whole sections as "Notifications", paragraphs on `BrokerConfig`). In the long run they belong
    below the end marker.
  - One form for all: `secret` in the Secret column, defaults in backticks, `Type | List | Values`
    for literals; the errors have a Status column, which no block had.
  - Developer warnings are not listed.
- **Verified** against the core at run time: for the 139 config sections (1395 keys) of those
  repositories the keys, their order, secrets, aliases and defaults were the same as
  `fieldsOf` and the marks of the built classes give.
- Tests: cli-t991, cli-t992, cli-t993, cli-t994, cli-t995.

## Flags, the registry, a cascade that stops, the converter (2026-12-25)

- **An unknown flag is an error.** Each command names its flags (`Command.flags`); ignoring one made
  `publish --dryrun` a real publish.
- **The scope's registry is given with `--registry`** (`registryArgs`): npm lets `@scope:registry`
  of an `.npmrc` win over `--registry` for a scoped package.
- **A cascade is finished from the versions, not from memory.** `readState` compares the ranges of
  every released project with the released versions, so the second run of a publish that stopped
  halfway raises what the first one left. A project whose install or check fails gets its files
  back; left behind, they stopped the next run as changes nobody staged.
- **Windows is refused, not emulated.** `npm` would need a shell there, with commit messages in its
  arguments to escape, and a process group cannot be signalled.
- **The converter leaves what it cannot prove.** A guard is only converted when its answer has a
  boolean type and it reads parts of the request that `CALL_REQUEST` has. Classes of one name in
  several files are judged each on its own; when they become different things, the places that use
  the name stay as they are, each a `manual` item (2026-12-25, cli-t1032). The entry point is walked
  from the statements of the file, not only from the body of `bootstrap`.
- Tests: cli-t1004 to cli-t1015.

## The banner's font is bundled, figlet is not installed (2026-12-26, nvl-1063)

Decided by proposal, by the session that works the nvl items, not by the user yet.

- `figlet` was a dependency of `@leyyo/cli`, so every application made by `leyyo new` installed
  it through `@leyyo/cli-runner`: 21 MB of its 23 MB of fonts (330, as `.flf` files and again as
  modules), where the banner uses one, Terrace (19 KB), and only in a monorepo. It was most of
  the gap of the development install against NestJS (164.5 against 140.3 MB on 2026-11-28; 205
  against 178 MB on 2026-12-26).
- `src/local/banner-font.ts` imports figlet and `figlet/importable-fonts/Terrace.js` and parses
  the font; after tsc, the `build` script of the package bundles that module with the esbuild command
  over its own output (no script file: a leyyo project has no `commands/` folder, cli.1.1), so `dist/local/banner-font.js` (64 KB) holds the engine and the one font, and
  `figlet` is a development dependency. Tests run on the sources, with figlet installed; the
  bundle is the same code.
- Not taken: figlet as an optional peer (the global `@leyyo/cli-runner` would have had no
  banner), and a renderer of its own (the smushing rules of FIGlet for one font).

## The banner's font follows the npm scope (the user, 2026-12-27)

- `@leyyo` packages have their banner in Colossal, `@zebu-day` packages in ANSI Shadow,
  `@kudu-fly` packages in Banner3; any other package gets Colossal. The map is `BANNER_FONTS` in `src/local/files.ts`; there is no font option
  in package.json. Terrace, the only font until then, is no longer bundled.
- Everything else of the banner stays: 80 columns, the split at dashes, `readmeBanner.text`.
- Test: cli-t1084.

## The files of leyyo stand in `src/leyyo/` (2026-12-27)

Decided by the user: the namespace, the attach and the generated sources of a package stand in one
folder (leyyo `fil.2`). Every package has moved since.

- **One place for the paths.** `projectLayout` of `@leyyo/cli-manifest/names`; the engine, the ESLint
  plugin, the editor plugin and `leyyo-build` ask it. The names in `gen/` are plain (`lazy.ts`,
  `models.ts`), so a module is recognized by its path below `src`, never by its base name: an
  import is resolved to a file first.
- **The old places are read by nothing** (cli-1085, 2026-12-29; until then a package without the
  folder kept them). They are known in one method only, `projectLayout.leftovers`, so that a project
  that updates late hears where its files go: an error of `leyyo doctor` (`leyyo.cli.layout`) for
  every file at an old place, also without `src/leyyo/`. `leyyo codemod layout` stays as its fix.
- **An old file counts by what it calls**: `src/namespace.ts` by `defineNamespace(`, `src/guard.ts`
  by `packageGuard.register(`. An application may have an interface or a guard of its own there.
- **The templates attach in one class.** `src/leyyo/attach.ts` replaces `src/app-setup.service.ts`,
  `src/store.ts`, `src/timing.ts` and `src/broker.ts`; `src/main.ts` (`src/handler.ts` of
  `serverless`) calls `attach.apply()`. The tests of a template attach what they need themselves,
  since applying the attach would open the HTTP server too.
- **`convert nest` writes the namespace there too**, but no attach: it keeps the server where it
  puts it today.
- **The guard stands there too** (the user, the same day): `src/leyyo/guard.ts`, imported by the
  index as `./leyyo/guard.ts`. It needs the core whose `guardFolder` takes the folder above
  `leyyo/` as the package's (common-t2280 to common-t2282); an older core looks for the texts in
  `src/leyyo/assets`.
- **Every new workspace has its own namespace** (the user, the same day), a driver too: the prefix
  of the monorepo and the role, `leyyo.legacy.ftp` for `@leyyo/legacy-ftp`, as its config token has
  it. It is written, not derived: the package name alone gives `leyyo.legacyftp`. The types
  package has neither file, as it does not depend on the core. The root's `knip.json` of
  `leyyo new --mono` leaves the namespace file out of the unused files, until the first class
  uses it.
- Tests: cli-t1066 to cli-t1075.

## One place per job (cli-1087, 2026-12-28)

The question was why the commands disagree about the same package. Every command of `cli`, `build`,
`cli-manifest`, `cli-eslint`, `cli-ts`, `create` and `cli-runner` was read for jobs done in more
than one place, and the copies were compared on sample packages. The copy that stayed is named in
the last column; the others are deleted.

| Job                                         | Places                                                      | Did they differ for one package?                                                                                                | Now                                                          |
| ------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| finding the workspaces                      | 6 (`doctor`, `list`, `gen`, `bump`, `clear-dist`, `minify`) | yes: with `packages/*` `gen --check` passed without looking, `list` was empty, `clear-dist` left every `dist`; `bump` was right | `projectWorkspaces`                                          |
| choosing the packages of a command (`-w`)   | 4                                                           | yes: `-w @acme/orders` was refused by `list` and `gen`, taken by `bump` and `start`; `-w` inside another workspace was ignored  | `selectedPackages`                                           |
| the steps of a build                        | 516 build scripts, `doctor`, 3 templates                    | yes: with and without the extraction, with and without the manifest                                                             | `packageBuild`, run by `leyyo build`                         |
| extract, its check, the check of `doctor`   | 3                                                           | yes: `doctor` said nothing of a library's old `types.json` that `gen --check` refused                                           | `packageExtract`                                             |
| what an application is, what a component is | 7 keyword lists                                             | yes: a package without a type keyword was an application for `doctor` and `start`, a library for `gen`                          | `packageTypes`                                               |
| comparing versions, exact pins              | 3                                                           | yes: `update` and `bump` wrote `^1.2.3` over the exact pin `1.2.3`                                                              | `semver` (cli-t1102)                                         |
| reading package.json and other JSON         | 11                                                          | hardly: a broken file ended in another message                                                                                  | `packageJson`, `jsonFile`                                    |
| the folder of an installed package          | 6 walks over `node_modules`                                 | no                                                                                                                              | `installedDir`, `linkedDir`                                  |
| running the Prettier of the project         | 3                                                           | no                                                                                                                              | `projectPrettier`                                            |
| clearing `dist` and `node_modules`          | 3                                                           | yes: one downloaded rimraf at each run                                                                                          | `clean`                                                      |
| the text of the commit hook                 | 3 (`guard install`, `doctor`, the shared files)             | no, but each change had to be made three times                                                                                  | `projectFiles.hook`                                          |
| asking a registry (`npm view`)              | 8                                                           | yes: `reset` read "no answer" as "not published", `publish` as an error                                                         | `registryView`; `reset` warns when a registry did not answer |
| the help                                    | 2 (`leyyo help`, `leyyo --help`)                            | yes: two lists, one with log prefixes                                                                                           | `helpTool`                                                   |

Looked at and left apart, since each answers another question:

- The entry points of a package are read three times: `package-classes` wants the source behind
  each import path (patterns too), `reference` the declaration file whose text is documented, `lazy`
  the files a process starts from (`bin` too, never `types`).
- The source files of a package: `doctor` reads texts and leaves generated files out, ESLint asks
  of one file, `cli-ts` follows imports.
- `sbom` reads the package.json of foreign packages, where a broken one is skipped.

Two suspicions were wrong: a broken package.json is told alike by nearly every command, and
`generate` without a kind did list the kinds already.

The known problems and their causes:

- `gen` crashed on `@leyyo/doc-types`: an inline object type under the quoted key `'multi-file'` got a
  path that is no FQN. The hook that records inline types reported it, but the field still got the
  path as its type, and reading the type failed. The field is left out now, with the problem
  (cli-t1107).
- `gen --check` warned of the download routes of `@leyyo/server-testing`: the core lets an interceptor
  with the tag `answers-result` (`@Download`) go without an `@Output`, and the generator did not
  know it. The manifest records it (`answersResult`); inside server-mono the check passes at
  once, as a linked package is read from its sources; elsewhere it needs an `@leyyo/server` built
  with this version (cli-t1108).
- `doctor` warned after a build that passed: two readings of "is this package extracted".
- Pins became caret ranges: two readings of a range.

### The shape of a command

Decided by proposal (2026-12-28), not the user's word; reversible:

- **Target.** `-w <workspace>` (name, folder or package name); without it the package of the current
  folder, at a monorepo root every workspace. `build`, `extract` and `sync` pass over the Angular
  workspaces there (`x-ng-app`, `x-ng-component`: the Angular CLI builds them) and refuse one asked
  for by name (`leyyo.cli.project.angular`). No command takes a folder. `bump`, `commit`, `reset`,
  `publish`, `doctor`, `update` and `info` are about the repository; `leyyo new` makes a folder.
- **No argument.** A command that needs a name lists the names (`generate`, `list`, `codemod`,
  `run`); one that needs none works on the target.
- **`--dry-run`** shows and writes nothing: every command that writes files of the project. The git
  commands (`stage`, `unstage`, `commit`, `reset`) have none; git shows the same.
- **`--check`** writes nothing and fails while something is out of date: what derives committed files.
- **`--json`** gives the answer to a tool: the commands that only show something. They change
  nothing without a flag (`doctor --fix`, `caches --apply`).
- **Exit codes.** 0, or 1 with one error that has a hint and a fix. What is shown goes to stdout
  as it is for `list`, `explain`, `help`, `id` and `--json`, else as log lines.

| Command                     | Target                        | Without an argument                  | `--dry-run` | `--check`      | `--json`  |
| --------------------------- | ----------------------------- | ------------------------------------ | ----------- | -------------- | --------- |
| `new`                       | a new folder                  | asks for a name (error)              | added       |                |           |
| `generate`                  | `-w`                          | lists the kinds                      | yes         |                |           |
| `convert`                   | `-w` (was a folder)           | lists the conversions (error)        | yes         | yes            | yes       |
| `dev`, `start`              | `-w`                          | the application here                 | `dev`       |                |           |
| `build`                     | `-w`, all                     | builds                               |             | yes (on in CI) |           |
| `extract`, `fill`           | `-w`, all                     | writes                               | yes         | yes            |           |
| `proto`                     | `-w` (was the current folder) | generates                            | added       | added          |           |
| `run`, `migrate`, `seed`    | `-w`                          | lists the tasks; `sql`               | passed on   | passed on      | passed on |
| `explain`                   | `-w`                          | error with examples                  |             |                | yes       |
| `sync <kind>`               | `-w`, all                     | the kinds                            | yes         | yes            |           |
| `list`                      | `-w`, all                     | the kinds with counts (was an error) |             |                | yes       |
| `doctor`                    | repository                    | checks                               |             | is one         | added     |
| `codemod`                   | `-w`, all                     | lists the codemods                   | yes         | added          |           |
| `add`                       | `-w`                          | error                                | added       |                |           |
| `update`                    | repository                    | raises                               | yes         |                |           |
| `info`, `status`, `version` | repository                    | shows                                |             |                | added     |
| `search`                    | registry                      | error                                |             |                | yes       |
| `bump`                      | `-w`, changed                 | build number                         | added       |                |           |
| `publish`                   | repository                    | publishes                            | yes         |                |           |
| `editor`                    | repository                    | writes                               | added       |                |           |
| `clean`                     | repository                    | deletes `dist`                       | yes         |                |           |
| `caches`                    | machine                       | shows; `--apply` deletes             |             |                |           |

More decisions taken by proposal the same day:

- **`leyyo build` extracts only where files are kept**: in every application, in a library once it has
  one generated file. `leyyo extract` itself writes in every package it is given.
- **A build in CI** (`CI` is set) writes no committed file and fails on an old one: generated files,
  the namespace lock, the ledgers.
- **A failed build leaves the last `dist`**, also after a type error: the last build waits in
  `.leyyo-dist` while the next one runs. The compiler and the extraction run at the same time
  (nvl-1062); the compiler starts again only when the extraction wrote a module below `src`.
- **`--fix` of `doctor` keeps the extra steps** of a build script after `leyyo build`; an
  application's own build is its own, only the chain written out is a warning.
- **`leyyo-build manifest` stays** for the repositories that have not moved to `leyyo build`.
- **The serverless template minifies** (`leyyo build --minify`): a function is loaded at every cold
  start. No other template does.
- **`topic` beside `event`**: a row per topic with both sides, against a row per handler.
  `collection` are the names in the repositories, `table` those the migrations create; a table
  made by a code step is not seen.
- **Short names only for `leyyo`**, not for `leyyo-all`.
- **Test numbers and banners are leyyo's own.** `leyyo new` and `leyyo generate` write plain test
  names outside `@leyyo/*`, unless the repository numbers its tests already; the shared ESLint
  config asks for numbers only in a `@leyyo/*` project. `new --mono` still writes the banners
  (`--no-banner`).
- **`.gitignore` counts for ESLint too** (`includeIgnoreFile` of `eslint/config`, in ESLint since
  10.13 at the latest): `_backup/` was linted. Prettier and knip read `.gitignore` themselves, and
  the checks of the shared files look only at the files they name.
- **`--minify` keeps the name of a decorated class** (cli-t1122): TypeScript compiles it to
  `var Order = class { ... }`, whose name terser dropped, so the built serverless template stopped at
  `@Fqn`. The older `leyyo minify` had the same fault. The name is written into the class first.

## What a package defines, on a server: `leyyo sync` (cli-1088, 2026-12-28)

Decided by proposal (2026-12-28), not the user's word; reversible. `leyyo sync <kind>` registers what
the built package defines with a server: once per release, in the pipeline, after `publish`. The hub
says at run time what a service uses now and brings changes down; `sync` changes no running service.

### The contract

It names no product: a server that answers these two routes takes part.

| Call                               | Does                                                    |
| ---------------------------------- | ------------------------------------------------------- |
| `GET /leyyo/sync/{kind}/{package}` | what the server holds of the package; changes nothing   |
| `PUT /leyyo/sync/{kind}/{package}` | registers all definitions of one version of the package |

`{kind}` is a word of `leyyo list` (`i18n`, `config`, `secret`, `enum`, `error`, `schema`), `{package}` the package name, URL-encoded
(`%40acme%2Forders`).

```ts
// The body of PUT.
interface SyncRequest {
  format: 1;
  version: string; // of the package, semver
  definitions: { name: string; definition: object }[]; // every one, sorted by name
}

// The answer of GET, and of PUT: the state after it.
interface SyncState {
  version: string | null; // the highest version registered; null for a package never registered
  definitions: { name: string; definition: object; isUnused: boolean }[];
}
```

`name` is unique in the kind and the package. The definitions of the kinds:

| Kind     | `name`            | `definition`                                                                                           |
| -------- | ----------------- | ------------------------------------------------------------------------------------------------------ |
| `config` | `{class}#{field}` | `section`, `field`, `env`, `aliases`, `type`, `isRequired`, `hasDefault`, `default`, `isDefaultHidden` |
| `secret` | `{class}#{field}` | `section`, `field`, `env`, `aliases`, `type`, `isRequired`                                             |
| `i18n`   | `{catalog}/{key}` | `catalog`, `type`, `key`, `source` (`{ language, text }`)                                              |
| `enum`   | the FQN           | `kind` (`literal`, `enum`), `values`                                                                   |
| `error`  | the FQN           | `status`, `message`, `params`, `extends`                                                               |
| `schema` | the FQN           | `kind` (`dto`, `entity`), `schema` (JSON Schema 2020-12)                                               |

`{class}` is the FQN of the config class. `section` and `field` are the names of the schema the config area of the hub declares (the path of
the section, its FQN without one), so a server joins the two. A field is one definition, so one field
that goes is one that is marked.

`source` of a text is the one the code has in English, the language the others are translated from;
a key without one has none. It is told, never written into the catalog: a server that sees another
source than it held knows that the translations are outdated, and what a person entered stays. A
definition that had no `source` before (an older CLI sent it) says nothing of a change.

**A server built with leyyo** extends `SyncApi` of `@leyyo/cli-sync/api`; a route of its own under
`/leyyo/` is refused. The package has the types, the errors and `manifestDigest` too, and depends on
nothing of the CLI. Its routes read a body up to 16 MiB, whatever the limit of the server.

- **Auth.** `Authorization: Bearer <token>`, `https` only; plain `http` to this machine alone. 401 and
  403 for a missing or a refused token.
- **What was entered wins.** `PUT` writes definitions only: a value set on the server or a text a
  translator corrected stays, also when the default changes. A server may send more fields beside
  `definition`; the CLI neither reads nor prints them.
- **Unused.** A definition the server has and a `PUT` of the same or a higher version has not is
  marked `isUnused: true`, never deleted, with its value: an older version of the service may still run.
  It is taken back into use by the next version that has it.
- **An older version** (a fix of `1.2` after `1.3`) only adds the definitions the server lacks; it
  changes none, marks none and leaves `version`. The order of releases is semver's.
- **Idempotent.** The same `PUT` twice gives the same state, so a failed step is run again. The server
  applies a `PUT` as a whole or not at all, and decides on its own state, so two pipelines at once
  end right in either order.
- **`definition` is opaque**: the server keeps it as it came and answers it so. A newer CLI may add
  fields to it without a change of the server.
- **An unknown kind** is a 404, and only that: a package never registered is a 200 with `version: null`.
  So an older server refuses what it does not know, and `sync --all` leaves that kind out with a line.
  An unknown `format` is a 400 or 422.

### The manifests, on a server (2026-12-31)

`leyyo sync manifest` publishes the manifests themselves, for a catalog of what the projects define,
libraries that never run included. The routes above hold the last state of a package; a catalog needs
each version for good, so it is a contract of its own (`ManifestPublication` and
`ManifestPublicationResult` of `@leyyo/cli-sync`; a leyyo server extends `ManifestApi` of its `/api`):

`PUT /leyyo/manifest/{package}/{version}` with `{ format: 1, project?, package, version, digest, source:
{ repository?, directory?, commit }, generator, manifest, dependencies? }`

| Case                                          | Status    | `outcome`  |
| --------------------------------------------- | --------- | ---------- |
| the version is new                            | 201       | `created`  |
| the version with this digest                  | 200       | `same`     |
| the version with another digest               | 409       | `conflict` |
| no token, an unknown one / not of the package | 401 / 403 |            |
| the digest is not of the content              | 422       |            |

- **The publication** is the package, its version and the digest. The commit is no part of it: an
  unchanged library is sent again with every release and answers `same`.
- **The digest** is the SHA-256 of the manifest as canonical JSON (RFC 8785, `manifestDigest`); the
  server computes it itself. A 200 or 201 says that the manifest is stored.
- **A conflict** keeps the first one. The others go on and the command fails at the end; the way out is
  a new version. A newer Leyyo may read the same sources differently, so an unchanged version may
  conflict after an upgrade; `generator` tells that case.
- **The dependencies are a snapshot of their own**: `dependencies: { digest, scope, source, sbom }`, the
  CycloneDX document of `packageSbom`, read from the lockfile as the command runs. The lockfile may
  change while the manifest stays, so a server keeps several for one publication, each once, and
  answers `dependencies: created | same`. A missing one means unknown, never none. A server that
  answers nothing of them keeps none; the command says `not-kept` and does not fail.
- **The digest of a snapshot** leaves out `metadata.tools` (`manifestDigest.ofSbom`): the version of the
  tool would make a new snapshot of every upgrade.
- **What a snapshot does not say**: where a package is installed (two copies of one version are one
  component), which optional package a platform left out, and the package's own peers, which its
  application installs and names.
- **The same digest everywhere**: `workspaces/sync/test/fixtures/digest-vectors.json` holds values with
  their canonical JSON and digest, made by another implementation; a server tests itself with them.
- **The areas of the hub** are entries of the manifest (kind `hub-area`): `hub.channels` with the
  name, `direction` (`upstream`, `downstream`, `request`) and the `mode` of a downstream one, read from
  the `HubArea` literals and the reports the package signs. A name made at run time stays as written
  (`unread`). Whether an area is on and over what it goes (HTTP, a broker) is not in it: the
  application says that with `hub.use(...)`, and it differs per environment.
- **Its own command**, not part of `--all`: a catalog is often another server with another token, and a
  package or a lockfile with an open change is refused, as the commit would not hold what the manifest says.
- **The environment** is not in it: one build goes to several. A running service names its manifest by
  the digest (`service.declared`, `docs/hooks.md` of leyyo/common-mono, section 13).
- **No secret.** A manifest leaves the machine with the package too, so the build writes
  `isInitialHidden` in the place of the default of a secret, or of one that looks like a credential
  (`fieldDefaults.hide`).

**The texts of `i18n`** go over the contract that exists, `/leyyo/i18n/catalogs/:name` of `@leyyo/i18n`:
the catalog is read, the texts it lacks are added, and it is written back at the version it was read at. Nothing in that contract
says that a key is no longer used; the route above does. A text server without it (404) still
gets the texts, with a line that it marks nothing.

### Decisions

- **The address** is `--url`, else `LEYYO_SYNC_URL`, else `leyyo.sync` of the root package.json, one per
  run. Servers of their own per kind are a run each, as each has its token.
- **One token**, `LEYYO_SYNC_TOKEN`, in the environment only; without one the calls go without
  a token, which a server on this machine may take.
- **It reads `dist`**: the manifest and the texts of the build. Without one, or with one that differs
  from the sources, nothing is sent (`leyyo.cli.sync.not-built`, `leyyo.cli.sync.stale`). The definitions
  are compared, not file times, which a checkout or a cache of the pipeline changes. All packages
  are read before the first call.
- **A secret** is sent by its definition only; that it has a default is not said either.
- **A default is sent only when it is a plain value** (a text, a number, a boolean, a list or an object
  of them). One whose field or value looks like a credential is not sent: `isDefaultHidden`, with a
  warning that names the field and `@Secret()`.
- **`texts` is gone.** The catalog files of `texts export` are written by
  `leyyo sync i18n --out texts --languages en,tr`, which calls no server: the same reading, another
  target. `texts send` of files has no successor: a translated text belongs in `src/assets/i18n` or is typed on the server.
- **`--dry-run` and `--check` read the server** and write nothing. The output names definitions and the
  parts that differ, never a value.
- **A package that never defined any of a kind** is not registered with an empty list.
- **A kind of the CLI is one entry** of `KINDS` in `sync-kinds.ts`: its name, a line of help and how its
  definitions are read. It reads the manifest only; a kind that loads code comes with a package.
- **What packages bring** (the user, 2026-12-28; cli-1143, the leyyo rule `cli.4`): the contract is
  `cli-contract.ts` of `@leyyo/cli-manifest`, its reading and running `contributions.ts`.
  - The entry is a script with a request file, not a module the CLI imports: it runs on the
    project's own packages, and what the project's code prints cannot mix with its result.
  - A kind is declared by its word with its parts below, since one package may bring the same word to several
    commands. A word has one owner. `leyyo list schema` is the CLI's reading of the same classes.
  - Only `sync` takes parts yet. Another command opens when a package needs it: a part gets its interface
    beside `CliSyncDeclaration`.
- **No word of a command is plural** (the user, 2026-12-28): `leyyo list error`, `leyyo sync enum`, `leyyo cache`. The
  internal steps of the build (`assets`) keep their names.
- **`enum`, `error` and `schema`** (2026-12-28) hold what is exported and has an FQN; without one
  there is no name a server could keep it by.
  - `enum` takes the literals too, unlike `leyyo list enum`: both are the values a field may have,
    and `i18n` treats them the same. `kind` tells them apart.
  - `error`: the status is the error's own or that of its nearest base, also one of a dependency.
    One that holds others (`MultipleError`) has none; one whose base is not in reach has none
    either, with a warning. `extends` is the FQN of the base.
  - `schema` comes with the project's own `@leyyo/doc` (`leyyo.cli.kinds`), in a process of its own
    (the leyyo rule `prd.4.2`), not from the manifest: the manifest has the names of the types, and
    what a type, a validator or a pipe allows is code. A schema guessed from names would say less
    than the documents of the same service. It has the fields of both sides (`readOnly`,
    `writeOnly`) and stands alone (`$defs`). Without `@leyyo/doc` the kind is an error when it was
    named, and left out with a warning under `--all`; that is never an empty list, which would mark
    every schema unused. A server that does not know the kind is found out before that process runs.
  - A default or an example of a `writeOnly` field, or of one named like a credential, is not sent,
    nor a default that looks like one (the rules of the config defaults).
- **A catalog is written at the version it was read at** (i18n-151): the `ETag` of the `GET` goes into
  `If-Match`, a new catalog into `If-None-Match: *`. On a 412 the catalog is read and merged again, up
  to 5 times (`leyyo.cli.sync.busy`). A server without a strong `ETag` is refused
  (`leyyo.cli.sync.no-version`), as a text could be lost without a word.
- **Left open**: settings (`@Settings`)
  are not registered. A package registers what it defines itself, not its dependencies' sections.

## Lint in parts, 2026-12-28

`eslint .` with type information keeps the program of every workspace in one heap; sms-mono (71
workspaces) ended at the 8 GB of its `lint` script. Decided by the user: `leyyo-build lint` in every
repository.

- A larger heap only moves the limit, and a CI machine does not have it. Four parts of 18
  workspaces took 2.4 GB and 13 s side by side, where one process ended after 47 s.
- ESLint's own `--concurrency` does not help: it deals out files, not workspaces, so each worker
  opens the programs of most workspaces again.
- It is a `leyyo-build` command, as `files` and `lists` of the same `check` are, and `cli-mono`
  itself keeps `eslint .`: its bin runs from `dist`, which a clean checkout does not have.
- Tests: cli-t1149 to cli-t1152.

## Names written as strings, checked by lint rules (2026-12-29)

cli-1166, cli-1168 and the check of i18n-154: a rename or a typing mistake in a string that no
compiler follows. Four rules of `@leyyo/cli-eslint`.

- **Lint, not the editor plugin.** `@leyyo/cli-ts` renames such strings already, but only in an
  editor that loads it. A rule says it in every editor, in `npm run lint` and in CI, and its fix
  needs no plugin.
- **Only what the files of the package say.** The rules follow relative imports and named
  re-exports, and stay silent where the answer is elsewhere: a class or a base class of another
  package, a path from the config, a computed key. A finding at `error` must be a real one.
- **`leyyo/type-name`** has a fix only when the TypeScript type beside the string names exactly one
  class with an FQN that the string does not have. A guess by similar letters would write a wrong
  type that compiles.
- **`leyyo/route-param`** renames the parameter in the path, not the field: the field is what the
  developer just renamed, and a call sends the same path whatever the parameter is called.
- **`leyyo/lazy-record`**: nothing of ours runs when `tsc` is called alone, so that build still
  passes; the rule reports the class before it. Not taken: a type in `@leyyo/core` listing the lazy
  classes (every package would declare into it, and a forgotten class is just what is missing from
  the list), and a scan of the files at start (it costs every cold start). Doctor leaves the rule
  out, since `leyyo.cli.extract` compares the whole module.
- **`leyyo/text-key`** is a warning: a missing key shows the fallback, and a text may be written
  after the code. A plural (`key#one`) counts as its key. A package with `i18n.useRemote` is left
  alone, since the server may have texts the file lacks. Typed keys were not taken: they need a
  generated type per package, and the texts of dependencies would still be strings.
- Not covered: a DTO's `import type` (row ide-import-type), the text helper of templates.
- Tests: cli-t1175 to cli-t1186.

## A type error does not stop the watch loop (cli-1167, 2026-12-29)

`leyyo extract --watch --run` keeps serving code with a type error and names it in a warning right
after the restart. Refusing to restart would make every save wait for the type check, where the loop
restarts about 100 ms after it, and a change over several files is half done for a while and still
worth running. A syntax error keeps the running command, as nothing could start. `npm run check` and
`leyyo build` refuse type errors, so none is shipped.
