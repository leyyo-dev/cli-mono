# __PACKAGE__

__DESCRIPTION__

A function on AWS Lambda: `src/handler.ts` hands the events of API Gateway, a function URL or a
load balancer to the routes of the application (`@leyyo/server-aws`), here `GET /hello` of
`src/hello.controller.ts`. The routes, their checks and their answers are the same as on a
server; only the provider differs.

```bash
npm install
npm test
npm run build
```

| Script          | What it does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `npm test`      | runs the tests in `test/`: the routes, and the function with an event of API Gateway |
| `npm run build` | builds into `dist/`; the handler is `dist/handler.handler`                           |
| `npm run check` | checks the generated files, type checks, lints, checks the format and runs the tests |
| `npm run fix`   | writes the generated files (`leyyo gen`), formats and fixes the lint                 |

## Production

Deploy `dist/`, `node_modules/` (`npm ci --omit=dev`) and `package.json` as a function on the
managed runtime `nodejs24.x`, with the handler `dist/handler.handler`, behind an HTTP API or a
function URL. Set `DEPLOY_ENV` in its environment. Lambda freezes the function between calls and
ends it without a signal, so work a call defers is waited for before the answer (at most
`SERVER_AWS_SETTLE_MS`, 2 seconds). Before it goes live, put the routes behind a security
decorator of `@leyyo/security` instead of `@Public()`.

Another platform takes another provider of `@leyyo/server` with the same routes: a standard
`Request` (Cloudflare Workers, Bun, Deno, Vercel) through `@leyyo/server-fetch`, Google Cloud
Functions through `@leyyo/server-gcp`, Azure Functions through `@leyyo/server-azure`.

Coding agents: see `AGENTS.md`.
