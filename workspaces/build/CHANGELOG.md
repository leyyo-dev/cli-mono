# Changelog

## 2.0.98 (2026-12-31)

leyyo sync i18n tells the source text of a key; the contract of a sync server is a package of its own, @leyyo/cli-sync

## 2.0.97 (2026-12-31)

Need the packages that carry the dependency snapshot

## 2.0.96 (2026-12-31)

leyyo sync manifest sends the dependencies as a snapshot of their own; an alias in the SBOM is its real package

## 2.0.95 (2026-12-31)

Need the manifest package that carries the digest

## 2.0.94 (2026-12-31)

leyyo sync manifest: publish the built manifests, each version once; no default of a secret in a manifest

## 2.0.93 (2026-12-29)

extract without the type checker: the same output, a save in half the time (nvl-1062); lint rules lazy-record, type-name, route-param and text-key; the old project layout is gone

## 2.0.92 (2026-12-29)

npm run dev answers a save sooner on macOS: each source file is watched, not only the folder, and the wait after a change is 100 ms; doctor --fix stops when the project uses a newer CLI (cli-1170); the last dist waits below node_modules while a build runs (cli-1171)

## 2.0.91 (2026-12-29)

The packages build with leyyo build again and check runs extract, files and lists again: an older leyyo doctor --fix had put the old scripts back

## 2.0.90 (2026-12-29)

The build of @leyyo/cli inlines figlet into the banner font module again; a test guards the step

## 2.0.89 (2026-12-29)

leyyo build compiles the workspaces side by side; watch restarts first on a save that changes no contract; the comparison repository is named vs-nest-mono

## 2.0.88 (2026-12-28)

npm run fix runs ESLint before Prettier, in the monorepo templates and here

## 2.0.87 (2026-12-28)

leyyo doctor reports enums, value imports of types and classes imported where an interface exists; the manifest tells the exported types from the code; leyyo generate writes no enum

## 2.0.86 (2026-12-28)

the banner of a README is written in the font of its npm scope, Colossal by default; the READMEs here take it

## 2.0.85 (2026-12-28)

leyyo-build lint: ESLint over a project in parts of 16 workspaces, so a large repository does not run out of memory

## 2.0.84 (2026-12-28)

packages bring parts to the commands of the CLI, first leyyo sync schema (cli-1143); no word of a command is plural (list error, sync enum, cache); leyyo add reads no peers of a package npm did not install

## 2.0.83 (2026-12-28)

raise the floors of the leyyo ranges to the versions the code needs

## 2.0.82 (2026-12-28)

leyyo sync registers enums, errors and schemas; leyyo list schemas

## 2.0.81 (2026-12-28)

leyyo sync i18n writes a catalog at the version it was read at and merges again on a 412, so no text of a translator is lost (i18n-151)

## 2.0.80 (2026-12-28)

raise the floors of the leyyo ranges to the versions the code needs

## 2.0.79 (2026-12-28)

leyyo build, extract, list <kind>, clean and sync: one place per job, one shape for the commands (cli-1087, cli-1088)

## 2.0.78 (2026-12-28)

one source for the system files of every repository (leyyo-build files, projectConfig of cli-eslint/project, tol.3.1); leyyo codemod layout moves a package to src/leyyo/ and writes its names as FQN.of; the repository moved itself; gen reads types split by condition (cli-t1090 to cli-t1097)

## 2.0.77 (2026-12-27)

build: the renamed-class refusal says what a renamed class does: a lazy area or a unit fails at its first request, an eager one runs under the new FQN; the flag is for an eager bundle that means the new names (nvl-1055)

## 2.0.76 (2026-12-27)

build: leyyo-build assets fails on a bundle that renamed a class of the application (esbuild without keepNames, minified or not), naming the classes and keepNames; --allow-renamed-classes "<reason>" (nvl-1055, cli-t1082, cli-t1083)

## 2.0.75 (2026-12-27)

build: the dynamic require check reads only the text before esbuild's shim, where the banner stands; a package bundled below that uses createRequire for itself no longer hides a missing banner (nvl-1054, cli-t1081)

## 2.0.74 (2026-12-27)

build: leyyo-build assets fails on a bundle that calls require through esbuild's shim without a require of its own, naming the createRequire banner; --allow-dynamic-require "<reason>" for optional requires (nvl-1054, cli-t1079 to cli-t1081)

## 2.0.73 (2026-12-27)

src/leyyo/: gen, new, generate, doctor, the manifest, the lint rules and the editor know namespace.ts, guard.ts, attach.ts and gen/ there; the old places are still read (fil.2, cli-t1065 to cli-t1075)

## 2.0.72 (2026-12-24)

ranges raised

## 2.0.71 (2026-12-24)

leyyo-build lists: writes the environment keys, errors, codes and literals of the READMEs from the source (broker-11)

## 2.0.70 (2026-12-24)

two classes of one name in a package are told apart by their file (billing/address#Address), never refused; the doctor names two classes of one FQN

## 2.0.69 (2026-12-24)

the manifest carries a config section's path and keys; doctor maps a config-file value by section path and reads a project once per run (common-2069)

## 2.0.68 (2026-12-23)

ranges raised

## 2.0.67 (2026-12-23)

manifest: references follow one rule (Name, ns.Name, @package/Name); the build also writes dist/leyyo.summary.json

## 2.0.66 (2026-12-16)

Keep the coverage of a package in its coverage folder and write it for every package at publish

## 2.0.65 (2026-12-16)

A prefix written over a derived one removes the stale namespace lock (cli-464)

## 2.0.64 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)

## 2.0.63 (2026-12-14)

build: lazy controllers in a bundle, with esbuild splitting (server-537)

## 2.0.62 (2026-12-10)

CLI: the release measures coverage without the project's thresholds

## 2.0.61 (2026-12-10)

CLI: leyyo publish ships the coverage of each package; the leyyo/one-namespace rule

## 2.0.60 (2026-12-04)

build, cli: raise the cli-manifest floor

## 2.0.59 (2026-12-04)

commit: write and stage the since ledger; Node 24 in .nvmrc

## 2.0.58 (2026-12-04)

build: since ledger; gen: inject() records; verify and serve hooks
