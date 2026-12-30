# Use cases

The reasons behind features, written down when they were decided, so the examples, the tutorials
and the getting-started guide (Phase 6 of leyyo/common-mono's `todo.md`) can tell the story behind
each API. One section per feature: the situation, what NestJS does, what Leyyo offers, what it
brings, and why it is shaped this way.

## Many monorepos as one cluster: `cluster.yaml` and `leyyo-all` (2026-11-01)

**Situation.** A team splits its code into a dozen monorepos: the core, HTTP, the server, the
data layers. A change in one ripples into the others, and every routine task (pull, install,
check, test) has to be typed again in each folder, in the right order.

**In NestJS.** The Nest CLI knows one project (or one Nest monorepo with `nest-cli.json`). A team
with several repositories adds Nx, Lerna or Turborepo, which work inside one repository, or writes
shell loops by hand.

**What Leyyo offers.** A `cluster.yaml` names the folders that hold the projects; `leyyo-all`
finds it in the current folder or a parent and runs a command in every project, in the order of
the graph of their dependencies:

```yaml
# ~/projects/cluster.yaml
name: leyyo
root: .
folders: [leyyo]
registry:
  default: verdaccio
  available:
    verdaccio: http://localhost:4873
    npm: https://registry.npmjs.org
```

```bash
leyyo-all graph    # what each project uses, in publish order
leyyo-all check    # npm run check in every project; exits with 1 when any failed
leyyo-all doctor   # leyyo doctor in every project
```

**What it brings.**

- One place that knows which repositories form the system and how they depend on each other.
- `show`, `graph`, `pull`, `install`, `check`, `lint`, `format`, `test`, `doctor` over all of
  them, with one exit code for CI or a script.
- `leyyo status` in one project shows its version, git state, staged message, and what it uses
  and serves.

**cli-u34** cli-t72, cli-t85, cli-t86, cli-t87

**cli-e372** cli-t73, cli-t74

**cli-d373** cli-t71

## The cascade publish (2026-11-01)

**Situation.** The core gets a fix. Every package that depends on it has to raise its range,
install, pass its checks, commit, push and publish, in dependency order; one forgotten repository
keeps the old core, and a second copy of it ends up in an application.

**In NestJS.** Nothing in Nest itself. Changesets, Lerna or Nx release do this inside one
repository; across repositories it is done by hand or by a custom script.

**What Leyyo offers.** `leyyo-all publish` publishes the changed projects, then every project
whose ranges their new versions leave, in the order of the graph. Each changed project needs a
message staged with `leyyo stage "<message>"`; nothing bypasses it.

```bash
leyyo stage "Fix the retry of the broker host"   # in the changed project
leyyo-all publish                                # the changed one, then its users
```

**What it brings.**

- A user whose range still covers the new version is left alone (`current` in the summary), so a
  fix does not republish the whole cluster.
- Each step of a project (range, `npm install`, `npm run check`, commit, push, publish) runs
  before the next project; a project that fails skips the projects that use it, and `leyyo-all`
  exits with 1 naming them.
- Publishing to npm (`--registry npm`) stays the developer's own call; Verdaccio is the default.

**cli-u35** cli-t75, cli-t76, cli-t78, cli-t80, cli-t81

**cli-e374** cli-t82, cli-t83, cli-t84

**cli-d375** cli-t77, cli-t79

## Versions per package, with a guard in the hook (2026-11-14)

**Situation.** In a monorepo of ten packages, a commit touches two. If every package moves
together, users download new versions that changed nothing; if versions are raised by hand, one is
forgotten and the registry refuses the publish, or worse, a change ships under an old version.

**In NestJS.** Nest has no opinion. Changesets asks for a changeset file per change; Lerna has a
fixed or independent mode. None checks at commit time that the changed packages were raised.

**What Leyyo offers.** `leyyo commit` commits what is staged and raises the build number of each
changed package that is not above `HEAD`; `leyyo bump [minor|major|patch|beta|rc|x.y.z]` raises
by a chosen step. The pre-commit hook refuses a commit that leaves a
changed package at its version or moves the version of an unchanged one.

```bash
git add workspaces/http
leyyo commit "Add the TLS options of the remote"
```

**What it brings.**

- Every published version matches a real change, and every change gets a version.
- Packages of the repository whose ranges a raise leaves follow it, the lock file too.
- Raising, staging and committing are one step: when one fails (the hook, a held `index.lock`)
  the files and the index are put back.
- `leyyo reset <x.y.z>` gives every package one version for a fresh start; the hook accepts it
  only together with a one-shot token that `reset` writes for its own commit.

**cli-u36** cli-t203, cli-t206, cli-t211, cli-t212, cli-t217, cli-t218

**cli-e376** cli-t209, cli-t215, cli-t222

**cli-d377** cli-t214, cli-t219, cli-t220

## A publish that proves the package loads (2026-11-07)

**Situation.** A package passed its tests and was published, yet no application could import it:
a named import from a CommonJS dependency worked under Vitest and failed in plain Node.js.

**In NestJS.** `npm publish` publishes what the build wrote; nothing tries to load it first.

**What Leyyo offers.** `leyyo publish` (and every project of the cascade) commits, pushes, tests
and builds, then imports every pending package from its build in a plain
`node --input-type=module` process before anything is published. A failure stops the publish
with `leyyo.cli.publish.load-failed`, naming the package and Node's error. `--dry-run` runs the
build and this check too.

A project whose root has a `test:dist` script (its tests against the built packages instead of
the sources, `vitest run --mode dist`) gets it run by the same release, after the
build and before the first `npm publish` (2026-12-23). No other command runs it, so without this
the script could stay red unnoticed: in leyyo/common-mono it did, from 2026-12-10 to 2026-12-23. A
failure stops the release like a failing `npm test`; `--dry-run` only says it would run it.

**What it brings.**

- A broken build is caught on the developer's desk, not by the first user of the version.
- Only what the registry lacks is published, so a run can be repeated after a partial failure.

**cli-u37** cli-t227, cli-t229, cli-t931, cli-t932, cli-t933, cli-t934

**cli-e378** cli-t230

## `leyyo new` and `npm create leyyo` (2026-11-06, `create-leyyo` 2026-11-14, an application by default 2026-11-22)

**Situation.** A developer trying Leyyo wants a running service in a minute, as `nest new` gives
one; a platform or library author wants a new library monorepo with the same root as all the
others: workspaces, TypeScript, ESLint, Prettier, Vitest, the hook, `.nvmrc`, the banner, the
scripts the doctor expects.

**In NestJS.** `nest new` creates a working application, and does it well. It does not create a
library monorepo set up like the team's other repositories.

**What Leyyo offers.** `leyyo new my-api` creates one application: `src/main.ts` starts it,
`src/leyyo/attach.ts` adds the node server (port 8040, `SERVER_PORT` or `PORT`),
`src/hello.controller.ts` answers `GET /hello`, a test calls it through the whole pipeline without a
server, and `npm run dev`, `npm test` and `npm start` run it. Leyyo's own concepts stay out of
sight: no guard written by hand, no scope or GitHub organization unless given, the namespace derived
from the package name and locked in package.json, and `leyyo extract` run by `dev`, `build` and `test`,
so a handler is typed before the server sees it. `AGENTS.md` (with `CLAUDE.md` and `.cursor/rules`
pointing to it) tells a coding agent that this is not NestJS. `leyyo new my-platform --mono` creates
`<name>-mono` with its base workspace from the templates of the CLI, runs `git init` with the hooks
folder set and writes the banners.
Without installing the CLI: `npm create @leyyo <name>` or `npm create leyyo <name>`; both depend on
a current `@leyyo/cli`, so npm never runs a new project through an old CLI of its cache.

```bash
npm create leyyo my-api
cd my-api && npm install && npm run dev
```

**What it brings.**

- The first minute ends with an answer on `GET /hello`, not with a list of setup steps.
- The first commit already checks the generated files (`leyyo extract --check` in the commit hook and
  in `npm run check`).
- A new monorepo passes `leyyo doctor` on the first day.
- The templates follow the root files of the leyyo monorepos, so a change there is a change of
  the templates, not of forty repositories by hand.

**What Leyyo plans.** A class marked `@Lazy()` already gets its unit from `src/leyyo/gen/lazy.ts`,
written by `leyyo extract`, and classes that name one unit (`@Lazy({ unit: 'RentalsUnit' })`) share a
generated `defineUnit` (cli-u859); an `events` template (an outbox and a broker) waits for a decision on the broker
it runs on without a server.

**cli-u59** cli-t261, cli-t269, cli-t427, cli-t428, cli-t508

## A new application starts with its use case (2026-12-19)

**Situation.** A developer wants to see one use case of Leyyo running before reading its docs:
records in a database behind routes, a job that runs at its time, a function on a serverless
platform. A `GET /hello` shows the server, not how a repository, a scheduler or a provider is set
up, and a sample that needs a database server or a broker in a container stops at the first step.

**In NestJS.** `nest new` creates the same hello application every time; a database, a scheduler
or a serverless adapter is added by following a recipe of the docs (TypeORM and its module,
`@nestjs/schedule`, `@codegenie/serverless-express` or a hand-written Lambda handler), with the
server or the cloud account it needs.

**What Leyyo offers.** `leyyo new my-api --template <name>` (also `npm create leyyo my-api
--template <name>`) writes the application with one use case that runs end to end at once:

| Template     | Use case                                                                            | Runs on                                 | In production                                        |
| ------------ | ----------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------- |
| `crud`       | an entity `Note`, its repository and the routes of `@leyyo/entity-http` (`/notes`)  | SQLite (`node:sqlite`), a file          | `@leyyo/record-postgres` on `@leyyo/sql-postgres`    |
| `scheduler`  | a job of `@leyyo/scheduler` at 06:00, timed by croner, and `POST /reports/run`      | the runs in memory, one pod             | `@leyyo/scheduler-records` and `@leyyo/lock-records` |
| `serverless` | the handler of `@leyyo/server-aws` for the routes of the application (`GET /hello`) | its tests, with an event of API Gateway | the Lambda runtime `nodejs24.x`                      |

Each comes with its tests on the test kit, the README of the project naming the production setup
in a few lines, and the same toolchain as a new application (`leyyo extract`, `npm run check`, the
commit hook).

```bash
leyyo new notes-api --template crud
cd notes-api && npm install && npm run dev
curl -X POST http://localhost:8040/notes -H 'Content-Type: application/json' -d '{"title":"Milk","text":"Two bottles"}'
```

**What it brings.**

- The first minute shows the use case itself, on the packages it will use in production.
- Nothing to install or run besides npm: SQLite is built into Node.js, the scheduler keeps its runs
  in memory where that is allowed (development and test), and the function is called by its test.
- Moving to production changes the setup lines the README shows, never the entity, the job or the
  routes.
- Every template is installed, built, checked and asked one request in the tests of the CLI, so a
  release of a package that breaks a template is seen there.

The `events` template is the one that needs a server; see the next section.

**cli-u830** cli-t825, cli-t826, cli-t827, cli-t828, cli-t829

## A new application of events runs on a real broker, and says what to start (2026-12-23)

**Situation.** A developer wants to see an event published and handled before writing one: a
producer, a listener, their test. A broker is a server, so the sample either fakes it in the
process, and then shows something production never runs, or it stops at the first start with
"connection refused" and no word on what is missing.

**In NestJS.** `nest new` has no events sample; the microservices guide leaves the transport, its
server and its options to the reader, and a start without the server ends in the client's error.

**What Leyyo offers.** `leyyo new shop --template events`: `POST /orders` publishes
`orders.order-placed` through a `@Producer`, a `@Listener` writes a receipt for each order, and
`GET /receipts` shows them. `src/main.ts` attaches NATS JetStream (`@leyyo/broker-nats`), at the
servers of `BROKER_NATS_SERVERS` in `.env`: the container `ly-nats`, `127.0.0.1:44222`. The memory
broker stays a test helper: only `test/orders.test.ts` attaches it, `main.ts` never imports a
testing entry point. A class of the template (`src/broker.check.ts`) runs before the broker opens
and stops the start when no server answers:

```text
leyyo.core.DeveloperError [shop.broker.not-running, developer]: No NATS server answers at 127.0.0.1:44222
  hint:  The events of this application go through NATS JetStream (src/broker.ts), at the servers of BROKER_NATS_SERVERS; ...
  fix:   Start the container: docker start ly-nats (without it: docker run -d --name ly-nats -p 44222:4222 nats:2 -js). ...
```

**What it brings.**

- The first run goes through a real broker, with its consumer group, its retries and its dead
  letters, on the driver production can keep.
- The tests need no server: they run on the memory broker, in `npm run check` and in CI.
- A missing server is one line to read and one command to run, not a stack of the client.
- Another broker changes two files (`src/broker.ts`, `src/broker.check.ts`); the producer, the
  listener and the tests stay.

**Why not the memory broker in `main.ts`.** It would run at once with nothing to start, and show
a broker that loses its messages at every restart and delivers inside one process, behind an
import (`/testing`) that an application must never ship. One container to start is the smaller
cost (decided by proposal, 2026-12-23).

**cli-u878** cli-t870, cli-t871

## A new application leaves its port to the server

**Situation.** A service is started with `PORT=abc`, or a port out of range. The value reaches the
server only when it listens, and the start fails late with a socket error that names no setting.

**In NestJS.** The generated `main.ts` passes `process.env.PORT ?? 3000` to `app.listen` by hand;
`ConfigModule` checks a value only when the team writes a schema for it. A value out of range fails
only when the server listens (`ERR_SOCKET_BAD_PORT`), and Node.js takes a value that is not a number
as the path of a pipe.

**What Leyyo offers.** `leyyo new` (and `npm create leyyo`) writes no config class for the port and
no code that reads it: `src/leyyo/attach.ts` only adds the HTTP server
(`this.add(NodeHttpProvider.create())`). The server reads the port itself through `ServerConfig` of
`@leyyo/server`: `SERVER_PORT`, else `PORT` (the key Kubernetes, Cloud Run and most platforms set),
checked by `@Port()` (1 to 65535) when the config loads at the start, so `PORT=abc` or
`SERVER_PORT=70000` fails there with `ConfigLoadError`, its item naming the key. No generated file
reads `process.env`; `AGENTS.md` tells a coding agent to read every other setting through a
`@Config` class.

**What it brings.**

- A wrong port fails at the start, naming the key, not later as a socket error.
- A new service has no port code to keep: the platforms' `PORT` works as it is.

**cli-u512** cli-t747

## The types of a running application stay current (2026-11-22)

**Situation.** A handler added while `npm run dev` runs must be typed before the server loads it:
the core refuses a handler whose input or output has no type (common-145).

**In NestJS.** Types are erased; nothing checks an untyped `@Body()` at start.

**What Leyyo offers.** The `dev` script of `leyyo new` is `leyyo extract --watch --run "node --import
tsx src/main.ts"`: gen watches `src`, writes `types.json` and only then starts the server again,
so the restart never meets an untyped handler. A `void` input or return is recorded as
`undefined` (no input, no output; cli-412). Its `test` and `test:watch` scripts generate the
records first too (`leyyo extract && vitest run`, `leyyo extract && vitest`), so the tests never run on
stale records (cli-t427).

**cli-u60** cli-t426, cli-t422, cli-t427

## Lazy classes recorded from their source

**Situation.** A nightly job, a listener of a rare topic and a reports controller are marked to
load on first use. Their area must know at start what to time, what to subscribe to and which
routes to mount, without importing their files, and
the declaration should stay on the class, where the team reads it.

**In NestJS.** Decorators are read from loaded classes only; no tool reads a `@Cron` or a message
pattern from the source ahead of time, and a controller cannot be lazy at all (`LazyModuleLoader`
registers no controllers).

**What Leyyo offers.** `leyyo extract` reads every class marked `@Lazy()` with ts-morph and writes
`src/leyyo/gen/lazy.ts`: per class its FQN, its area, the literal options of `@Scheduler` or of
`@Listener` with the arguments of each `@OnEvent`, its own and those of the classes of the package
it extends (and the same for workers, subscribers and MQTT subscribers), the
routes of a `@Controller` with those of the contract it extends (method, path, version, event
stream, upload storage), a hash of that declaration and a literal `import()` of its file. `main.ts` of `leyyo new` imports the module first, and `vitest.config.ts`
sets `LEYYO_LAZY=off` so tests load the classes before the start. `dev`, `build` and `test` run
`leyyo extract`; `leyyo extract --check` fails while the module is out of date. What cannot be read without
running the class (a constant, an imported policy, a class without an FQN or not exported, a
listener without an `@OnEvent` method, a lazy class whose base class is in another package, a
controller that has no route) is reported with its file and line, never guessed. A route of a lazy controller that
another controller of the package serves already is reported too, since the server, which mounts
the lazy one from its record after the eager ones, would leave it out.

**What it brings.**

- A lazy class needs no hand-written unit and no `lazy(...)` call; its declaration stays on it.
- A listener that inherits its handlers from a base class of the package is recorded as the core
  reads the loaded class: an override with the decorator replaces the base's handler, one without
  it keeps it, so the record is never reported stale for an inherited handler.
- Editing a method body never makes the module stale; a new option or topic does, and the check
  catches it before the commit.
- A new application is ready for lazy classes from its first commit.

**cli-u521** cli-t513, cli-t514, cli-t515, cli-t516, cli-t517, cli-t518, cli-t522, cli-t523,
cli-t558

## A stale lazy module never reaches a commit or a deploy (2026-11-28)

**Situation.** A developer changes the pattern of a `@Lazy()` job or the topic of a lazy listener
and commits without running `leyyo extract`. The committed `src/leyyo/gen/lazy.ts` still holds the old
declaration, and the start times the job or subscribes the listener by it until the class loads
and the core warns that the record is stale.

**In NestJS.** There is no generated record of a declaration, so there is nothing to keep in step;
a team that generates code (a client, a schema) wires its own check into a hook or the CI.

**What Leyyo offers.** An application of `leyyo new` checks the files of `leyyo extract` in three
places: its commit hook (`.githooks/pre-commit`, `npx --no leyyo extract --check`, set up by `git init`
and by the `prepare` script on `npm install`), its `npm run check`, which starts with
`leyyo extract --check` and is the step a CI runs (so a stale module fails there instead of being
written by `npm test`), and `leyyo doctor`, which reports a missing or out-of-date
`src/leyyo/gen/lazy.ts` (also one edited by hand) as a warning under `leyyo.cli.gen`. `npm run fix`
and `leyyo doctor --fix` write the module and `types.json` with one run of `leyyo extract`.

**What it brings.**

- A changed declaration cannot be committed or pass the CI with its old record.
- One command repairs both generated files.

**cli-u569** cli-t559, cli-t560

## A lazy class that runs in a worker, recorded from its source

**Situation.** A nightly job with a heavy import is marked `@Lazy() @Isolated()`: its area should
run each run in a worker that imports the file and is terminated after it. The worker cannot take
the record's `load` function, and the path of the file differs between the sources and the build.

**In NestJS.** There is no record and no isolated class; a worker is started by hand with the path
of a compiled file.

**What Leyyo offers.** `leyyo extract` writes, beside `load`, the URL of the same file resolved from
the generated module (`url: new URL('./jobs/report.scheduler.ts', import.meta.url).href`), and
`isolated: true` for a scheduled job that carries `@Isolated()`. A build reads the `.js` beside the
missing `.ts`, so the line serves both. Adding or removing `@Isolated()` makes the module stale, and
`leyyo extract --check` catches it. `@Isolated()` where no worker would run the class (a listener, a
worker, a subscriber or a controller, which run on the main thread, or a job without `@Lazy()`)
fails `leyyo extract` with what to do instead, before the core would only warn at run time.

**What it brings.**

- An isolated lazy class needs nothing written by hand: no path, no worker script.
- The mark lives on the class; the record follows it on the next `leyyo extract`.
- A mark that would not isolate anything is caught at the build, not found in production.

**cli-u528** cli-t524, cli-t525, cli-t527

## `leyyo convert nest` (built 2026-11-20, markers and records 2026-11-21; growing in todo [3])

**Situation.** A team with NestJS services wants to move to Leyyo without rewriting them by hand.

**In NestJS.** No tool leaves Nest; frameworks rarely help users leave.

**What Leyyo does.** A ts-morph codemod that turns a NestJS project into a Leyyo one. First
`--dry-run`: the same report and record a real run writes, without writing anything. Every place
is an item of `leyyo-convert.json` (the source of truth; `leyyo-convert.md` is generated from it)
and a marker in the code with one prefix, so one search shows everything: `grep -rn
leyyo-convert .`. Ten kinds: what converted (`replaced`, `new`, `moved`, `redundant`; notes that
`leyyo convert clear` removes) and what is open (`manual`, `unsupported`, `unknown`: the original
code stays live in a `start` / `end` region and fails `tsc` once `@nestjs/*` is gone, so nothing
goes missing silently; `review` and `contract`: the new code in a region with the old one as
`> was:`; `config`: env keys, packages, deploy). Mechanical parts: `@Injectable` and lifecycle
hooks, controllers and route decorators, `@Exclude` / `@Expose`, constructor injection to
`@Inject` accessors, `@Param` / `@Query` / `@Body` to one input DTO, class-validator to `@Field`
and validators, the enums of `@IsEnum` registered, the exceptions to the core's error classes (own
ones renamed and moved with `git mv`), module files into the entry point, `main.ts`. Redundant
code (a `ValidationPipe` without options, `enableShutdownHooks`, `ConfigModule.forRoot()`,
`ParseUUIDPipe`) is deleted and noted; with options that change behaviour it is a `review`.
Guards, interceptors, pipes and exception filters become checks and middleware (`pipeline.use`
for the global ones and `APP_*` providers, guards tagged `security`), string tokens become
`token<T>(FQN.of(...))`, `@nestjs/config` reads become config sections, and the project gets the
toolchain of `leyyo new` (cli-539..cli-546, 2026-12-02); what cannot be followed is a `manual`
region, as are dynamic modules and Jest tests. Sessions and host routing are what Leyyo lacks
(`unsupported`).
`leyyo doctor` (or `leyyo convert nest --check`) checks the markers against the record and
reports the open work; the data layer is out of scope.

**What it brings.** An expected 70-90% of a migration done mechanically, with an honest list of
the rest: what to tell the clients (contract), what the deploy needs (config), what Leyyo lacks
(unsupported, for leyyo's todo) and what the codemod did not understand (unknown, for its next
version). Its first user is the move of the existing NestJS projects; every fix done by hand there
becomes a rule of the codemod.

**cli-u61** cli-t88, cli-t89, cli-t90, cli-t92, cli-t96, cli-t105

**cli-e410** cli-t94, cli-t97, cli-t112

**cli-d411** cli-t95, cli-t101

## The Live topics in `leyyo list socket` (2026-11-26)

**Situation.** A service turns on Live (`wsLive({ calls, events: { topics } })` of
`@leyyo/websocket-live`): its socket now takes `http`, `subscribe` and `unsubscribe` and sends the
record events of the declared topics. A front-end developer or a reviewer wants to see what the
socket speaks without starting the service or reading its setup.

**In NestJS.** `@nestjs/websockets` has no listing; the gateways' `@SubscribeMessage` handlers are
found by searching the code, and what a gateway emits is not declared anywhere.

**What Leyyo offers.** The static manifest reads every `wsLive(...)` call of the sources, and
`leyyo list socket` shows, next to the `@OnMessage` handlers, the reserved types each plug takes
(`message`) and what it sends (`event`: `resync` and the topics with their permission and
isolation). Options written as literals, also through a `const` that holds one, are read; what is
not a literal (a `let`, a function call, a spread of a call, a computed name) is listed as
`(unknown)`.

**What it brings.** One table of what the socket takes and sends, read from the code without
running it; an honest `(unknown)` where the setup is computed, never a guessed topic.

**cli-u487** cli-t484, cli-t485, cli-t486

## The manifest names every FQN and says what each entry does (2026-11-26)

**Situation.** A package names the FQN of a config section with a constant, because the same
string is its token in `.configure(...)` (`@Config(BROKER_KAFKA_CONFIG, { prefix: 'BROKER_KAFKA'
})`). The site and the listings read the manifest of `@leyyo/build`, not the running code: with
the constant unread, 183 of 250 config sections of the leyyo packages had no FQN there, and no
entry had a sentence saying what it does, so a page of a decorator or a check showed only its kind
and its package.

**In NestJS.** There is no manifest; a provider token or a decorator is documented only where a
person writes it down again (a README, a compodoc page built from the sources).

**What Leyyo offers.** The manifest follows a `const` of the package to the string or the
`FQN.of('X')` it holds, in the same file or imported from another (renamed, through a barrel):
all 250 config sections have their FQN now. Every entry carries `doc`, the first sentence of its
JSDoc: of the class, of the definition's statement, else of its factory, the type of its literal
or its enum (1455 of 1498 entries of the leyyo packages). A name imported from another package
(`import { REMOTE_CONFIG } from '@acme/remote'`), a `let` or a parameter is not followed: the FQN
stays missing rather than taken from a const of the same name elsewhere. An entry without a JSDoc
has no `doc`, and a Live plug in a list never borrows the JSDoc of the statement around it.

**What it brings.** The site, `leyyo list` and an agent reading `llms.md` take the FQN and the
summary from the same file the build writes, without loading the package; the JSDoc written once
in the code is the text of the page.

**cli-u493** cli-t489, cli-t490

**cli-u494** cli-t491, cli-t492

**cli-e495** cli-t490, cli-t492

## The dev server never outlives `npm run dev`

**Situation.** A developer or a coding agent stops `npm run dev` and starts it again. The tool that
stops it may kill npm with `SIGKILL`, or kill its whole process group; a server left behind holds
the port, and the next start fails with "address in use".

**In NestJS.** `nest start --watch` stops its child on a normal signal; nothing stops the child
when the watcher itself is killed with `SIGKILL`, and the operating system leaves it running.

**What Leyyo offers.** `leyyo extract --watch --run` runs the command in a process group led by a small
guard that holds a pipe from the watch: when the watch dies in any way, the pipe closes and the
guard kills the group. npm killed alone is seen by the watch within a second (its parent changed),
and a normal stop sends `SIGTERM`, waits 5 s for the server to drain and then kills the group.

**What it brings.**

- Stopping and starting `npm run dev` always works, whatever stopped it.
- No stray server processes to find and kill by hand.

**cli-u539** cli-t533

## The records of `leyyo extract` say what the application casts

**Situation.** An entity stores a relation as a ref (`@Field('object | undefined') brand?:
...`), two files of a package each declare an interface `BikeRef`, and an options interface holds
`pattern?: string | (() => string)` and `signal?: AbortSignal` next to its data fields.

**In NestJS.** Types are erased; nothing records them, so nothing notices a mismatch, a name used
twice or a field that is no data.

**What Leyyo offers.** `leyyo extract` records an explicit `@Field(...)` as written, as the core casts
the field at run time, also where the TypeScript type has no type expression. A second type under
a taken FQN (the same interface or alias name in another file, an `@Infer` class on the FQN of a
shape or of another class) fails `leyyo extract` with both places named; the first type keeps its
record. A field that may hold a function and a platform global are left out with a warning.

**What it brings.**

- The record matches what the application validates and casts, not what TypeScript sees.
- Two types never merge silently into one record that describes neither.
- Options interfaces can be recorded without being rewritten.

**cli-u540** cli-t530, cli-t531, cli-t532

## Inline object types and tagged unions recorded without extra interfaces (2026-11-28)

**Situation.** A list answer has `pagination: { limit: number; cursor?: { next: string } }`, and
an event is `{ type: 'started' } | { type: 'in-progress'; percent: number }`. The shapes are
written in place, as TypeScript code usually writes them; exporting an interface for each only so
that a tool can name it doubles the code.

**In NestJS.** `@nestjs/swagger` cannot read an inline type: each nested object needs a DTO class
with `@ApiProperty({ type: ... })`, and a union needs `oneOf` with `getSchemaPath` by hand.

**What Leyyo offers.** `leyyo extract` records an inline object type under the FQN of its path
(`velo.sales.RunList.pagination`, `...pagination.cursor`) and the object types of a union under
the value of the literal field that tells them apart (`velo.sales.Notice.started`,
`velo.sales.Notice.inProgress`). A shape it cannot name the same way on every run (no such field,
a value that is no FQN segment, a taken FQN, the owner's type parameters) fails `leyyo extract` with
what to add.

**What it brings.**

- The types stay as they are written; the records, the casts and the clients get them all.
- The names follow the source, so adding a member never renames another.
- A shape without a stable name is found at build, with the fix, not a numbered guess.

**cli-u545** cli-t543, cli-t544

## A type of a library without leyyo records still reaches the record (2026-12-18)

**Situation.** An `@Infer` DTO has `address: Address`, an interface of a small npm library that
knows nothing of Leyyo (type-fest and the like): no manifest, no `types.json`, so `Address` has no
FQN.

**In NestJS.** `@nestjs/swagger` cannot read an interface at all; the field needs a DTO class with
`@ApiProperty` copied by hand from the library's type.

**What Leyyo offers.** `leyyo extract` writes the library's object type into the record that uses it,
under the FQN of the field's path (`velo.sales.Customer.address`), as it does with an inline object
type, and the types that one names in its own declaration files the same way, with a warning that
says so. A generic type or one with parents keeps waiting for its package; the project's
`ignore` / `replace` settings still come first.

**What it brings.**

- A field of a library type is checked and documented without a copy of the type.
- The warning shows where a library's shape was copied, so it can move to a package with records.

**cli-u807** cli-t804

## `leyyo doctor` removes what a type already says and offers `@Infer` (2026-12-18)

**Situation.** A DTO has `@IsEmail() mail!: Email`: the format `Email` already applies the
validator. Another class has `@Field('string') name!: string` on every field: its types are
written twice, and the two can drift.

**In NestJS.** class-validator decorators are the only source of the rules; nothing tells that
two of them say the same, and the type is always written twice (`@IsString() name: string`).

**What Leyyo offers.** `leyyo doctor` warns of a validator decorator the type of its field already
applies, and `leyyo doctor --fix` removes it from the source. It never removes a pipe: pipes run
in order, so `leyyo extract` notes a pipe the format covers only when it is the field's only explicit
pipe or the first one written, where the implied pipe runs; the canonical pipe of the format
itself counts (`@ToIban()` on an `Iban`, read from the `canonical` of the validator). A class whose `@Field`s say exactly
what its TypeScript types say (an FQN, no parent, no behavior, no tag, option or mark that would
start to apply) is offered for `@Infer()`, one class at a time.

**What it brings.**

- Each rule is said once; a redundant decorator goes with one command.
- The move to `@Infer` is shown where it changes nothing, never forced.

**cli-u806** cli-t800, cli-t801, cli-t802, cli-t803, cli-t831

## A class decorator of the package gives its classes their stereotype (2026-12-18)

**Situation.** A package defines its own host, `const hostDef = defineHost({ ... })`, and puts it on
a class as `@hostDef.decorate()`, or defines `registry.define({ fqn, stereotype: 'service' })`. The
stereotypes menu of the site lists every object by kind from `leyyo.manifest.json`, and such a class
was missing there (`leyyo.doc.ApiDocCalls` on 2026-12-18).

**In NestJS.** A custom decorator that applies `@Injectable()` is invisible to tooling until the
application runs.

**What Leyyo offers.** The manifest records the `stereotype` of a class decorator the package
defines (`host` of `defineHost`, a literal `stereotype`), and a class with that decorator, by its
name or as `@def.decorate()`, gets it as its kind, read from the source.

**What it brings.**

- The catalog of the site and `leyyo list` count the same objects as the running process.

**cli-u808** cli-t799

## Find the package that does it, before writing it (2026-12-18)

**Situation.** A developer needs an IBAN check, a Redis cache or a pipe that trims text, and does
not know whether a leyyo package already has it, or which one.

**In NestJS.** The answer is a web search or the npm search, by package name and description;
what a package defines inside is read in its README.

**What Leyyo offers.** `leyyo search iban` reads the manifests of the published packages (every
exported validator, pipe, driver, literal, error and config section with its FQN and JSDoc) from
the registry and answers the objects that match, with the package that installs them and their
page on the site; `--kind pipe` keeps one kind, `--json` serves agents. The manifests are fetched
once per version and cached.

**What it brings.**

- A search by what a package does, not by its name.
- `leyyo add <package>` installs what was found.

**cli-u821** cli-t809

## A coding agent asks the project instead of guessing (2026-12-18)

**Situation.** A coding agent writes leyyo code from what it learned before: decorators of another
version, a config key that does not exist, a route it cannot see.

**In NestJS.** The agent reads the code and the docs it finds; nothing answers for the project.

**What Leyyo offers.** `leyyo mcp` is an MCP server of the project (`claude mcp add leyyo -- npx
leyyo mcp`): the docs of the installed leyyo versions by section, what the packages define (routes,
config keys, errors, decorators, from the sources), the manifests, the published packages, the
findings of `leyyo doctor` and `leyyo fill` as JSON, `leyyo explain`, the developer errors of the
last local run with their hint and fix, and the generators. Only the generator writes; a wrong
call answers with the hint and the fix. `leyyo_catalog` answers from the registry of the built
application instead of its sources: its decorators with their category, targets, aliases and
conflicts (those a helper makes at run time too, which no manifest sees) and its stereotypes with
what carries each; the FQNs of the loaded modules come with them once `@leyyo/core` exports
`knownFqns`.

**What it brings.**

- The agent works on the versions installed and the code as it is now.
- The same answers as the CLI, from the same code.
- In Claude Code one plugin brings the server and two skills, writing Leyyo code and converting a
  NestJS project (`plugins/leyyo`, 2026-12-24).

**cli-u822** cli-t810, cli-t811, cli-t812, cli-t813, cli-t814, cli-t836, cli-t837, cli-t838, cli-t998, cli-t999

## Update the leyyo packages together (2026-12-18)

**Situation.** A project raises `@leyyo/server` to its new major, and that version needs a
`@leyyo/core` the project does not get yet; the install warns about peers, or two cores end up in
`node_modules`.

**In NestJS.** `npm update` raises each package alone; the peer conflicts show at install time.

**What Leyyo offers.** `leyyo update` reads the peers of each new version and raises only what
fits the versions the project ends up with; a package whose peers would not fit is held back, with
the peers it needs named.

**What it brings.**

- One step leaves the packages on versions that fit each other.

**cli-u823** cli-t124, cli-t816

## A breaking release brings its rewrite (2026-12-19)

**Situation.** A new major of a leyyo package renames an option or moves a decorator. Every
project that takes it has to find the uses and rewrite them by hand, from the release notes.

**In NestJS.** A major comes with a migration guide; the rewrites are the developer's.

**What Leyyo offers.** The CLI keeps a map from package versions to codemods (`codemods` of
`@leyyo/cli`, on the ts-morph base of `leyyo convert nest`): a breaking release adds its codemod
with the package and the version it belongs to. `leyyo update` runs the codemods of the releases
its raises cross, oldest first, over the sources and tests of every package of the project, after
the install; a raise that was held back runs none. `--dry-run` shows what would be rewritten,
`--no-codemods` leaves the code alone, and `leyyo codemod <name>` runs one by name later
(`leyyo codemod` lists them). No release has a codemod of its own yet: `formats` runs by name only.

**What it brings.**

- The move to a new major is one command: the ranges, the install and the code.
- A project that jumps several majors gets their rewrites in the order the releases came.

**cli-u843** cli-t832, cli-t833, cli-t834, cli-t835, cli-t431

## The name of an injection token is completed (2026-12-18)

**Situation.** `export const PRICE_LIST = token<PriceList>(FQN.of(''))`: the FQN names the type the
token stands for.

**In NestJS.** A string token is typed by hand.

**What Leyyo offers.** `@leyyo/cli-ts` completes `PriceList` first in `FQN.of('…')` of a token,
then the constant's name.

**cli-u824** cli-t815

## A Leyyo application on an edge runtime, with its files in the bundle

**Situation.** A team deploys an API to Cloudflare Workers. The core and its packages read texts,
settings, `types.json`, migrations and `config/*.json` from shipped files, and the runtime has no
file system.

**In NestJS.** NestJS is not built for edge runtimes; files are read with `fs`, so an edge deploy
means removing every file read by hand.

**What Leyyo offers.** `leyyo-build assets src/gen/assets.ts --module` writes every file the
application and its packages ship as one module, keyed as the core looks them up (`<package>/...`,
`app/...`, `config/...`, `node_modules/<package>/package.json`), plus the files a package names in
`leyyo.bundleFiles`. The entry starts with `packageAssets.useSource(new BundledAssetSource(files))`,
and every read goes to the module. Text stays a string, binary files are base64; the module is the
same for the same files, and the command prints its size.

**What it brings.**

- One build step and one line in the entry; no code reads a file differently on the edge.
- The printed size shows early how close the bundle is to the runtime's script limit.

**cli-u541** cli-t534, cli-t535

## Every package keeps its coverage

**Situation.** A user picking a package wants to see how well it is tested, for the version they
install; the numbers sit in a CI run, if anywhere, and a monorepo measures all its workspaces in
one run.

**In NestJS.** Coverage stays in CI artifacts or a third-party badge; nothing is kept per package.

**What Leyyo offers.** `leyyo-build coverage` writes `coverage/leyyo.coverage.json` of the package
from Vitest's `json-summary`: the package's version and its lines, statements, functions and
branches, summed over its own files, so each workspace of a monorepo gets its own numbers. The
file stays in the package's `coverage/` folder, which git ignores: it is never committed and never
ships in the npm package. It fails without a usable summary instead of writing empty numbers.

**What it brings.**

- The file names the version it measured; the site's package status reads it from the package's
  folder.
- Monorepos need no per-workspace coverage runs.

**cli-u542** cli-t536, cli-t537

## One set of containers for `leyyo dev` and the test containers (2026-11-28)

**Situation.** A developer runs leyyo's test containers (`test-containers/compose.yaml` of
leyyo/docker-compose) for the tests of the drivers, and `leyyo dev` for a service that needs
Postgres and Redis. Both want `ly-postgres` and `ly-redis`, on the same host ports, with the same
data.

**In NestJS.** Nest has no local environment command; each project brings a `docker-compose.yml`
of its own. Two compose projects that name the same container stop at the taken name, and one
of them recreates the other's container when its config differs.

**What Leyyo offers.** `leyyo dev` writes the compose file of its catalog and overrides to
`~/.leyyo/dev/compose.yaml` and runs it in the compose project `leyyo-resources`, the project of
leyyo's test containers, with services equal to theirs. Compose takes a container either file made
as its own; `--no-recreate` keeps every existing container as it is; `leyyo dev --stop` stops the
service's running containers of the project and keeps their data.

**What it brings.**

- One `ly-postgres`, one set of data, whichever command started it first.
- No name clash and no recreated container between the two.
- `docker compose -p leyyo-resources ... ps` shows the containers of both in one list.

**cli-u549** cli-t130, cli-t131, cli-t547, cli-t548

**cli-e550** cli-t547 — A container left by `docker run` (an older `leyyo dev`): started with plain
docker, used as it is and reported; remove it to let compose take it over

**cli-e551** cli-t547 — `docker compose` missing: `leyyo dev` stops with `leyyo.cli.dev.no-compose`
and runs nothing; install the compose plugin (Docker Desktop and the docker packages ship it)

**cli-d552** cli-t130 — An override that changes an existing container (a port, a password): it reaches
the container only after the container is removed, since `--no-recreate` never makes it again

**cli-e553** cli-t132 — A server with a `healthcheck` (`ly-mongo`, `ly-mssql`): waited for until
healthy, since it sets itself up there

## Every published package says how stable it is (2026-11-28)

**Situation.** A user picks between a Postgres driver and a Couchbase driver of the same area.
Both are on version 2.x; nothing tells them which one keeps its API and which may still change.

**In NestJS.** The `@nestjs/*` packages share one major and promise semver as a whole; community
packages say nothing, or a line in their README that nobody checks.

**What Leyyo offers.** Every published leyyo library carries one keyword, `stable` or
`experimental`, and the README line that says the same. `leyyo doctor` checks both; `--fix` sets
a missing keyword from the package's role in its sources: `experimental` for a driver (a
`{Provider}{Driver}Setup` class or a `class X extends <Area>Provider`), unless it is one of the six
stable drivers, `stable` for a base, a `-types` package, a `-testing` package (its shared suites
are never a driver) or a single package. What it cannot tell
it leaves to the developer, and a keyword already set is never overridden. A driver becomes stable
only by the user's word and a change to the list in the CLI.

**What it brings.**

- The npm page and the README say the promise of each package, in the same words everywhere.
- No package is published without it; `doctor` fails until it is set.
- A new driver starts experimental without anyone remembering to mark it.

**cli-u561** cli-t554

**cli-e562** cli-t554 — A package whose role the sources do not show (an extension, a helper):
reported as "set it by hand", never guessed

**cli-e563** cli-t554 — An application or a private package with a stability keyword: `--fix`
removes it

## Every release writes its changelog (2026-11-28)

**Situation.** A user upgrades a package from 1.2.3 to 1.3.0 and wants to know what changed. The
commit messages are in git; the package carries nothing.

**In NestJS.** Nest keeps a changelog through its release tooling (GitHub releases); an
application's own libraries need a tool of their own (`changesets`, `standard-version`) and its
setup.

**What Leyyo offers.** `leyyo commit` adds `## <version> (YYYY-MM-DD)` with the commit message on
top of `CHANGELOG.md` of every published package whose version it raises, by the build number,
by `bump` or by hand, and lists the file in `files` when the package has them. A new file starts
with `# Changelog`; the older sections and the text above them are never touched, and a version
already present is skipped. An unstaged edit in a file it would write stops the commit
(`leyyo.cli.commit.unstaged`); a failed commit removes a changelog it created.

**What it brings.**

- The changelog is in the package, next to its README, without a second tool.
- Edits by hand stay; the tool only adds on top.
- A commit never overwrites work the developer has not staged.

**cli-u564** cli-t555, cli-t556

**cli-e565** cli-t556 — A private package (an application): no changelog; `leyyo reset` writes
none either

**cli-e566** cli-t556 — The commit fails (the hook refuses it): the changelog it created is
removed, from the index too

## Every published package can carry its SBOM (2026-11-28)

**Situation.** A company's security team asks for the software bill of materials of every
package it installs, to match its dependencies against vulnerability feeds and license rules.

**In NestJS.** Nest ships no SBOM; the application runs `npm sbom` or a scanner over its own
tree.

**What Leyyo offers.** `leyyo-build sbom` writes `dist/leyyo.sbom.json` in CycloneDX 1.6: the
package's `dependencies` and `optionalDependencies` and their trees, never its peers or dev
dependencies, with a package URL, license, tarball hashes and URL for each component and the
dependency graph. The versions come from the nearest `package-lock.json` (a monorepo's root lock,
workspaces followed through links) or from `node_modules`. There is no timestamp or serial, so
the same lockfile writes the same file; a missing name, version or dependency writes nothing and
exits with 1.

**What it brings.**

- The SBOM of a version can travel inside the version, read by any CycloneDX tool.
- Two versions' files compare line by line; a diff shows only real dependency changes.

**cli-u567** cli-t557

**cli-e568** cli-t557 — A dependency that is neither in the lockfile nor installed: nothing is
written, exit 1 (`sbom not written: ...`, run `npm install`)

## Every package lists what it deprecated, and the build keeps the two marks in line (2026-11-28)

**Situation.** The orders package deprecates `OrderService.create` in 2.4 and removes it in 3.0,
along with a value of its `OrderStatus` literal and an old config key. Its users, their coding
agents and the site need the list before they move to 3.0; and a developer who writes only the
decorator or only the JSDoc tag leaves the editor or the running code unaware.

**In NestJS.** The JSDoc `@deprecated` tag is the only mark; the list comes from a search of the
sources or the changelog, and nothing checks it against what the code does.

**What Leyyo offers.** The manifest of every package has a `deprecations` list, read from the
sources: the classes and public members with `@Deprecated` of `@leyyo/core` or the JSDoc tag, the
deprecated values of `defineLiteral` / `defineEnum` and the old keys of `@Alias(..., { deprecated
})`, by FQN, with `since`, `removeIn`, `use`, `deprecatedAt` and `sunset`, and whether each has
the decorator and the tag. `leyyo build` warns, without failing, where only one of the
two is written, with the exact tag text to add; `llms.md` gets a `## Deprecated` section.

**What it brings.**

- One list per version that ships with the package: tools, the site and agents read it without
  running the code.
- The editor's strike-through and the run-time warning never drift apart unnoticed.
- An agent reading `llms.md` does not write new code on what is going away.

**cli-u579** cli-t570, cli-t571, cli-t572

**cli-e580** cli-t570 — A member with only the JSDoc tag is recorded (`isDecorated: false`); a
private member, or `@Deprecated` of another package (`@leyyo/doc`), is not

**cli-e581** cli-t571 — A deprecation that has both marks is not warned about; the build still
exits with 0 when some are

## Every package remembers which version removed a deprecated object (2026-11-28)

**Situation.** The orders package deprecated `OrderService.create` in 2.4 with `removeIn: '3.0'`.
In 3.0 the method is gone, and the manifest of 3.0 no longer names it at all. A user moving from
2.3 to 3.0 wants to know which version removed it and what replaces it; and a developer who
deletes it already in 2.5 breaks the promise of a warning period without noticing.

**In NestJS.** Nothing records a removal: the changelog says it if someone wrote it, and nothing
checks that an object stayed until the version its `@deprecated` tag promised.

**What Leyyo offers.** `leyyo build` keeps `leyyo.removed.json` at the root of the
package, committed (`dist/` is cleaned on every build). Each build replaces its `deprecated` with
the objects marked `@Deprecated` (or the `deprecated` of `defineLiteral` / `defineEnum` /
`@Alias`) now; an object of the last `deprecated` that the package no longer defines moves to
`removed` with the package's version as `removedIn`; one still defined but no longer deprecated
drops out. `removed` is never pruned by the tools. The file is sorted and has no timestamps; it is
copied to `dist/leyyo.removed.json` so it ships with the package. Removing an object before its
`removeIn` prints `leyyo.removed.json warning: ...`; the build still passes.

**What it brings.**

- Users, their agents and the site read from the published package which version removed what,
  and what to use instead, long after the object left the code.
- A removal before the promised version is caught at build time, not by a user's broken upgrade.
- A build without a change leaves the committed file as it is: no noise in the diff.

**cli-u582** cli-t573, cli-t574, cli-t575, cli-t576, cli-t577, cli-t578

**cli-e583** cli-t574 — Entries a person added to `removed` by hand stay through later builds

**cli-e584** cli-t575 — An object that is still defined but no longer deprecated drops out of
`deprecated` without being recorded as removed

**cli-e585** cli-t576 — A package that never had a deprecation gets no ledger, in its root or in
`dist/`

**cli-e586** cli-t577 — An object removed at its `removeIn` (or later) is not warned about

**cli-e587** cli-t578 — `files` that already ship `dist/` are left alone; a list of single
`dist/` files gets `dist/leyyo.removed.json` once; a package without `files` is not changed

## An application tells coding agents only what it is (2026-11-29)

**Situation.** The orders service and its admin UI are applications: nothing installs them and no
one writes code against their exports. A detailed `llms.md` of their README, API and signatures
only fills the context of an agent that wanted to know what they are.

**In NestJS.** Nothing writes documentation for agents; each project writes its `llms.txt` by hand,
or has none.

**What Leyyo offers.** `leyyo build` writes `dist/llms.md` by the type keyword of the
package.json (the leyyo `llm.1.1`–`llm.1.3`). A library (`x-be-component`, `x-js-component`,
`x-nj-component`, `x-ng-component`) keeps the detailed form. An application (`x-bare-app`,
`x-nest-app`, `x-ng-app`) or a monorepo root (`x-monorepo`) gets a short one: the name, the version
and a one-paragraph definition, its package `description`, else the first paragraph of its README.
A package with no type keyword gets the detailed form and a `package.json warning: ...` line; so
does a short one that has neither a description nor a README paragraph. The build still passes.

**What it brings.**

- An agent reads a few lines about an application and the full reference only for the libraries
  it codes against.
- A package that forgot its type keyword is pointed out at every build, not missed.

**cli-u597** cli-t589, cli-t590, cli-t591

**cli-e598** cli-t589 — Without a description the first paragraph of the README stands in; a
heading, a list, a fence or a comment is never taken as the definition

**cli-e599** cli-t591 — With no type keyword (only `x-mr-child`, or an unknown `x-` keyword) the
form is the detailed one, with a warning; a short form without any definition holds only the name
and the version, with a warning

## A coding agent reads the docs of the versions installed (2026-12-18)

**Situation.** The orders service adds `@leyyo/sql` and later moves `@leyyo/core` to a new major.
An agent working on it knows the packages from what it saw before, maybe an older version, and
writes code against an API that changed.

**In NestJS.** Nothing points an agent to the docs of the installed versions; `AGENTS.md` is
written by hand and goes stale when a package is added or raised.

**What Leyyo offers.** `leyyo add` and `leyyo update` list, in the application's `AGENTS.md`, the
`dist/llms.md` of every `@leyyo/*` package the project names and has installed, with its version,
between `<!-- leyyo:llms:start -->` and `<!-- leyyo:llms:end -->`. The rest of the file stays as
written; `leyyo new` puts the markers under "Documentation of the packages".

**What it brings.**

- The agent reads the docs of the versions that run, and only of the packages the project uses.
- Adding or raising a package keeps the list current without a step to remember.

**cli-u797** cli-t794, cli-t795, cli-t796

**cli-e798** cli-t795, cli-t796 — Without the markers the list is appended at the end; a project
without `AGENTS.md` gets none; a package without `dist/llms.md` or not named in a package.json is
left out; `--dry-run` writes nothing

## Lazy classes that load together share a generated unit (2026-12-23)

**Situation.** A feature of an application is a handful of classes that are never used apart: a
listener, a scheduler and a controller of rentals. Each is `@Lazy()`, so each has a unit of its
own; the first event loads one file, the first request the next, and a developer who wants them
loaded together writes a `defineUnit` by hand and keeps its list of files current.

**In NestJS.** A lazy module is loaded by hand (`LazyModuleLoader.load(() => import(...))`) from
the code that needs it; nothing groups classes from a decorator, and nothing checks the list.

**What Leyyo offers.** `@Lazy({ unit: 'RentalsUnit' })` on each class. `leyyo extract` writes one
`defineUnit` per unit name into `src/leyyo/gen/lazy.ts`, with the files of its classes as entries, and
each record names its unit; the first use of one class loads all of them. A class without the
option is as before.

**What it brings.**

- The list of a unit's files is never written by hand: adding the option to a class adds its
  file, `leyyo extract --check` refuses a module that is out of date.
- The unit is an export (`rentalsUnit`), so a warm-up can load it before the first use.

Edge cases (cli-t848): an `@Isolated()` class cannot share a unit; a plain name needs the
package's namespace; an FQN taken by a hand-written entry, two units with the same last part and
an export name taken twice are problems of `leyyo extract`.

The whole path is proven on an application of `leyyo new` installed from the registry (cli-t869):
the generated module compiles, passes the project's own `leyyo extract --check`, and the built server
mounts the routes of two lazy controllers of one unit from their records and loads them on a call.

**cli-u859** cli-t847, cli-t848, cli-t869

## An application's own commands: generated, and listed (2026-12-23)

**Situation.** An application needs jobs run by hand or by a pipeline with its config and its
connections: import a file, rebuild an index. `@Command` of `@leyyo/core` gives them
(`node dist/main.js import-users --file users.csv`); the developer still writes the class and its
options DTO by hand, and nobody sees which commands an application has without starting it.

**In NestJS.** `nest-commander` adds commands through a second entry and a `CommandFactory`;
`nest generate` has no kind for them and nothing lists them without running the application.

**What Leyyo offers.** `leyyo generate command import-users --fields file:text,batchSize:integer=100`
writes `src/commands/import-users.command.ts`: the options DTO, the `@Command` class with `run()`
and its test. The manifest reads `@Command` classes as entries of kind `command`, and
`leyyo list command` shows each with its description and its options, as `--help` writes them,
read from the sources.

**What it brings.**

- A command starts from a file that already follows the rules (name, folder, FQN, test).
- The commands of an application, or of every workspace of a monorepo, in one table or as JSON
  for a pipeline, without starting anything.

Edge cases (cli-t853, cli-t854): a name that is not a string literal is listed as `(unknown)`,
an options DTO of another package by its name; `@Command` of another package (a CQRS message) is
no command of the command line.

End to end (cli-t869): in an application of `leyyo new` installed from the registry, the file and
the test of `leyyo generate command` pass the project's check as they are written; the scaffold fails by
its own key until `run` is written; then `node dist/main.js import-users --file x.csv
--batch-size 5` ends with 0 and the options cast (`batchSize: 5`, 100 without the flag), `--help`
with 0, an unknown command and an option that is no integer or is missing with 2.

**cli-u860** cli-t849, cli-t850, cli-t851, cli-t852, cli-t853, cli-t854, cli-t855, cli-t869

## A name of a transport is checked by the rule of its transport (2026-12-23)

**Situation.** A service names topics, queues, channels and MQTT topics in decorators. Each
transport has its form: a broker topic is `orders.order-created`, an MQTT topic
`devices/AB12/telemetry`, and each platform has a wire form of its own behind them (a stream of
NATS, a subscription of Google Pub/Sub, a `$share` filter of MQTT). A wrong name is found when the
application starts, or, when it is a name a platform accepts, never: `orders.order_created`,
`orders.order-created.v1`, a consumer group written whole as the purpose.

**In NestJS.** A pattern is any string (`@EventPattern('order_created')`); nothing checks it, and
its form follows the transport's library.

**What Leyyo offers.** One check, `transportNames` of `@leyyo/cli-manifest/names`, run by
`leyyo generate` (it refuses the name before it writes a file), by the ESLint rule
`leyyo/topic-name` in the editor and CI, and by `leyyo doctor` through that rule. It reads the
logical name, the one written in the code, by the rule of its transport and never by a driver:

| What                                | Its form                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| a broker topic, a channel, a queue  | `<domain>.<name>`: lowercase kebab-case segments joined with dots, never `_` or `/`                                       |
| a broker topic, besides             | no version but a last `v2`, `v3`, ... (`dataVersion` carries it); never `leyyo.`; `.dlq` only where a listener reads it   |
| an MQTT topic or filter             | `<domain>/<level>/...`: a kebab-case domain, levels that may hold ids; `+` and `#` only in the filters of a subscriber    |
| the `purpose` of a listener         | one kebab-case name: the library makes the group `<service-name>.<purpose>`, the driver its queue or subscription from it |
| the `group` of an MQTT subscription | one kebab-case name; the driver writes the `$share/<group>/...` filter                                                    |

```text
$ leyyo generate producer Order --events orders.order-created.v1
The topic 'orders.order-created.v1' is not <domain>.<event-name> without a version (only a last v2, v3, ... may stand; never v0 or v1) (nam.9.1)
  fix: Give the version as dataVersion on the same topic ('orders.order-created'); end the topic with v2, v3, ... only for ...
```

**What it brings.**

- The same answer in the generator, the editor, CI and the doctor, before the application starts.
- A name is written once, for the transport; moving a broker from Kafka to Google Pub/Sub changes
  no name in the code, since no check ever knew the driver.
- Every refusal names its rule and the fix, with the right name when it can be derived
  (`Orders.OrderCreated` → `orders.order-created`, `devices.telemetry-read` for MQTT →
  `devices/telemetry-read`, `billing-service.invoice-generator` as a purpose →
  `invoice-generator`).

**Why it follows the base packages.** `@leyyo/broker`, `@leyyo/pubsub` and `@leyyo/mqtt` refuse
these names at start, so the check says nothing they would not: the levels of an MQTT topic after
its domain are free, as `mqttTopic` takes them, since they hold ids; a listener may read a
`<topic>.dlq`, as `subscribe` allows. Two places are stricter here: a segment starts with a letter,
and a version out of place, which the broker only warns about so that topics in use keep working,
is a finding of the lint and a refusal of the generator, where the name is still new.

**cli-u877** cli-t866, cli-t867, cli-t868

## A generated remote takes plain values for format inputs (2026-12-23)

**Situation.** A contract names a checked type in an input: `rider: Email` of `@leyyo/rule-types`.
The caller of the remote holds a plain `string`, and the service checks what arrives whatever the
caller's types say; a remote written as `extends OrderApi` still asks every caller for the brand,
so each call carries a cast (`'ada@velo.example' as Email`).

**In NestJS.** There is no remote of a contract: a client is written by hand (`HttpService`, a
generated OpenAPI client), with the types its author gives it.

**What Leyyo offers.** `leyyo generate remote Order` (and `leyyo generate resource`) writes the remote over
`remoteContract.of` of `@leyyo/http`: the inputs of its calls without the brands of their formats,
the answers with them.

```ts
import { config } from '@leyyo/core';
import { Remote, remoteContract } from '@leyyo/http';
import { OrderRemoteConfig } from './config/order-remote.config.ts';
import { OrderApi } from './order.api.ts';

/** Calls `OrderApi` of the order service. */
@Remote({ baseUrl: () => config.get(OrderRemoteConfig).baseUrl, timeoutMs: 5000 })
export class OrderRemote extends remoteContract.of(OrderApi) {}
```

- `remoteContract` is exported from `@leyyo/http` 2.0.66 on. A package without the dependency gets
  the note `npm i @leyyo/http@^2.0.66`; one whose range accepts an older version (`^2.0.52`) gets
  a note to raise it. `*` (a link of a monorepo) and `workspace:` are left as they are.
- The manifest reads both forms alike: `leyyo list remote` names the contract `OrderApi` for
  `extends OrderApi` and for `extends remoteContract.of(OrderApi)`, and the decorator checks follow
  the contract's class decorators through the call. Another call after `extends` stays as written.
- The generated body is empty, and the generator never writes a route again in a remote. A route
  written again to decorate it (`@Timeout` of `@leyyo/core`) cannot stand in a class that extends
  `remoteContract.of(...)` (TS2425: a method over a mapped member); it goes into a class between
  the two, `class OrderCalls extends OrderApi { ... }`, and the remote extends
  `remoteContract.of(OrderCalls)`. The manifest then names `OrderCalls` as the remote's contract.
- A remote written as `extends OrderApi` keeps working: the brands are asked for there.
- Only the brands of formats are taken off (`Format` and `Constrained` of `@leyyo/rule-types`:
  `Email`, `Uuid`); a brand of the project (`type OrderId = string & { readonly [orderId]: true
}`) is still asked for, so a plain `string` or a `UserId` is refused where the contract names an
  `OrderId` (decided by the user, 2026-12-23, todo cli-884). The generated file is the same; the
  rule is in `Unbranded` of `@leyyo/rule-types`, which `@leyyo/http` takes as a peer dependency.

**cli-u879** cli-t880, cli-t881

## A new application knows the platform it deploys to (2026-12-23)

**Situation.** An application goes to Fly.io, Heroku, Railway or Render. Each puts a proxy in
front of it and writes the client's address into a header of its own (`Fly-Client-IP`,
`X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP`). Nothing fails when the application does not
know it: every call simply comes from one address, the proxy's, and the rate limit, the IP rules
and the access log are wrong from the first deployment on. The developer finds out in production.

**In NestJS.** `nest new` knows no platform. The developer sets `trust proxy` of Express (or
`trustProxy` of Fastify) from the platform's docs or a blog post; `app.set('trust proxy', true)`,
the usual answer, believes the header from any client that reaches the application. Nothing
checks the project against the platform it deploys to.

**What Leyyo offers.** `leyyo new my-api --platform fly` (with any template that starts a server)
writes `import '@leyyo/platform/fly';` into `src/main.ts`, adds `@leyyo/platform` and
`@leyyo/caller-ip` to the dependencies, `src/caller-ip.ts` (the reader of the header, added for
every call, with its country lookup and its 100 MB of address data off by default) and a section
to the README: the preset names the header for `@leyyo/caller-ip` and
trusts no proxy, because none of these platforms publishes the addresses of its proxy, so the
deployment sets `CALLER_IP_TRUSTED_PROXIES`. The platforms are those of `platformCatalog` of
`@leyyo/platform` with a preset; another name is refused with the list.

`leyyo doctor` runs on an existing application the checks its start runs, before the deployment,
and names the start warning each stands for. A deployment file of the platform in the folder
(`deployFiles` of its entry in the catalog: a `fly.toml`, a `Procfile`, a `railway.json`, a
`render.yaml`), or the platform's variable where doctor runs (a build on the platform), without
the import of the preset, is `leyyo.platform.preset.missing`, which `--fix` repairs. A preset
imported while no source imports `@leyyo/caller-ip` is `leyyo.platform.preset.unread`: the preset
changes nothing, and doctor says to install the package (when it is not a dependency) and to add
its reader, or to remove the preset. A last warning, `leyyo.platform.proxy.untrusted`, reminds
that the caller's address is the proxy's until `CALLER_IP_TRUSTED_PROXIES` is named in the
deployment file or set where doctor runs, and says what to set it to.

Doctor answers these from every place the application itself would read, without running it
(common-2069). The key also counts when a file of `config/` gives it or a `config.preset(...)`
does, in the application's sources or in a company library of its dependency tree: a company that
gives the address of its proxy once, in the library every service installs, gets no reminder in
any of them. The reader counts when another package brings `@leyyo/caller-ip`
(`@leyyo/caller-limit`, a company library) and a source imports that package; a preset counts
when a library imports it. What doctor cannot know without a run, it says as such: with a
`config.preset(companyValues())`, own config sources, a config package or a config file whose
section path no manifest names in the project, the reminder reads "`CALLER_IP_TRUSTED_PROXIES` is not seen statically"
and names that source, never "missing". The same reading serves the other checks of doctor that
ask for a config key or a loaded package: the GraphQL host, `PROPAGATION_MAX_BYTES` of the
baggage budget, `LOG_LEVELS_CALL` and the transport exceptions.

- A team that keeps its values in `config/production.json` in the shape of its config server,
  `{ "acme.net": { "trusted-proxies": ["10.0.0.0/8"] } }`, is read as well: the manifest of the
  package that declares the section carries its path and the key of each `@ConfigKey` field, so
  doctor names the key such a value fills, with the file and `acme.net.trusted-proxies` as its
  place, and no longer answers "not seen statically" for a file it can read whole (cli-t977,
  cli-t978, cli-t979, cli-t980). A path no manifest names still does: a package built before
  the manifest carried paths shows that until its next build.
- One run of doctor reads each package once, whatever number of keys its checks ask for
  (cli-t981).

```bash
leyyo new my-api --platform fly
cd my-api && npm install && npx --no-install leyyo doctor
# leyyo.cli.platform src/main.ts Fly.io: the platform publishes no address range for its proxy ...
```

**What it brings.**

- The wrong caller address is said on the developer's machine and in CI, not found in production.
- The header comes from the platform's own documentation through one catalog, which the start
  warning, the CLI and the docs read; the CLI repeats none of it.
- No preset and no command trusts a guessed range: the one value that decides whom to believe is
  left to the deployment, and the reminder stays until it is named.
- A warning of doctor is never wrong by what doctor did not read: a value given in a config file
  or in a library's preset ends it, and a source only a run shows turns it into "not seen
  statically".
- A preset that nothing reads is said before the first deployment too: the generated application
  reads it from the start, and an application that got its preset by hand is told what is missing.
- The warnings never fail `leyyo doctor`: a project that sets the variable in the platform's
  dashboard, which doctor cannot see, is not blocked.

**cli-u895** cli-t885, cli-t886, cli-t887, cli-t888, cli-t889, cli-t890, cli-t891, cli-t892, cli-t926, cli-t927, cli-t928, cli-t929, cli-t930

## The services of a monorepo run together with one command (2026-12-23)

**Situation.** A monorepo holds an orders service, a billing service and the web API that calls
both. To try one screen the developer opens three terminals, starts Postgres and Redis, starts
each service, finds that two of them want port 3000, and edits the `.env` of the web API until
`ORDER_REMOTE_BASE_URL` points at the port orders happened to get. The next developer does it
again.

**In NestJS.** `nest start <project>` runs one application of a monorepo; several are run with
`concurrently`, `npm-run-all` or a `docker-compose.yml` the team writes and keeps. Nest has no
remote of a contract, so nothing knows which service calls which; the addresses are `.env` values
kept by hand. The servers are the team's compose file too.

**What Leyyo offers.** `leyyo dev` at the root of the monorepo (or `leyyo dev orders web` for
some of them) gets the servers of all the services ready, each container once, checks that no two
services listen on one port, gives every service the local URL of the services its remotes call
and runs all the `dev` scripts in one terminal.

```bash
leyyo dev
# INFO  leyyo.cli.Dev  address  service=web key=ORDER_REMOTE_BASE_URL value=http://127.0.0.1:8041
# orders | INFO  leyyo.server  listening  port=8041
# web    | INFO  leyyo.server  listening  port=8042
# web    | GET /orders 200 12ms
```

- The address is found from the code: the remote reads `config.get(OrderRemoteConfig).baseUrl`,
  the section's key is `ORDER_REMOTE_BASE_URL`, and the one service whose controller serves
  `OrderApi` is where it points. A call the code does not show so is named once in the caller's
  package.json: `"leyyo": { "dev": { "calls": { "BILLING_URL": "billing" } } }`.
- The address goes into the environment of the process, not into `.env`; a value the developer
  set in `.env` (a staging service) stays and is reported.
- Two services on one port are an error that names both, before a container or a process starts.
  When the cause is a `.env` nobody copied (the service has a `.env.example` with its port and
  no `.env`, so it would listen on its default), the error names the file to copy.
- A service that ends is reported with its exit code; the others keep running. Ctrl-C stops them
  all, each given time to drain; the containers stay for the next run. `--restart` starts a
  service that failed again, after 1 s, 2 s, 4 s ... up to 30 s; without it nothing is started
  again, so a broken script shows its error once instead of in a loop.
- A service starts after the services it calls answer on their ports, so the web API's first
  call does not meet an orders service that still boots. The order is read from the same
  remotes as the addresses; a cycle and a service that is slow to answer are warnings, never a
  stop. A port that answers before its service was started (an earlier run still there,
  another program) is named too, instead of counting as "ready" for those that wait.
- Each process gets `OTEL_SERVICE_NAME` (its package name without the scope), so the traces of
  the dashboard carry the names of the services, not one name for all.
- A service the web API calls that is not part of the run (billing lives in another
  repository) is named in the start summary with the variable to set
  (`not in the run; no address given  service=web key=BILLING_REMOTE_BASE_URL`), instead of a
  first call that fails against an empty address.
- Inside the folder of one application, with `-w` or with one name, `leyyo dev` runs that one
  service as before.

**What it brings.**

- One command and one terminal instead of a terminal per service and a wiki page of ports.
- The addresses between services cannot go stale: they are computed on every run from the ports
  the services really have.
- The servers are shared as in production-like setups, one Postgres for the services that use
  it, never a container per service.
- Nothing new to keep: no compose file of the services, no process file, no second list of who
  calls whom beside the remotes.

**cli-u908** cli-t896, cli-t897, cli-t898, cli-t899, cli-t900, cli-t901, cli-t902, cli-t903, cli-t904, cli-t905, cli-t906, cli-t907, cli-t909, cli-t910, cli-t911, cli-t912, cli-t913, cli-t914, cli-t915, cli-t916, cli-t917, cli-t959, cli-t960, cli-t961

## A manifest says which class it means, across packages (2026-12-23)

**Situation.** A tool reads the manifest of a package to learn what an error extends, which DTO a
route takes, which entity a relation points to. The manifest said `BadRequestError`, `PageQuery`,
`Brand`: names without their package. Two packages may each have a `Plain` or a `BaseJob`, and a
reader that follows `extends` over three packages could only match by name and hope.

**In NestJS.** There is no static description of a package. The Swagger plugin and the CLI read
the TypeScript program of one application; nothing names a class of a library outside it.

**What Leyyo offers.** Every reference of a manifest has one of four forms: `OrderDto` (the same
package), `billing/address#Address` (the same package, when two of its classes have the name), `leyyo.core.BadRequestError` (another namespace, by its FQN), `@leyyo/sql/SqlDriverBase`
or `kafkajs/Kafka` (another package, a class without an FQN). The name is the one the package
exports, whatever alias the import gave it; a subpath stays (`@leyyo/core/testing/TestStage`); a
default export is `@package/default`. `manifestRef` of `@leyyo/cli-manifest` reads them and
resolves one over the manifests at hand.

**What it brings.**

- `leyyo doctor` follows the class decorators a class inherits through the right classes: a
  namesake of another package is another class.
- `leyyo extract` finds the handler an undecorated override takes over from a base class two packages
  up, by the reference of each parent.
- `leyyo dev` gives a service the address of the one that serves the contract its remote imports
  from that service's package; a contract of the same name in a third service is not mistaken
  for it.
- A site or an agent that lists what extends `leyyo.core.ConflictError` asks for one string.
- The form is the one `fields[].type` already has, so a reader learns one rule.

**Why this shape.** No second property (`parentFqn`): two fields that say the same thing drift.
A class without an FQN still needs a name that is unique across packages, and the package with
the exported name is the one every importer already writes. Inside a package a file and a name are
one class, so `src/billing/address.ts` and `src/shipping/address.ts` may each have their `Address`,
as in any TypeScript or NestJS application: nothing is renamed for the manifest, `leyyo list route`
shows which of the two a route takes, and an import from the package is followed to the one its
entry point exports.

**cli-u949** cli-t935, cli-t936, cli-t937, cli-t938, cli-t939, cli-t940, cli-t941, cli-t942, cli-t943, cli-t944, cli-t945, cli-t946, cli-t947, cli-t948, cli-t986, cli-t987, cli-t988, cli-t989, cli-t990

## A service starts without reading its whole manifest (2026-12-23)

**The rule.** A running service reads only the summary at its start; the details of the manifest
are read only when a developer asks for them.

**The problem.** The manifest of a package lists every class, route, field and usage; for a large
package it is hundreds of kilobytes. A service read and parsed it at every start, for two values:
the namespace the package was built with and its project group.

**What the build does.** `leyyo build` writes `dist/leyyo.summary.json` beside the
manifest, from the manifest it has just built: `version`, `package`, `namespace`, `project`, and
nothing else. Both ship in `dist`.

```json
{
  "version": 1,
  "package": { "name": "@acme/orders", "version": "1.2.3" },
  "namespace": { "prefix": "acme.orders", "derivedFrom": "@acme/orders" },
  "project": "shop"
}
```

**What it brings.**

- The start of a service reads a file of a few lines per package, whatever the package holds.
- `leyyo doctor`, `leyyo extract`, `leyyo search`, a site or an agent still read the full manifest,
  when a developer asks.
- The two files cannot drift unnoticed: `leyyo doctor` names a missing or differing summary with
  its fix (the build), and `leyyo publish` refuses to publish such a package.

**cli-u958** cli-t950, cli-t951, cli-t952, cli-t953, cli-t954, cli-t955

## The lists in a README say what the code has (2026-12-24)

**Situation.** The README of a broker driver lists its environment keys. The driver gained nine,
one of them the switch for the wire format of a schema registry, and nobody added them: a reader
takes the list for complete and never finds the switch.

**In NestJS.** `@nestjs/config` reads keys by name wherever the code asks for them, so nothing can
list them; the READMEs are written by hand.

**What Leyyo offers.** `leyyo-build lists workspaces/*` writes the environment keys (inherited and
nested ones too), errors with their status, developer error codes and literals of every package
between two markers of its README, and leaves the rest of the file, and what a person wrote inside
the markers, as it is. `--check` fails and names the stale files with the rows that differ.

**What it brings.**

- A key cannot be missing from the list once the check runs with the others.
- The default of a secret is never in a README.

**cli-u996** cli-t991, cli-t992, cli-t993, cli-t994, cli-t995

## A server knows what a release defines: `leyyo sync` (2026-12-28)

**Situation.** A release adds a config field, renames a secret and brings five new error classes. The
people who set the values and write the translations hear of it when the service fails to start, or
when a user reads an English text.

**In NestJS.** Nothing in the framework knows the list: `@nestjs/config` reads keys where the code asks
for them, translations are files. A team keeps a wiki page or a script of its own.

**What Leyyo offers.** After the publish, the pipeline runs one command over the built packages:

```sh
leyyo sync --all            # i18n, config, secret
leyyo sync config --check   # fails when the server knows something else
```

**What it brings.**

- The new field stands on the server with its type and default before the version is deployed.
- What a person entered there is never overwritten, and what is gone is marked unused, not deleted,
  as the older version still runs.
- A secret is known by its name; its value never passes through the pipeline.

**Why it is shaped this way.** A release step, not something each pod does at its start: the hub tells
what a running service uses, `sync` what a version defines. The routes are leyyo's and name no
product, so a team can put its own server behind them.

**cli-u1134** cli-t252, cli-t1123, cli-t1124, cli-t1125, cli-t1126, cli-t1127, cli-t1128, cli-t1130

## At parity with NestJS

- `leyyo build` is the whole build of a package, like `nest build`: it extracts the types, clears
  `dist`, compiles, copies the assets and writes the manifest; `--minify` runs terser over `dist`
  with the class and function names kept and the source maps written.
- `leyyo start` and `nest start --watch` both run the application in development.
- `--help` on every command prints its description and never runs it.

**cli-u62** cli-t225, cli-t237, cli-t199, cli-t357

## The permissions an application checks (2026-12-30)

**Situation.** An administrator gives a role its permissions and has to know their exact names; a
reviewer wants to see which routes a permission opens.

**In NestJS.** Guards read free texts from metadata; the list is kept by hand in a wiki or a seed
script and drifts from the code.

**What Leyyo offers.** `leyyo list permission` reads every `@HasPermission`, `@HasRole`, `@HasGroup`,
`@RequireScope`, `@Gate` and field rule from the sources, with its resource, its handler and its
route (`--json`, `--md`). A running service tells the same to the central application on the hub
(`security.declared`, `accessCatalog` of `@leyyo/security`).

**What it brings.** The list is the code: a renamed permission is renamed in the list, a name that
is typed wrong in one route stands out next to the right one.

**cli-u1196** cli-t1194, cli-t1195
