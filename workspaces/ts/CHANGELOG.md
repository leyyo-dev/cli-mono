# Changelog

## 2.0.61 (2026-12-29)

extract without the type checker: the same output, a save in half the time (nvl-1062); lint rules lazy-record, type-name, route-param and text-key; the old project layout is gone

## 2.0.60 (2026-12-29)

The packages build with leyyo build again and check runs extract, files and lists again: an older leyyo doctor --fix had put the old scripts back

## 2.0.59 (2026-12-29)

The build of @leyyo/cli inlines figlet into the banner font module again; a test guards the step

## 2.0.58 (2026-12-29)

leyyo build compiles the workspaces side by side; watch restarts first on a save that changes no contract; the comparison repository is named vs-nest-mono

## 2.0.57 (2026-12-28)

npm run fix runs ESLint before Prettier, in the monorepo templates and here

## 2.0.56 (2026-12-28)

leyyo doctor reports enums, value imports of types and classes imported where an interface exists; the manifest tells the exported types from the code; leyyo generate writes no enum

## 2.0.55 (2026-12-28)

the banner of a README is written in the font of its npm scope, Colossal by default; the READMEs here take it

## 2.0.54 (2026-12-28)

leyyo sync i18n writes a catalog at the version it was read at and merges again on a 412, so no text of a translator is lost (i18n-151)

## 2.0.53 (2026-12-28)

raise the floors of the leyyo ranges to the versions the code needs

## 2.0.52 (2026-12-28)

leyyo build, extract, list <kind>, clean and sync: one place per job, one shape for the commands (cli-1087, cli-1088)

## 2.0.51 (2026-12-28)

one source for the system files of every repository (leyyo-build files, projectConfig of cli-eslint/project, tol.3.1); leyyo codemod layout moves a package to src/leyyo/ and writes its names as FQN.of; the repository moved itself; gen reads types split by condition (cli-t1090 to cli-t1097)

## 2.0.50 (2026-12-27)

src/leyyo/: gen, new, generate, doctor, the manifest, the lint rules and the editor know namespace.ts, guard.ts, attach.ts and gen/ there; the old places are still read (fil.2, cli-t1065 to cli-t1075)

## 2.0.49 (2026-12-27)

cli-ts: a rename of a class renames its name in the strings of its FQN (nvl-1039, cli-t1061)

## 2.0.48 (2026-12-27)

cli-ts: references and go to definition of a class named by its FQN in strings (nvl-1039, cli-t1059, t1060)

## 2.0.47 (2026-12-18)

cli: leyyo search (cli-439), leyyo mcp (cli-438), update holds back misfit peers (cli-419), token type completion (cli-710)

## 2.0.46 (2026-12-16)

cli-ts: the namespace quick fix also offers defineNamespace() (cli-435)

## 2.0.45 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)
