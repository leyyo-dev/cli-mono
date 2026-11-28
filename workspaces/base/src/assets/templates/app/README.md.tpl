# __PACKAGE__

__DESCRIPTION__

```bash
npm install
npm run dev
```

```bash
curl http://localhost:3000/hello
```

| Script          | What it does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `npm run dev`   | runs `src/main.ts` and restarts it on every change                                   |
| `npm test`      | runs the tests in `test/`                                                            |
| `npm run build` | builds into `dist/`                                                                  |
| `npm start`     | runs the built `dist/main.js` (`npm run build` first)                                |
| `npm run check` | checks the generated files, type checks, lints, checks the format and runs the tests |
| `npm run fix`   | writes the generated files (`leyyo gen`), formats and fixes the lint                 |

Coding agents: see `AGENTS.md`.
