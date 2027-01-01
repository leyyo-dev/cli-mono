# Changelog

## 2.0.146 (2027-01-01)

leyyo sync enum tells the values of a list another package exports; one that cannot be read goes without values and is told, never as an empty list

## 2.0.145 (2026-12-31)

leyyo build, extract and sync pass over the Angular workspaces of a monorepo

## 2.0.144 (2026-12-31)

leyyo sync i18n tells the source text of a key; the contract of a sync server is a package of its own, @leyyo/cli-sync

## 2.0.143 (2026-12-31)

The manifest names the areas of the hub and their channels

## 2.0.142 (2026-12-31)

leyyo sync manifest sends the dependencies as a snapshot of their own; an alias in the SBOM is its real package

## 2.0.141 (2026-12-31)

leyyo sync manifest: publish the built manifests, each version once; no default of a secret in a manifest

## 2.0.140 (2026-12-30)

manifest: leyyo list permission, what a project checks (security-400)

## 2.0.139 (2026-12-29)

The test of declared names runs against the built package too

## 2.0.138 (2026-12-29)

extract without the type checker: the same output, a save in half the time (nvl-1062); lint rules lazy-record, type-name, route-param and text-key; the old project layout is gone

## 2.0.137 (2026-12-29)

The packages build with leyyo build again and check runs extract, files and lists again: an older leyyo doctor --fix had put the old scripts back

## 2.0.136 (2026-12-29)

The build of @leyyo/cli inlines figlet into the banner font module again; a test guards the step

## 2.0.135 (2026-12-29)

leyyo build compiles the workspaces side by side; watch restarts first on a save that changes no contract; the comparison repository is named vs-nest-mono

## 2.0.134 (2026-12-28)

npm run fix runs ESLint before Prettier, in the monorepo templates and here

## 2.0.133 (2026-12-28)

leyyo doctor reports enums, value imports of types and classes imported where an interface exists; the manifest tells the exported types from the code; leyyo generate writes no enum

## 2.0.132 (2026-12-28)

the banner of a README is written in the font of its npm scope, Colossal by default; the READMEs here take it

## 2.0.131 (2026-12-28)

leyyo-build lint: ESLint over a project in parts of 16 workspaces, so a large repository does not run out of memory

## 2.0.130 (2026-12-28)

packages bring parts to the commands of the CLI, first leyyo sync schema (cli-1143); no word of a command is plural (list error, sync enum, cache); leyyo add reads no peers of a package npm did not install

## 2.0.129 (2026-12-28)

leyyo sync registers enums, errors and schemas; leyyo list schemas

## 2.0.128 (2026-12-28)

leyyo sync i18n writes a catalog at the version it was read at and merges again on a 412, so no text of a translator is lost (i18n-151)

## 2.0.127 (2026-12-28)

leyyo build, extract, list <kind>, clean and sync: one place per job, one shape for the commands (cli-1087, cli-1088)

## 2.0.126 (2026-12-28)

one source for the system files of every repository (leyyo-build files, projectConfig of cli-eslint/project, tol.3.1); leyyo codemod layout moves a package to src/leyyo/ and writes its names as FQN.of; the repository moved itself; gen reads types split by condition (cli-t1090 to cli-t1097)

## 2.0.125 (2026-12-27)

leyyo gen --watch keeps its parsed files from one save to the next and parses again only what changed: 61 ms against 270 for a save on a project of interfaces (nvl-1057, cli-t1078)

## 2.0.124 (2026-12-27)

src/leyyo/: gen, new, generate, doctor, the manifest, the lint rules and the editor know namespace.ts, guard.ts, attach.ts and gen/ there; the old places are still read (fil.2, cli-t1065 to cli-t1075)

## 2.0.123 (2026-12-27)

leyyo gen: take back the lines of another session's work that 26496d1 took in with the same-name warning; only that warning stays (nvl-1025)

## 2.0.122 (2026-12-27)

leyyo gen: classes with @Field fields, one name and no FQN are a warning that names the other files (nvl-1025, cli-t1076)

## 2.0.121 (2026-12-27)

gen: an application keeps the ref interfaces of other services' entities, which relations name only as a text (cli-t1062, cli-t1063)

## 2.0.120 (2026-12-26)

cli: leyyo.cli.gen.open counts problems, not types, and its fix names the kinds (nvl-1062)

## 2.0.119 (2026-12-26)

manifest: gen refuses a decorator on a wrong target and a misspelt @Field type (nvl-1062); cli: the dev type check runs after each restart (nvl-1057)

## 2.0.117 (2026-12-26)

gen: a field typed by a package without records fails in an application, where an input would lose it (cli-t1049)

## 2.0.116 (2026-12-26)

Manifest: what a history gets of an entity's fields, with the reason of a kept secret

## 2.0.115 (2026-12-25)

manifest: a type of an installed package with leyyo records that is not a dependency is a problem with the fix 'add it to the dependencies' (nvl-1081)

## 2.0.114 (2026-12-25)

manifest: handler names are read from constants and policies; one that cannot be read is kept as unread (cli-t1040, cli-t1041)

## 2.0.113 (2026-12-25)

cli: a publish only raises ranges, stops behind upstream and puts everything back when it fails; inherited fields in the manifest

## 2.0.112 (2026-12-24)

manifest names the @InEvent fields; rule leyyo/in-event-field

## 2.0.111 (2026-12-24)

leyyo-build lists: writes the environment keys, errors, codes and literals of the READMEs from the source (broker-11)

## 2.0.110 (2026-12-24)

two classes of one name in a package are told apart by their file (billing/address#Address), never refused; the doctor names two classes of one FQN

## 2.0.109 (2026-12-24)

an unreadable manifest of a dependency is a warning; doctor on cli-mono takes 1.7 s instead of 15 (common-2069)

## 2.0.108 (2026-12-24)

the manifest carries a config section's path and keys; doctor maps a config-file value by section path and reads a project once per run (common-2069)

## 2.0.107 (2026-12-23)

manifest: references follow one rule (Name, ns.Name, @package/Name); the build also writes dist/leyyo.summary.json

## 2.0.106 (2026-12-23)

cli: leyyo dev runs several services of a monorepo, with their servers once, each other's addresses and prefixed logs (cli-22)

## 2.0.105 (2026-12-23)

cli: leyyo g remote writes extends remoteContract.of(XApi); the manifest reads the contract through it (cli-879)

## 2.0.104 (2026-12-23)

cli: events template on NATS, topic names checked per transport, gen reads formats of package subpaths, @Command proven end to end (cli-420, cli-10, cli-861, cli-862)

## 2.0.103 (2026-12-23)

cli: leyyo g command, leyyo list commands, and one defineUnit per @Lazy({ unit }) name in leyyo.lazy.gen.ts (cli-31, cli-1)

## 2.0.101 (2026-12-18)

cli: doctor fixes redundant validators and offers @Infer, flat foreign types, manifest stereotypes (cli-16, cli-17, cli-30)

## 2.0.100 (2026-12-17)

Write @BodyLimit into the lazy records (server-633)

## 2.0.99 (2026-12-17)

Record forkConfig sections as config entries of the manifest (cli-459)

## 2.0.98 (2026-12-17)

leyyo gen records the header or cookie of a field (server-330)

## 2.0.97 (2026-12-16)

Record the modes of a pipe in the manifest and update the port use case

## 2.0.96 (2026-12-16)

Write en.json only with i18n, warn of member-only classes in doctor

## 2.0.95 (2026-12-16)

leyyo gen records only the reached shapes in an application by default; "shapes": "all" for every one (cli-707, cli-t768)

## 2.0.94 (2026-12-16)

An empty leyyo.gen.shapes list records only what handlers and @Infer classes reach (cli-707, cli-t766)

## 2.0.93 (2026-12-16)

The manifest lists the routes of the rules a controller extends (cli-706)

## 2.0.92 (2026-12-16)

leyyo gen records a generic parent with its type arguments (cli-671)

## 2.0.91 (2026-12-16)

A prefix written over a derived one removes the stale namespace lock (cli-464)

## 2.0.90 (2026-12-14)

Test fixtures write computed lookup keys with their from fields (entity-604)

## 2.0.89 (2026-12-14)

Record the GraphQL resolver decorators of a lazy class (common-1665)

## 2.0.88 (2026-12-14)

Record @Lazy() WebSocket controllers in leyyo gen (common-1665)

## 2.0.87 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)

## 2.0.86 (2026-12-14)

Warn on text variations over unpropagated fields, check decorator targets in ESLint, apply @ClearProto in lazy records (i18n-141, cli-705, cli-652)

## 2.0.85 (2026-12-12)

manifest: leyyo gen and fill read leyyo.Namespace for an interface's FQN

## 2.0.84 (2026-12-12)

manifest: leyyo gen records inject(TOKEN) by the token's FQN (common-1776)

## 2.0.83 (2026-12-11)

gen: two types of one FQN say that one FQN is one type in a package, also across its entry points (cli-739)

## 2.0.82 (2026-12-11)

manifest: leyyo gen records no inject() reads for a name two classes without an FQN share, and warns

## 2.0.81 (2026-12-11)

cli: generate bounds, doctor checks for inject cycles and call rules

## 2.0.80 (2026-12-04)

commit: write and stage the since ledger; Node 24 in .nvmrc

## 2.0.79 (2026-12-04)

build: since ledger; gen: inject() records; verify and serve hooks
