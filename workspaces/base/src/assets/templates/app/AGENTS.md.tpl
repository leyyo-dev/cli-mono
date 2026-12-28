# __PACKAGE__

A [Leyyo](https://leyyo.dev) application (Node.js 24 or later, TypeScript, ES modules). Leyyo looks like
NestJS at first sight but is not NestJS: do not write NestJS code here.

## Run it

__RUN_DEV__

- `npm test`: the tests in `test/`, on the test kit of `@leyyo/test`, without a server.
- __RUN_BUILT__
- `npm run check`: the generated files up to date (`leyyo extract --check`), types, lint, format and
  tests; it must pass before work is done. `npm run fix` writes the generated files, formats and
  fixes the lint. The commit hook (`.githooks/pre-commit`) runs `leyyo extract --check` too.

## Not NestJS

| NestJS                                         | Leyyo                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------- |
| Constructor injection                          | An `@Inject(OrderService)` accessor above `orders`, or `inject(...)`            |
| `@Module({ providers, imports, exports })`     | No modules: an imported `@Injectable()` or `@Controller()` class is known       |
| `@Body() dto`, `@Param()`, `@Query()` as args  | One input parameter per handler; its fields say their source (`@Path`, ...)     |
| `class-validator`, `class-transformer`         | The TypeScript types (`leyyo extract`), or `@Field(...)` and the rules of Leyyo |
| `ValidationPipe`, `ClassSerializerInterceptor` | Built in: the input is checked, the output is a whitelist of its type           |
| `HttpException`                                | The error classes of `@leyyo/core` (`NotFoundError`, ...), or a subclass        |
| `NestFactory.create(AppModule)`                | `attach.apply()` (`src/leyyo/attach.ts`), then `await lifecycle.start()`        |

## The few rules of a first service

- A controller is a class with `@Controller()` and `@Fqn(FQN)` (the class name is added; write
  `FQN.of('Other')` only for another name); `FQN` comes from `src/leyyo/namespace.ts`. Its routes use `@Get`, `@Post`, ... of `@leyyo/common-http`.
- Every route says who may call it: a security decorator of `@leyyo/security` (`@Authenticate`,
  a permission rule) or `@Public()` for a route open to everyone; in production and staging a
  route that says neither is closed. The usual setup secures the whole app once
  (`pipeline.use(registry.get(Authenticate))`); a controller or a route then inherits it, and only
  the routes open to everyone take `@Public()` (on the class or the method;
  `leyyo generate controller --public`). There is no app-wide `@Public`.
- A handler takes at most one parameter, its input, and returns its output (or a promise of it).
  Both are typed: a handler with an untyped input or output is refused at start, so give them real
  types, never `any`: an exported interface (`export interface CreateOrder`; `leyyo extract` records it
  under the namespace's prefix, an interface that is not exported has no FQN) or a class.
- Read settings through a `@Config` class in `src/config/` (`@Field` with its rules, e.g. `@Port()`),
  never `process.env`: a bad value fails the start at the config load, naming the key.
- What the application runs on (its server, databases, brokers) is attached in one place, `process()`
  of `src/leyyo/attach.ts`, one `this.add(...)` each; the tests attach what they need themselves.
- Never edit `src/assets/leyyo/types.json` or `src/leyyo/gen/`; `leyyo extract` writes them (`npm install`, `dev`, `build` and `test` run it).
- Import every controller from `__ENTRY__`, so it is registered before the start.
- Tests call handlers through the whole pipeline with `app().call(Controller, 'method', input)`.

## Documentation of the packages

Every `@leyyo/*` package documents itself for the version installed here:
`node_modules/@leyyo/<package>/dist/llms.md` (what it does, an example per API, its decorators,
config keys, errors, and the NestJS way next to the Leyyo way). Read it before using a package;
do not rely on what you remember of NestJS.

<!-- leyyo:llms:start -->

`leyyo add` and `leyyo update` list the docs of the installed packages here.

<!-- leyyo:llms:end -->
