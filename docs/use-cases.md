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

## Versions per package, with a guard in the hook (2026-11-14)

**Situation.** In a monorepo of ten packages, a commit touches two. If every package moves
together, users download new versions that changed nothing; if versions are raised by hand, one is
forgotten and the registry refuses the publish, or worse, a change ships under an old version.

**In NestJS.** Nest has no opinion. Changesets asks for a changeset file per change; Lerna has a
fixed or independent mode. None checks at commit time that the changed packages were raised.

**What Leyyo offers.** `leyyo commit` commits what is staged and raises the build number of each
changed package that is not above `HEAD`; `leyyo bump [minor|major|patch|beta|rc|x.y.z]` raises
by a chosen step. The pre-commit hook runs `leyyo guard`, which refuses a commit that leaves a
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

## A publish that proves the package loads (2026-11-07)

**Situation.** A package passed its tests and was published, yet no application could import it:
a named import from a CommonJS dependency worked under Vitest and failed in plain Node.js.

**In NestJS.** `npm publish` publishes what the build wrote; nothing tries to load it first.

**What Leyyo offers.** `leyyo publish` (and every project of the cascade) commits, pushes, tests
and builds, then imports every pending package from its build in a plain
`node --input-type=module` process before anything is published. A failure stops the publish
with `leyyo.cli.publish.load-failed`, naming the package and Node's error. `--dry-run` runs the
build and this check too.

**What it brings.**

- A broken build is caught on the developer's desk, not by the first user of the version.
- Only what the registry lacks is published, so a run can be repeated after a partial failure.

## `leyyo new` and `npm create leyyo` (2026-11-06, `create-leyyo` 2026-11-14)

**Situation.** A new library monorepo needs the same root as all the others: workspaces,
TypeScript, ESLint, Prettier, Vitest, the hook, `.nvmrc`, the banner, the scripts the doctor
expects.

**In NestJS.** `nest new` creates a working application, and does it well. It does not create a
library monorepo set up like the team's other repositories.

**What Leyyo offers.** `leyyo new <name>` creates `<name>-mono` with its base workspace from the
templates of the CLI, runs `git init` with the hooks folder set and writes the banners. Without
installing the CLI: `npm create @leyyo <name>` or `npm create leyyo <name>`.

```bash
npm create leyyo sales -- --scope @acme --github acme
```

**What it brings.**

- A new repository passes `leyyo doctor` on the first day.
- The templates follow the root files of the leyyo monorepos, so a change there is a change of
  the templates, not of forty repositories by hand.

**Why it is shaped this way.** `npm install` is not run (the developer's choice), and `namespace.ts` is
not written, since an unused file would fail the unused-code check; the next steps print
`leyyo g fqn <prefix> -w base`. An application template is planned (below).

## `leyyo generate`: working definitions, texts and tests (2026-11-06)

**Situation.** A developer adds an error class. Besides the class, the team's rules want: a file
named after it in `src/errors`, an FQN, an English text in `en.json`, the export in `index.ts`,
and a test with the next free number. Each of these is forgotten sometimes.

**In NestJS.** `nest g` schematics write controllers, services, modules, guards, pipes,
interceptors, resolvers and whole resources with a spec file, and schematics can be extended.
For errors, DTOs, config, validators or literals they write nothing: an empty class at most, and
no texts.

**What Leyyo offers.** `leyyo generate <kind> <Name>` (`leyyo g`) knows 42 kinds, from `error`,
`dto`, `config`, `validator`, `literal` and `enum` to `contract`, `controller`, `remote`, the
messaging handlers and `workspace`. Each kind writes a definition that works, with its export,
text and test:

```bash
leyyo g error OrderLocked --parent conflict --params orderId:integer,lockedBy
```

```ts
// src/errors/order-locked.error.ts
@ErrorDef({
  message: 'Order locked: {{orderId}}, {{lockedBy}}',
  fqn: FQN.of('OrderLockedError'),
})
export class OrderLockedError extends ConflictError {
  constructor(orderId: number, lockedBy: string) {
    super({ orderId, lockedBy });
  }
  // ... a getter per param
}
```

and `en.json` gets `"OrderLockedError": "Order locked: {{orderId}}, {{lockedBy}}"` under the
package's error root, `index.ts` the export, `test/` a numbered test.

**What it brings.**

- The rules of names, folders, FQNs and texts are followed by construction.
- `leyyo g resource Invoice` writes the contract with its DTOs, the controller and the remote
  client at once; Nest's `resource` has no remote client.
- It never overwrites: a run that would overwrite a file writes nothing. `--dry-run` lists the
  files; written files are formatted with the project's Prettier; a missing dependency is
  reported with its `npm i` line.

## Handlers of every transport generated (2026-11-06, 2026-11-07)

**Situation.** A service listens to Kafka topics, publishes on a pub/sub channel, consumes a job
queue and runs a nightly job. Each transport has its own decorators and naming rules.

**In NestJS.** The schematics write a WebSocket gateway and a resolver; microservice handlers,
queue processors (`@nestjs/bullmq`) and cron jobs (`@nestjs/schedule`) are written by hand.

**What Leyyo offers.** A kind per transport: `listener`, `producer`, `subscriber`, `publisher`,
`mqtt-subscriber`, `mqtt-publisher`, `worker`, `dispatcher`, `scheduler`, `socket`, `grpc`,
`resolver`.

```bash
leyyo g listener Order --events orders.order-created --dto OrderCreated --purpose billing
leyyo g worker WelcomeMail --queues emails.send-welcome --concurrency 5
leyyo g scheduler Invoice --pattern "0 3 * * *"
```

**What it brings.**

- The handler class with a method per topic, channel, queue or message, ready to fill.
- `leyyo doctor` then checks the topic and queue names (`<domain>.<event-name>`) and the file
  suffixes of each kind; `leyyo list events | jobs | schedulers | sockets | grpc` lists them.

## gRPC from code or from a `.proto` (2026-11-11)

**Situation.** A team wants gRPC without hand-writing `.proto` files, while another team already
has `.proto` files and wants typed DTOs from them.

**In NestJS.** `@nestjs/microservices` serves a `.proto`; the types come from ts-proto or
`protoc` plugins, set up by hand.

**What Leyyo offers.** Both directions. `leyyo g grpc-api Order --package orders.v1 --methods
getOrder,watchOrders:server` writes a code-first contract whose test writes the `.proto`;
`--from-proto <file> --service-from <gen file>` binds a contract to an existing `.proto`, with a
DTO per message and a literal per enum. `leyyo proto` runs `buf generate` and `buf lint`;
`leyyo proto init` writes `buf.yaml` and `buf.gen.yaml`.

**What it brings.**

- A contract in TypeScript is the source of truth, and the `.proto` follows it.
- An existing `.proto` is still served and called with DTOs, not raw message types.

## A GraphQL schema kept as it is: `leyyo g graphql --from` (2026-11-19)

**Situation.** Velo's catalog runs on Apollo Server with an SDL its web shop and partners rely on,
and it is a subgraph of the shop's supergraph. Moving it to Leyyo must not change a single type,
field or argument the clients see, or the composition with the other subgraphs.

**In NestJS.** `@nestjs/graphql` in schema-first mode reads the SDL at runtime and generates
TypeScript typings (classes or interfaces) from it; the resolvers are written by hand, and nothing
checks that they still answer every field of the SDL.

**What Leyyo offers.** `leyyo g graphql Catalog --from schema.graphql` writes the code once: a DTO
per object, interface and input type (`@GraphqlName` keeps each name), a literal per enum, the
unions with their members told apart by `__typename` (`graphqlUnions.name`), a resolver of the root
fields and one per type whose fields take arguments, the federation directives as the decorators of
`@leyyo/graphql-federation` (a reference resolver for every resolvable `@key`), and a test that the
schema of the code breaks nothing of the SDL (`graphqlSdl.breakingChanges`).

**What it brings.**

- The SDL stays the contract: its test fails on a field, an argument, a type or an enum value the
  code no longer serves.
- Scalars come back as formats (`graphqlScalars.typeOf`): `Long` is `bigint`, `Email`
  `leyyo.core.Email`, `Int` an integer with GraphQL's 32-bit limits; a scalar no format names is
  `unknown` with a `TODO(leyyo-sdl)`, never a silent `string`.
- What the SDL cannot carry is listed after the run, never guessed: lengths and patterns, an enum
  value that is not UPPER_SNAKE, a type that implements several interfaces, a nested `@key`.

**Why it is shaped this way.** The resolver fields are nullable at their top (an error nulls only
that field), so the test checks breaking changes, not printed equality (the user, 2026-11-19). The
SDL is read by the project's own `graphql` and `@leyyo/graphql` in a process of their own, so the
CLI depends on neither.

## `leyyo doctor` (2026-11-06)

**Situation.** Thirty repositories drift apart: a missing license, an old script, no hook, a
banner out of date, an error without an English text, a config class outside `src/config`, a
package that can be loaded twice. Reviews catch some, by luck.

**In NestJS.** Nothing comparable. ESLint checks code, not the setup of a repository.

**What Leyyo offers.** `leyyo doctor` checks the mechanical rules of the project and, from the
static manifest of its packages, the rules of its code. Each problem names its rule and file;
`--fix` fixes what it can. `leyyo-all doctor` runs it everywhere.

```bash
leyyo doctor --fix
```

**What it brings.**

- Setup: keywords, package.json fields and scripts, `.gitignore`, the hook, `.nvmrc`, banners,
  `src/assets`, the package guard against a second copy.
- Code: missing English texts, files not named after their class, config outside `src/config`,
  duplicate FQNs across packages, decorators on the wrong target or repeated, a required class
  decorator missing, conflicting decorators, an unawaited `import()` in a lifecycle hook, topic
  and queue names, empty `@Field()`s.
- Size warnings (`leyyo/max-endpoints`, `leyyo/max-methods` of `@leyyo/cli-eslint`, run by the
  project's own ESLint with its limits and disable comments) that never fail the command.
- A rule the team adopts is enforced in every repository by the next `leyyo-all doctor`.

## The static manifest and `leyyo list` (2026-11-06)

**Situation.** A developer wants to know which errors a package throws, with their status and
texts, or which config keys a service reads with their env names, defaults and secrets. Importing
the application to ask it misses lazy units and runs side effects.

**In NestJS.** Compodoc documents classes; the Swagger CLI plugin reads DTOs for OpenAPI. Neither
lists errors, config keys or literals.

**What Leyyo offers.** Every build ends with `leyyo-build manifest` (from `@leyyo/build`), which
reads the sources with ts-morph, without running them, and writes `dist/leyyo.manifest.json`.
`leyyo list` reads the manifests of the project and, with `--deps`, of its dependencies:

```bash
leyyo list errors --md      # FQN, parent, status, message, missing translations
leyyo list config           # keys, env names, types, defaults, secrets
leyyo list routes
```

**What it brings.**

- Errors, literals, enums, entities, config, routes, services, events, jobs and more, as a
  table, JSON or Markdown for the docs.
- The manifest ships with the package, so checks across packages (a duplicate FQN, a decorator
  from a dependency used on the wrong target) work without its sources.
- `@leyyo/build` needs only the light reader `@leyyo/cli-manifest`, not the engine of the CLI.

**Why it is shaped this way.** Decorators a helper creates at run time are not seen statically;
the core writes its built-in decorators statically (`builtin(...)`) so the manifest sees them.

## `leyyo fill`: the type of an empty `@Field()` (2026-11-14)

**Situation.** `@Field('Record<string, company.OrderObject>') totals!: Record<string,
OrderObject>` says the type twice, and the two copies drift.

**In NestJS.** The Swagger CLI plugin reads TypeScript types for OpenAPI at build time, and
class-validator decorators are still written by hand per field. Nothing writes the type into the
validation metadata.

**What Leyyo offers.** The developer writes `@Field()`; `leyyo fill` writes the type expression
from the TypeScript type, with FQNs for names defined here or in a dependency. It also fills an
empty `@Input()` from a method's first parameter and `@Output()` from its return type.

```ts
@Field() totals!: Record<string, OrderObject>;
// after leyyo fill
@Field('Record<string, company.OrderObject>') totals!: Record<string, OrderObject>;
```

**What it brings.**

- One source for a field's type; `?` becomes `| undefined`, `Date` becomes `date`, type
  parameters of the class reach `@Dto()`.
- A narrower type written by hand stays; one that does not fit is reported, replaced only with
  `--update`. `--check` fails in CI while a type is open or wrong.
- `leyyo-build manifest` fails on an empty `@Field()`, as the class would fail when loaded.
- Classes a rule builds (`defineRule(fqn, (o, Base) => { class CrudApi extends Base {} })`) are
  filled too, where their types are fixed; a field typed by the rule's own parameters is left to
  the developer (2026-11-18).

## Rules said twice: warnings of `leyyo gen` and `leyyo fill` (2026-11-18)

**Situation.** A field is `PlainText<{ max: 200 }>` and still carries `@Trim()`, `@IsNotEmpty()`
and `@MaxLength(200)`, copied from older code. Nothing breaks, but the rules drift: someone raises
the format's limit and the old decorator still cuts at 200.

**In NestJS.** class-validator decorators are stacked by hand; no tool knows that one implies
another.

**What Leyyo offers.** `leyyo gen` and `leyyo fill` warn on a rule the field's format already
covers, on a limit given by a format option and by a rule, and on two rules that are the same.
Whoever writes a rule or a format says how it relates to others (`covers`, `coveredBy`, `sameAs`
of `defineValidator`; `ruleRelations.equate` / `cover` for rules of other packages), and the
manifest of a package carries the relations, so the CLI sees them also for packages it does not
import.

```text
name: leyyo.rule.Trim: the format leyyo.core.PlainText already covers it
title: leyyo.rule.MaxLength: max of leyyo.core.PlainText gives the same limit
```

**What it brings.**

- Each rule is said once, so changing it changes the field.
- The relations live with the rules and formats, not in a table of the CLI.
- Nothing of it changes what runs; the warnings only clean the code.

## `leyyo gen`: type records in `types.json` (2026-11-15)

**Situation.** The runtime needs to know the shape of a class (for validation, documents and the
front end), and TypeScript erases it.

**In NestJS.** The Swagger CLI plugin and typia or nestia read types at build time, each for its
own purpose. typia is strong here; its records are not shared with the rest of the framework.

**What Leyyo offers.** `leyyo gen` writes `src/assets/leyyo/types.json`: a record per `@Infer`
class, each public field with the type expression of its TypeScript type and names as FQNs, plus
exported shapes and handler signatures.

```ts
@Infer()
@Fqn(FQN.of('Order'))
export class Order<T> {
  tax!: TaxNumber; // Format<'com.acme.IsTaxNumber'>
  note?: string;
  lines!: OrderLine[];
  meta!: T;
}
// types.json: "com.acme.sales.Order": { params: ['T'], fields: {
//   tax: { type: 'com.acme.IsTaxNumber' }, note: { type: 'string | undefined' },
//   lines: { type: 'com.acme.sales.OrderLine[]' }, meta: { type: 'T' } } }
```

**What it brings.**

- Types written once in TypeScript serve validation, documents and the front end.
- `--check` fails while the file is stale; `--watch` rewrites it after every change of `src`.
- Formats (`Iban`, any `Format<'F'>`), JSDoc `@deprecated`, `@example` and `@since`, and the
  `leyyo.fill` settings (`ignore`, `replace`) of package.json are carried into the records.

**Planned.** The rest of the type reflection: `doctor` offering `@Infer` where a record matches its `@Field`s and removing redundant validators
(todo [16]), and the types of libraries without records (todo [17]).

## `leyyo codemod formats` (2026-11-17)

**Situation.** The core replaced the built-in names `text` and `integer` with the formats
`leyyo.core.PlainText` and `leyyo.core.Integer`. Every `@Field` of every repository had to change.

**In NestJS.** Nest publishes migration guides; code changes are done by hand or with a codemod a
team writes itself.

**What Leyyo offers.** `leyyo codemod formats [--dry-run]` rewrites `text` and `integer` in
`@Field`, `@Input` and `@Output` (also inside `List<text>`), which cast the same way.

**What it brings.** A breaking rename in the core reaches every repository in one command per
repository, checked first with `--dry-run`.

## `leyyo info` and `leyyo update` (2026-11-06)

**Situation.** An application runs with two copies of the core, because one package pinned an
old range; nobody sees it until a registry or a decorator behaves twice.

**In NestJS.** `nest info` prints the installed versions of the Nest packages; `npm outdated` and
npm-check-updates show newer versions. None counts the copies.

**What Leyyo offers.** `leyyo info` lists every `@leyyo` dependency: where it is named, with which
ranges, its installed copies in every `node_modules`, and the registry version; it warns on a
range the registry version is outside of and on a second copy. `leyyo update` raises those ranges
to `^<version>` (links `*` stay) and runs `npm install`.

**What it brings.** Second copies and stale ranges found before they cause a bug; `--scope @x`
works for a company's own scope too.

## `leyyo add` and `leyyo start` (2026-11-06)

**Situation.** Adding a leyyo package to a component and to an application are different: a
component takes it as a peer (and dev) dependency, an application as a dependency, and its own
`@leyyo` peers must come too.

**In NestJS.** `nest add` runs a package's schematic, which can also edit the code; it is more
powerful than `leyyo add`. `nest start --watch` runs the application.

**What Leyyo offers.** `leyyo add <name[@range]>` adds the package in the right section with its
missing `@leyyo` peers and prints how to attach a provider; it never edits `main.ts`.
`leyyo start` runs the application's `dev` script, `--prod` builds and runs `start`;
`--migrate` and `--seed` start it with the `*_MIGRATE_ON_START=true` / `*_SEED_ON_START=true`
of every area (`SQL_`, `DOCUMENT_`), so the migrations and seeds of `@leyyo/sql-migrate` and
`@leyyo/document-migrate` run at bootstrap (2026-11-18, the document area 2026-11-20).

**What it brings.** The dependency rules (peer in components, one copy in the application) are
followed without thinking about them.

## Starting a service with its database, cache and a trace dashboard in one command (2026-11-18)

**Situation.** A developer opens a service for the first time. It needs PostgreSQL and Redis; the
team keeps a catalog of containers with their names, ports and passwords, but each one has to be
pulled, run or started by hand, the values copied into `.env`, and traces are invisible on the
desk because nothing collects them.

**In NestJS.** The Nest CLI starts the application only (`nest start --watch`). Teams add a
`docker-compose.yml` per repository, which gives every repository its own copy of the same
servers (and their ports clash), or .NET-style orchestrators outside the Node.js world. A trace
viewer is set up by hand.

**What Leyyo offers.** `leyyo dev` in the service. Its driver packages name the servers
(`@leyyo/sql-postgres` -> `my-postgres`, `@leyyo/cache-redis` -> `my-redis`); the CLI's copy of
the docker catalog says how to run each. A missing image is pulled, a missing container run, a
stopped one started, and each is waited for until it answers; a container is never stopped or
removed, since other projects share it. The missing variables of the drivers go into `.env`,
values the developer set stay. The Aspire Dashboard starts next to them, and the service runs as
`leyyo start` runs it with `OTEL_EXPORTER_OTLP_ENDPOINT` pointing at the dashboard, so the traces
of `@leyyo/app-otel` show up at `http://localhost:18888`. Ctrl-C stops the service; the
containers stay for the next start. `--dry-run` shows the docker commands and the `.env` changes
first; `~/.leyyo/dev.json` and `leyyo.dev` of package.json change a port, a password or the list
of servers.

```bash
leyyo dev --dry-run   # what it would run and write
leyyo dev             # servers, .env, dashboard, then the service in watch mode
```

**What it brings.**

- One command from a fresh clone to a running service with its servers and traces.
- One shared container per server across projects, named and configured like the team's
  catalog, instead of a compose file per repository.
- A port of the application that collides with a server's host port stops the start, before
  anything runs.

**What Leyyo plans.** Several services together: a monorepo's applications or a playbook's
services, their addresses given to each other and their logs merged (todo [22]).

## `leyyo run`: tasks of an application

**Situation.** An application has one-off jobs: create the schema, import a file, rebuild an
index. They need the application's config and connections, but no server.

**In NestJS.** nest-commander or a standalone application context (`NestFactory
.createApplicationContext`) with a script per job.

**What Leyyo offers.** `leyyo run <task> [args]` starts the application with the task (`tasks` of
`@leyyo/core`): it opens its connections, runs the task and exits. Without a task it lists them.

```bash
leyyo run entity.schema
leyyo run orders.import --count 5 -m note   # the words after the task are its own
leyyo migrate --mysql reports               # leyyo run sql.migrate --mysql reports
leyyo seed                                  # leyyo run sql.seed: every connection
leyyo migrate document --mongodb            # leyyo run document.migrate --mongodb
```

**What it brings.** Jobs run with the same config, connections and lifecycle as the application,
without a second entry point.

## Commands the packages bring: `openapi`, `asyncapi`, `template`

**Situation.** Writing the OpenAPI document needs the HTTP packages of the project; a CLI that
carried every area's code would be huge and tied to their versions.

**In NestJS.** The Swagger document is written by code in `main.ts` or a script; there is no CLI
command for it.

**What Leyyo offers.** A package declares its commands in its package.json
(`"leyyo": { "cli": { "entry", "commands" } }`); the CLI finds them among the project's
dependencies and runs them in the project's folder with the project's own packages.

```bash
leyyo openapi --out docs/openapi.json     # from @leyyo/doc-openapi
leyyo asyncapi --out docs/asyncapi.json   # from @leyyo/doc-asyncapi
leyyo template preview welcome --lang tr  # from @leyyo/template
```

**What it brings.**

- A thin CLI that grows with the packages a project uses; versions never disagree.
- A project without the package is told what to add (`leyyo add @leyyo/doc-openapi --dev`).

## `leyyo texts export` and `send` (2026-11-12)

**Situation.** The texts of a service (error messages, literal values, entity fields) must reach
the text server so translators can work on them.

**In NestJS.** nestjs-i18n reads translation files; collecting the texts from the code is done by
hand.

**What Leyyo offers.** `leyyo texts export --languages en,tr` writes the texts of the project as
catalog files, from `assets/i18n` and the sources, empty where no text is known. `leyyo texts send
<dir> --url <server>` adds to a text server only the texts it lacks, never overwriting one.

**What it brings.** Every error, literal and field reaches the translators without a list kept by
hand, and a translation already made is never lost.

## `leyyo caches`

**Situation.** tsc, ESLint and Prettier turn on Node's compile cache, which keeps a folder per
Node.js version and never removes anything; the temp folder of a machine grew by a copy per tool
and project.

**What Leyyo offers.** Every command the CLI starts shares one compile cache folder;
`leyyo caches` shows its size and the `leyyo-*` temp folders, `--apply` removes the stale ones.

**What it brings.** A developer machine that does not fill up quietly.

## Editor support: `@leyyo/cli-eslint`, `cli-schemas`, `cli-ts`, `leyyo editor` (2026-11-18)

**Situation.** The doctor finds a file named `order.ts` for a service, a topic `Orders.Created` or
a developer error key with a capital letter after the code is written; the editor should show it
while typing, with a fix where one is safe. The texts and `cluster.yaml` are typed by hand without
completion, and the repository commands are typed in a terminal.

**In NestJS.** Generic TypeScript and ESLint support; nothing knows Nest's own conventions, and
its config files have no schemas.

**What Leyyo offers.** `@leyyo/cli-eslint` has the mechanical rules of single files:
`leyyo/file-name`, `leyyo/config-folder`, `leyyo/hook-import`, `leyyo/topic-name`,
`leyyo/developer-error-key`, `leyyo/developer-warning-key` and `leyyo/prefer-fqn-of`, with a fix
where the meaning cannot change (the case of a key) and a suggestion where it could (a topic, an
awaited import, `FQN.of('Name')` with its import). `leyyo doctor` runs them with the project's
ESLint and `--fix` writes their fixes. `@leyyo/cli-schemas` has JSON schemas of the texts, the
settings and `cluster.yaml`, and `leyyo editor` maps them in VS Code and IntelliJ (with a schema of
the project's own `@Settings` classes) and writes tasks and run configurations for `leyyo commit`,
`bump`, `publish` and `leyyo-all`, merged into the developer's files. The TypeScript language
service plugin `@leyyo/cli-ts` works inside the editor's own TypeScript: in `FQN.of('…')` it
completes the class or definition name, in `@Fqn('…')` the prefix of `defineNamespace` with it; it
warns when the FQN of a class ends with another name (with a fix), when an FQN is defined twice in
the package (which fails only at runtime otherwise), and when `FQN` is used without `src/namespace.ts`,
with the quick fix "add FQN" that runs `leyyo generate fqn`; `leyyo editor` adds it to the tsconfig.
An area package brings its own completions, diagnostics and fixes by naming a module in
`"leyyo": { "editor" }`, loaded from the project's `node_modules`. The areas bring theirs (todo
[9], 2026-11-18): context field types and config keys (`@leyyo/core/editor`), error texts and text
keys (`@leyyo/common-i18n/editor`), a contract method a controller does not serve
(`@leyyo/server/editor`), entity field and action names (`@leyyo/entity/editor`) and a gRPC
contract against its `.proto` (`@leyyo/grpc/editor`); their stories are in those repositories.

**What it brings.** The same findings in the editor, in `leyyo doctor` and in CI, since all three
run the same rules; completion in the files leyyo reads; the release commands one click away.

## Size limits in ESLint (2026-11-18)

**Situation.** A service grows to thirty public methods, a controller to twenty endpoints; a
review notices late, and the start of the application used to read every class's source file to
warn about it, with limits nobody could change.

**In NestJS.** Nothing of its own; `eslint-plugin-sonarjs` and PMD count methods of any class, not
of a service or a controller.

**What Leyyo offers.** `@leyyo/cli-eslint` has `leyyo/max-methods` (public methods of a service:
no accessors, static, private, protected, `_x` or `$test` methods) and `leyyo/max-endpoints`
(endpoints of a controller, an `@HttpApi` contract, a listener, a resolver, a gRPC controller, ...;
a method with several routes is one). Its `recommended` config turns them on with ESLint's own
`max-params` (4), `max-lines-per-function` (60), `complexity` (15), `max-depth` (4), `max-lines`
(400) and `max-nested-callbacks` (3), all `warn`, the length and nesting rules off in tests.
The classes are recognized by the same roles as the static manifest (`@leyyo/cli-manifest/roles`).
`leyyo doctor` runs the two rules with the project's ESLint, so the editor, the doctor and CI say
the same; `leyyo new` writes the config.

```ts
import leyyo from '@leyyo/cli-eslint';

export default defineConfig(
  // ...
  leyyo.configs.recommended,
  { rules: { 'leyyo/max-methods': ['warn', { max: 12 }] } },
);

// eslint-disable-next-line leyyo/max-endpoints -- the remote contract of the panel, extended whole
@HttpApi('/leyyo/scheduler')
export class SchedulerApi { ... }
```

**What it brings.** One size check, in the editor, the doctor and CI, with limits a team changes in
one place and exceptions written next to the class with their reason; nothing is read at start.

## Assets next to a bundle (2026-11-18)

**Situation.** An application bundled into one file (esbuild, a serverless function) loses the
`assets` folders of its packages (texts, templates, type records): `import.meta.url` no longer
finds them.

**In NestJS.** `nest build` with webpack copies assets declared in `nest-cli.json`, by hand per
project.

**What Leyyo offers.** After bundling into a folder, `leyyo-build assets dist/bundle` copies the
`dist/assets` of every package the application runs on (its dependencies and theirs) into a folder
per package (`dist/bundle/assets/@leyyo/core/i18n/en.json`), which `packageAssets` of
`@leyyo/core` reads, and the application's own assets with its merged `types.json` into
`dist/bundle/assets`. `bundleAssets.copy(appDir, outDir)` does the same from code.

**What it brings.**

- No list of assets per project: the dependency tree decides.
- Two packages never overwrite each other's files.

**What Leyyo plans.** The catalogs of lazy units generated from the manifest (todo [1]).

## An application template for `leyyo new` (planned, todo [12])

`leyyo new` makes library monorepos only. An application template comes with the first real
leyyo application; until then `nest new` is ahead here.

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
Guards, interceptors, pipes, string tokens, `@nestjs/config`, dynamic modules, exception filters
and Jest tests are `manual`; sessions and host routing are what Leyyo lacks (`unsupported`).
`leyyo doctor` (or `leyyo convert nest --check`) checks the markers against the record and
reports the open work; the data layer is out of scope.

**What it brings.** An expected 70-90% of a migration done mechanically, with an honest list of
the rest: what to tell the clients (contract), what the deploy needs (config), what Leyyo lacks
(unsupported, for leyyo's todo) and what the codemod did not understand (unknown, for its next
version). Its first user is the move of the existing NestJS projects; every fix done by hand there
becomes a rule of the codemod.

## At parity with NestJS

- Builds are plain `npm run build` (tsc, then `leyyo-build manifest`), like `nest build`;
  `leyyo minify` runs terser over `dist` with class and function names kept.
- `leyyo start` and `nest start --watch` both run the application in development.
- `--help` on every command prints its description and never runs it.
