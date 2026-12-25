---
name: nest-to-leyyo
description: Convert a NestJS project to Leyyo, or go on with a conversion that has a leyyo-convert.json. Use when the user asks to move, migrate or convert a NestJS application or library to Leyyo.
---

# From NestJS to Leyyo

`leyyo convert nest` does the mechanical part and records every place it changed or could not
change. Convert with it first; write by hand only what it leaves.

## Convert

1. The project is a git repository with a clean working tree. When it is not, stop and tell the
   user.
2. Look first, in the folder of the project's `package.json`:
   `npx --package @leyyo/cli-runner leyyo convert nest --dry-run`. It downloads the CLI from the npm
   registry when it is not installed: tell the user before. Never run `npx leyyo` without
   `--package`: it would download whatever package is named `leyyo`. Show the user what it would
   change and what it leaves open.
3. After the user agrees, run it without `--dry-run`, then `npm install`.

## Close the open places

1. `leyyo-convert.json` is the record, `leyyo-convert.md` the same for people. Each open place is
   marked `// leyyo-convert#N` in the code with its kind and its reason.
2. Take the open items one by one: `manual`, `unsupported` and `unknown` first (the original code is
   still there and fails the build), then `review`, `contract` and `config`. Read the docs of the
   package an item names before writing (the `leyyo` skill).
3. A `contract` item changes what callers see: tell the user what changes, and let them decide.
4. Once an item is solved, remove its marker and run
   `npx --package @leyyo/cli-runner leyyo convert nest --check`: it closes the items whose marker is
   gone. Never remove the marker of an item you did not solve.

## Finish

1. `npm run fix`, then `npm run check`.
2. Start the application once and read `leyyo_todos`.
3. `npx --package @leyyo/cli-runner leyyo convert clear` removes the notes, and the record once
   nothing is open. Run it only when the user has seen the result.
