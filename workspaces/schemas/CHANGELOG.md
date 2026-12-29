# Changelog

## 2.0.51 (2026-12-29)

The packages build with leyyo build again and check runs extract, files and lists again: an older leyyo doctor --fix had put the old scripts back

## 2.0.50 (2026-12-29)

The build of @leyyo/cli inlines figlet into the banner font module again; a test guards the step

## 2.0.49 (2026-12-29)

leyyo build compiles the workspaces side by side; watch restarts first on a save that changes no contract; the comparison repository is named vs-nest-mono

## 2.0.48 (2026-12-28)

npm run fix runs ESLint before Prettier, in the monorepo templates and here

## 2.0.47 (2026-12-28)

leyyo doctor reports enums, value imports of types and classes imported where an interface exists; the manifest tells the exported types from the code; leyyo generate writes no enum

## 2.0.46 (2026-12-28)

the banner of a README is written in the font of its npm scope, Colossal by default; the READMEs here take it

## 2.0.45 (2026-12-28)

leyyo sync i18n writes a catalog at the version it was read at and merges again on a 412, so no text of a translator is lost (i18n-151)

## 2.0.44 (2026-12-28)

leyyo build, extract, list <kind>, clean and sync: one place per job, one shape for the commands (cli-1087, cli-1088)

## 2.0.43 (2026-12-28)

one source for the system files of every repository (leyyo-build files, projectConfig of cli-eslint/project, tol.3.1); leyyo codemod layout moves a package to src/leyyo/ and writes its names as FQN.of; the repository moved itself; gen reads types split by condition (cli-t1090 to cli-t1097)

## 2.0.42 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)
