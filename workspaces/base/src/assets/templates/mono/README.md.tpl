# __SCOPE__/__NAME__-mono

__DESCRIPTION__

Workspaces (each versions on its own):

- `workspaces/base`: `__SCOPE__/__NAME__`, the base package (`x-be-component`).

## Commands

- `npm run build`: builds every package (`leyyo build`) into its `dist/`.
- `npm run check`: types, lint, format, unused code (knip) and tests; it must pass before a commit.
- `npm run fix`: formats and fixes what lint can.
- `leyyo commit "<message>"`, `leyyo publish`: the global leyyo CLI (`npm i -g @leyyo/cli-runner`).
- `leyyo generate <kind> <Name>`: new files of the leyyo kinds; `leyyo generate` alone lists them.
