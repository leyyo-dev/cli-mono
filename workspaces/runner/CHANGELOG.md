# Changelog

## 2.0.125 (2026-12-29)

extract without the type checker: the same output, a save in half the time (nvl-1062); lint rules lazy-record, type-name, route-param and text-key; the old project layout is gone

## 2.0.124 (2026-12-29)

The packages build with leyyo build again and check runs extract, files and lists again: an older leyyo doctor --fix had put the old scripts back

## 2.0.123 (2026-12-29)

docs: the lint rules, the commands, the 46 kinds and the coverage file as the code has them

## 2.0.122 (2026-12-29)

The build of @leyyo/cli inlines figlet into the banner font module again; a test guards the step

## 2.0.121 (2026-12-29)

leyyo build compiles the workspaces side by side; watch restarts first on a save that changes no contract; the comparison repository is named vs-nest-mono

## 2.0.120 (2026-12-28)

npm run fix runs ESLint before Prettier, in the monorepo templates and here

## 2.0.119 (2026-12-28)

leyyo doctor reports enums, value imports of types and classes imported where an interface exists; the manifest tells the exported types from the code; leyyo generate writes no enum

## 2.0.118 (2026-12-28)

the banner of a README is written in the font of its npm scope, Colossal by default; the READMEs here take it

## 2.0.117 (2026-12-28)

packages bring parts to the commands of the CLI, first leyyo sync schema (cli-1143); no word of a command is plural (list error, sync enum, cache); leyyo add reads no peers of a package npm did not install

## 2.0.116 (2026-12-28)

leyyo sync registers enums, errors and schemas; leyyo list schemas

## 2.0.115 (2026-12-28)

leyyo --version and leyyo-all --version print the installed version

## 2.0.114 (2026-12-28)

leyyo sync i18n writes a catalog at the version it was read at and merges again on a 412, so no text of a translator is lost (i18n-151)

## 2.0.113 (2026-12-28)

leyyo build, extract, list <kind>, clean and sync: one place per job, one shape for the commands (cli-1087, cli-1088)

## 2.0.112 (2026-12-28)

one source for the system files of every repository (leyyo-build files, projectConfig of cli-eslint/project, tol.3.1); leyyo codemod layout moves a package to src/leyyo/ and writes its names as FQN.of; the repository moved itself; gen reads types split by condition (cli-t1090 to cli-t1097)

## 2.0.111 (2026-12-27)

src/leyyo/: gen, new, generate, doctor, the manifest, the lint rules and the editor know namespace.ts, guard.ts, attach.ts and gen/ there; the old places are still read (fil.2, cli-t1065 to cli-t1075)

## 2.0.110 (2026-12-27)

gen: an application keeps the ref interfaces of other services' entities, which relations name only as a text (cli-t1062, cli-t1063)

## 2.0.109 (2026-12-26)

new: npm install runs after git init, as nest new installs; --no-install (nvl-1038, cli-t1058)

## 2.0.108 (2026-12-26)

manifest: gen refuses a decorator on a wrong target and a misspelt @Field type (nvl-1062); cli: the dev type check runs after each restart (nvl-1057)

## 2.0.106 (2026-12-25)

generate literal and enum: values of another form than kebab-case take a reason, kept as a comment (cli-t1043, cli-t1044)

## 2.0.105 (2026-12-25)

cli: a publish only raises ranges, stops behind upstream and puts everything back when it fails; inherited fields in the manifest

## 2.0.104 (2026-12-24)

an unreadable manifest of a dependency is a warning; doctor on cli-mono takes 1.7 s instead of 15 (common-2069)

## 2.0.103 (2026-12-23)

leyyo dev: a port held before the start is named, a real SIGINT is proven, the .env.example is named when two services share a port (cli-22)

## 2.0.102 (2026-12-23)

publish runs the root test:dist against the built packages before anything is published

## 2.0.101 (2026-12-23)

platform deploy files from the catalog; doctor names the platform warnings; the platform template adds the caller-ip reader with the lookup off (cli-925)

## 2.0.100 (2026-12-23)

Unbranded strips only the Format brands; a project's own brands stay (cli-884)

## 2.0.99 (2026-12-23)

leyyo dev: services start in the order of their calls; --restart, --no-wait; OTEL_SERVICE_NAME per service; remotes outside the run are named (cli-22)

## 2.0.98 (2026-12-23)

cli: leyyo dev runs several services of a monorepo, with their servers once, each other's addresses and prefixed logs (cli-22)

## 2.0.97 (2026-12-23)

cli: leyyo new --platform writes the platform preset; leyyo doctor warns of a missing preset and of CALLER_IP_TRUSTED_PROXIES (server-34)

## 2.0.96 (2026-12-23)

cli: leyyo g remote writes extends remoteContract.of(XApi); the manifest reads the contract through it (cli-879)

## 2.0.95 (2026-12-23)

cli: events template on NATS, topic names checked per transport, gen reads formats of package subpaths, @Command proven end to end (cli-420, cli-10, cli-861, cli-862)

## 2.0.94 (2026-12-23)

cli: leyyo g command, leyyo list commands, and one defineUnit per @Lazy({ unit }) name in leyyo.lazy.gen.ts (cli-31, cli-1)

## 2.0.92 (2026-12-19)

cli: leyyo new --template crud, scheduler, serverless (cli-420)

## 2.0.91 (2026-12-18)

cli: leyyo search (cli-439), leyyo mcp (cli-438), update holds back misfit peers (cli-419), token type completion (cli-710)

## 2.0.90 (2026-12-18)

cli: doctor fixes redundant validators and offers @Infer, flat foreign types, manifest stereotypes (cli-16, cli-17, cli-30)

## 2.0.89 (2026-12-18)

Add leyyo explain (cli-414) and the docs list of AGENTS.md (cli-437)

## 2.0.88 (2026-12-17)

Write @BodyLimit into the lazy records (server-633)

## 2.0.87 (2026-12-16)

Keep the coverage of a package in its coverage folder and write it for every package at publish

## 2.0.86 (2026-12-16)

Write en.json only with i18n, warn of member-only classes in doctor

## 2.0.85 (2026-12-16)

leyyo gen records only the reached shapes in an application by default; "shapes": "all" for every one (cli-707, cli-t768)

## 2.0.84 (2026-12-16)

leyyo generate migration and seed: the next step file of a connection (migrate-27, cli-t767)

## 2.0.83 (2026-12-16)

An empty leyyo.gen.shapes list records only what handlers and @Infer classes reach (cli-707, cli-t766)

## 2.0.82 (2026-12-16)

leyyo generate policy and security-provider (cli-470)

## 2.0.81 (2026-12-14)

Contribution entries get the request file as their first argument (template-3)

## 2.0.80 (2026-12-14)

Keep leyyo generate --dir inside src, also through a symbolic link

## 2.0.79 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)

## 2.0.78 (2026-12-11)

cli: generate bounds, doctor checks for inject cycles and call rules

## 2.0.77 (2026-12-10)

CLI: leyyo publish ships the coverage of each package; the leyyo/one-namespace rule

## 2.0.76 (2026-12-04)

build: since ledger; gen: inject() records; verify and serve hooks
