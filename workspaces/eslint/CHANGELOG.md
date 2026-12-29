# Changelog

## 2.0.74 (2026-12-29)

extract without the type checker: the same output, a save in half the time (nvl-1062); lint rules lazy-record, type-name, route-param and text-key; the old project layout is gone

## 2.0.73 (2026-12-29)

The packages build with leyyo build again and check runs extract, files and lists again: an older leyyo doctor --fix had put the old scripts back

## 2.0.72 (2026-12-29)

docs: the lint rules, the commands, the 46 kinds and the coverage file as the code has them

## 2.0.71 (2026-12-29)

The build of @leyyo/cli inlines figlet into the banner font module again; a test guards the step

## 2.0.70 (2026-12-29)

leyyo build compiles the workspaces side by side; watch restarts first on a save that changes no contract; the comparison repository is named vs-nest-mono

## 2.0.69 (2026-12-28)

npm run fix runs ESLint before Prettier, in the monorepo templates and here

## 2.0.68 (2026-12-28)

leyyo doctor reports enums, value imports of types and classes imported where an interface exists; the manifest tells the exported types from the code; leyyo generate writes no enum

## 2.0.67 (2026-12-28)

the banner of a README is written in the font of its npm scope, Colossal by default; the READMEs here take it

## 2.0.66 (2026-12-28)

leyyo sync i18n writes a catalog at the version it was read at and merges again on a 412, so no text of a translator is lost (i18n-151)

## 2.0.65 (2026-12-28)

raise the floors of the leyyo ranges to the versions the code needs

## 2.0.64 (2026-12-28)

leyyo build, extract, list <kind>, clean and sync: one place per job, one shape for the commands (cli-1087, cli-1088)

## 2.0.63 (2026-12-28)

one source for the system files of every repository (leyyo-build files, projectConfig of cli-eslint/project, tol.3.1); leyyo codemod layout moves a package to src/leyyo/ and writes its names as FQN.of; the repository moved itself; gen reads types split by condition (cli-t1090 to cli-t1097)

## 2.0.62 (2026-12-27)

src/leyyo/: gen, new, generate, doctor, the manifest, the lint rules and the editor know namespace.ts, guard.ts, attach.ts and gen/ there; the old places are still read (fil.2, cli-t1065 to cli-t1075)

## 2.0.61 (2026-12-25)

eslint: leyyo/value-form warns for values of another form than kebab-case without a reason (cli-t1045)

## 2.0.60 (2026-12-24)

manifest names the @InEvent fields; rule leyyo/in-event-field

## 2.0.59 (2026-12-23)

cli: base and eslint need @leyyo/cli-manifest 2.0.104 for transportNames

## 2.0.58 (2026-12-23)

cli: events template on NATS, topic names checked per transport, gen reads formats of package subpaths, @Command proven end to end (cli-420, cli-10, cli-861, cli-862)

## 2.0.57 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)

## 2.0.56 (2026-12-14)

Raise the @leyyo/cli-manifest floor of @leyyo/cli-eslint for decoratorTargets (cli-705)

## 2.0.55 (2026-12-14)

Warn on text variations over unpropagated fields, check decorator targets in ESLint, apply @ClearProto in lazy records (i18n-141, cli-705, cli-652)

## 2.0.54 (2026-12-10)

CLI: leyyo publish ships the coverage of each package; the leyyo/one-namespace rule
