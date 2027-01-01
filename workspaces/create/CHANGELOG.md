# Changelog

## 2.0.155 (2027-01-01)

leyyo sync enum tells the values of a list another package exports; one that cannot be read goes without values and is told, never as an empty list

## 2.0.154 (2026-12-31)

leyyo build, extract and sync pass over the Angular workspaces of a monorepo

## 2.0.153 (2026-12-31)

leyyo sync i18n tells the source text of a key; the contract of a sync server is a package of its own, @leyyo/cli-sync

## 2.0.152 (2026-12-31)

Need the packages that carry the dependency snapshot

## 2.0.151 (2026-12-31)

leyyo sync manifest sends the dependencies as a snapshot of their own; an alias in the SBOM is its real package

## 2.0.150 (2026-12-31)

Need the manifest package that carries the digest

## 2.0.149 (2026-12-31)

leyyo sync manifest: publish the built manifests, each version once; no default of a secret in a manifest

## 2.0.148 (2026-12-29)

extract without the type checker: the same output, a save in half the time (nvl-1062); lint rules lazy-record, type-name, route-param and text-key; the old project layout is gone

## 2.0.147 (2026-12-29)

npm run dev answers a save sooner on macOS: each source file is watched, not only the folder, and the wait after a change is 100 ms; doctor --fix stops when the project uses a newer CLI (cli-1170); the last dist waits below node_modules while a build runs (cli-1171)

## 2.0.146 (2026-12-29)

The packages build with leyyo build again and check runs extract, files and lists again: an older leyyo doctor --fix had put the old scripts back

## 2.0.145 (2026-12-29)

docs: the lint rules, the commands, the 46 kinds and the coverage file as the code has them

## 2.0.144 (2026-12-29)

The build of @leyyo/cli inlines figlet into the banner font module again; a test guards the step

## 2.0.143 (2026-12-29)

leyyo build compiles the workspaces side by side; watch restarts first on a save that changes no contract; the comparison repository is named vs-nest-mono

## 2.0.142 (2026-12-28)

npm run fix runs ESLint before Prettier, in the monorepo templates and here

## 2.0.141 (2026-12-28)

leyyo convert nest fills every placeholder of package.json; npm run fix of a new application runs ESLint before Prettier

## 2.0.140 (2026-12-28)

leyyo doctor reports enums, value imports of types and classes imported where an interface exists; the manifest tells the exported types from the code; leyyo generate writes no enum

## 2.0.139 (2026-12-28)

the banner of a README is written in the font of its npm scope, Colossal by default; the READMEs here take it

## 2.0.138 (2026-12-28)

leyyo-build lint: ESLint over a project in parts of 16 workspaces, so a large repository does not run out of memory

## 2.0.137 (2026-12-28)

raise the floors of the leyyo ranges to the versions the code needs

## 2.0.136 (2026-12-28)

packages bring parts to the commands of the CLI, first leyyo sync schema (cli-1143); no word of a command is plural (list error, sync enum, cache); leyyo add reads no peers of a package npm did not install

## 2.0.135 (2026-12-28)

raise the floors of the leyyo ranges to the versions the code needs

## 2.0.134 (2026-12-28)

leyyo sync registers enums, errors and schemas; leyyo list schemas

## 2.0.133 (2026-12-28)

leyyo --version and leyyo-all --version print the installed version

## 2.0.132 (2026-12-28)

leyyo sync i18n writes a catalog at the version it was read at and merges again on a 412, so no text of a translator is lost (i18n-151)

## 2.0.131 (2026-12-28)

raise the floors of the leyyo ranges to the versions the code needs

## 2.0.130 (2026-12-28)

leyyo build, extract, list <kind>, clean and sync: one place per job, one shape for the commands (cli-1087, cli-1088)

## 2.0.129 (2026-12-28)

one source for the system files of every repository (leyyo-build files, projectConfig of cli-eslint/project, tol.3.1); leyyo codemod layout moves a package to src/leyyo/ and writes its names as FQN.of; the repository moved itself; gen reads types split by condition (cli-t1090 to cli-t1097)

## 2.0.128 (2026-12-27)

leyyo gen --watch keeps its parsed files from one save to the next and parses again only what changed: 61 ms against 270 for a save on a project of interfaces (nvl-1057, cli-t1078)

## 2.0.127 (2026-12-27)

generate contract: the update is a PATCH of PartialType(New<Name>Dto), as NestJS's resource generator writes it (nvl-1029, cli-t1077)

## 2.0.126 (2026-12-27)

src/leyyo/: gen, new, generate, doctor, the manifest, the lint rules and the editor know namespace.ts, guard.ts, attach.ts and gen/ there; the old places are still read (fil.2, cli-t1065 to cli-t1075)

## 2.0.125 (2026-12-27)

generate decorator: an option type goes with the targets as the second type argument, so the decorator is typed by its targets (nvl-1021, cli-t1064)

## 2.0.124 (2026-12-26)

banner: bundle the font module in the build script, no commands/ folder (cli.1.1, nvl-1063)

## 2.0.123 (2026-12-26)

banner: figlet's engine and the Terrace font bundled into @leyyo/cli, figlet a dev dependency (21 MB less in every application, nvl-1063)

## 2.0.122 (2026-12-26)

new: npm install runs after git init, as nest new installs; --no-install (nvl-1038, cli-t1058)

## 2.0.121 (2026-12-26)

cli: leyyo.cli.gen.open counts problems, not types, and its fix names the kinds (nvl-1062)

## 2.0.120 (2026-12-26)

manifest: gen refuses a decorator on a wrong target and a misspelt @Field type (nvl-1062); cli: the dev type check runs after each restart (nvl-1057)

## 2.0.117 (2026-12-26)

convert nest: a guard for the whole application left by hand says @Public() never drops one that secures its routes by itself (cli-t1052)

## 2.0.116 (2026-12-26)

convert nest: the review of a guard says @Public() never drops one that secures its routes by itself (cli-t1050)

## 2.0.115 (2026-12-26)

gen: a field typed by a package without records fails in an application, where an input would lose it (cli-t1049)

## 2.0.114 (2026-12-26)

npm start builds a checkout that has no dist/main.js (cli-1046)

## 2.0.113 (2026-12-25)

generate literal and enum: values of another form than kebab-case take a reason, kept as a comment (cli-t1043, cli-t1044)

## 2.0.112 (2026-12-25)

cli: a publish only raises ranges, stops behind upstream and puts everything back when it fails; inherited fields in the manifest

## 2.0.111 (2026-12-24)

base: leyyo new writes the two-line Vitest config of @leyyo/test/vitest-config (nvl-1036)

## 2.0.110 (2026-12-24)

a plugin for Claude Code; leyyo dev waits for the startup probe of a service (cli-t998, cli-t999, cli-t1000)

## 2.0.109 (2026-12-24)

leyyo dev: a stop reaches each process of a service once, so a server under tsx watch drains (cli-t997)

## 2.0.108 (2026-12-24)

two classes of one name in a package are told apart by their file (billing/address#Address), never refused; the doctor names two classes of one FQN

## 2.0.107 (2026-12-24)

ranges raised

## 2.0.106 (2026-12-24)

an unreadable manifest of a dependency is a warning; doctor on cli-mono takes 1.7 s instead of 15 (common-2069)

## 2.0.105 (2026-12-24)

the manifest carries a config section's path and keys; doctor maps a config-file value by section path and reads a project once per run (common-2069)

## 2.0.104 (2026-12-23)

doctor reads config files, presets and packages loaded through another package without running the project (common-2069)

## 2.0.103 (2026-12-23)

leyyo dev: a port held before the start is named, a real SIGINT is proven, the .env.example is named when two services share a port (cli-22)

## 2.0.102 (2026-12-23)

ranges raised

## 2.0.101 (2026-12-23)

manifest: references follow one rule (Name, ns.Name, @package/Name); the build also writes dist/leyyo.summary.json

## 2.0.100 (2026-12-23)

publish runs the root test:dist against the built packages before anything is published

## 2.0.99 (2026-12-23)

platform deploy files from the catalog; doctor names the platform warnings; the platform template adds the caller-ip reader with the lookup off (cli-925)

## 2.0.98 (2026-12-23)

Unbranded strips only the Format brands; a project's own brands stay (cli-884)

## 2.0.97 (2026-12-23)

leyyo dev: services start in the order of their calls; --restart, --no-wait; OTEL_SERVICE_NAME per service; remotes outside the run are named (cli-22)

## 2.0.96 (2026-12-23)

cli: leyyo dev runs several services of a monorepo, with their servers once, each other's addresses and prefixed logs (cli-22)

## 2.0.95 (2026-12-23)

cli: leyyo new --platform writes the platform preset; leyyo doctor warns of a missing preset and of CALLER_IP_TRUSTED_PROXIES (server-34)

## 2.0.94 (2026-12-23)

cli: leyyo g remote writes extends remoteContract.of(XApi); the manifest reads the contract through it (cli-879)

## 2.0.93 (2026-12-23)

cli: base and eslint need @leyyo/cli-manifest 2.0.104 for transportNames

## 2.0.92 (2026-12-23)

cli: events template on NATS, topic names checked per transport, gen reads formats of package subpaths, @Command proven end to end (cli-420, cli-10, cli-861, cli-862)

## 2.0.91 (2026-12-23)

cli: leyyo g command, leyyo list commands, and one defineUnit per @Lazy({ unit }) name in leyyo.lazy.gen.ts (cli-31, cli-1)

## 2.0.90 (2026-12-23)

cli: commit names the first file it left out whole (a changed, unstaged file lost its first letter)

## 2.0.87 (2026-12-19)

cli: leyyo new --template crud, scheduler, serverless (cli-420)

## 2.0.86 (2026-12-18)

cli: leyyo search (cli-439), leyyo mcp (cli-438), update holds back misfit peers (cli-419), token type completion (cli-710)

## 2.0.85 (2026-12-18)

cli: peer @leyyo/cli-manifest ^2.0.101

## 2.0.84 (2026-12-18)

cli: doctor fixes redundant validators and offers @Infer, flat foreign types, manifest stereotypes (cli-16, cli-17, cli-30)

## 2.0.83 (2026-12-18)

Add leyyo explain (cli-414) and the docs list of AGENTS.md (cli-437)

## 2.0.82 (2026-12-16)

Keep the coverage of a package in its coverage folder and write it for every package at publish

## 2.0.81 (2026-12-16)

Raise the peer floors to the versions that export what the packages import

## 2.0.80 (2026-12-16)

Write en.json only with i18n, warn of member-only classes in doctor

## 2.0.79 (2026-12-16)

leyyo generate migration and seed: the next step file of a connection (migrate-27, cli-t767)

## 2.0.78 (2026-12-16)

leyyo generate policy and security-provider (cli-470)

## 2.0.77 (2026-12-16)

Doctor warns about a controller the entry never loads (cli-709)

## 2.0.76 (2026-12-16)

bump reads the lock before writing; npx --no-install buf (cli-11)

## 2.0.75 (2026-12-16)

which-app names an application by its package when folders share a name (cli-712)

## 2.0.74 (2026-12-16)

leyyo hub sign signs a hub message by hand (cli-538)

## 2.0.73 (2026-12-16)

leyyo new adds WebHost of @leyyo/app-web to the application (cli-529)

## 2.0.72 (2026-12-16)

doctor flags the access line of g controller once the file says who may call (cli-720)

## 2.0.71 (2026-12-16)

g fqn on a project with its prefix names it and how to change it (cli-462)

## 2.0.70 (2026-12-14)

Contribution entries get the request file as their first argument (template-3)

## 2.0.69 (2026-12-14)

Test fixtures write computed lookup keys with their from fields (entity-604)

## 2.0.68 (2026-12-14)

Keep leyyo generate --dir inside src, also through a symbolic link

## 2.0.67 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)

## 2.0.66 (2026-12-14)

Check the node-only keyword and the runtime line of Node.js-only packages in leyyo doctor (key.1.8)

## 2.0.65 (2026-12-14)

Ignore .TODO.md, .claude/ and /_backup/ in a new application, so its check passes once it writes runtime notes

## 2.0.64 (2026-12-14)

Name the external standards the code follows with @see tags (common-155)

## 2.0.63 (2026-12-14)

leyyo new: drop PrjConfig, the server reads PORT itself; leyyo dev no longer reads PRJ_PORT

## 2.0.62 (2026-12-14)

Warn on text variations over unpropagated fields, check decorator targets in ESLint, apply @ClearProto in lazy records (i18n-141, cli-705, cli-652)

## 2.0.61 (2026-12-11)

cli: leyyo new gives an application a .env with IS_LOCAL=true; new . keeps a .env (common-1292)

## 2.0.60 (2026-12-11)

cli-mono: raise the floors the publish asked for

## 2.0.59 (2026-12-11)

cli: generate bounds, doctor checks for inject cycles and call rules

## 2.0.58 (2026-12-10)

CLI: the release measures coverage without the project's thresholds

## 2.0.57 (2026-12-10)

CLI: leyyo publish ships the coverage of each package; the leyyo/one-namespace rule

## 2.0.56 (2026-12-07)

release: npm's 404 counts as no versions also inside a CliCommandError cause (cli-t723)

## 2.0.55 (2026-12-04)

build, cli: raise the cli-manifest floor

## 2.0.54 (2026-12-04)

commit: write and stage the since ledger; Node 24 in .nvmrc

## 2.0.53 (2026-12-04)

build: since ledger; gen: inject() records; verify and serve hooks

## 2.0.52 (2026-12-04)

Leave a TODO line above a generated controller that says nothing about its callers

## 2.0.51 (2026-12-03)

generate writes the type records; project path in the entry note

## 2.0.50 (2026-12-03)

Generate: --public opens a controller; a note says its routes are closed otherwise

## 2.0.49 (2026-12-03)

Generated controllers are imported in the entry; the app scaffold runs leyyo gen on install

## 2.0.48 (2026-12-03)

cli: raise the cli-manifest floor to 2.0.78

## 2.0.47 (2026-12-03)

create: keep the exact pins of cli and create
