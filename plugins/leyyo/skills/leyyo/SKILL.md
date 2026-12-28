---
name: leyyo
description: Write, change or review code of a Leyyo application or package (imports from @leyyo/*, a src/leyyo folder, leyyo extract). Leyyo looks like NestJS but is not; use this before writing a controller, service, DTO, config, entity, consumer or test in such a project.
---

# Leyyo code

Leyyo looks like NestJS at first sight but is not NestJS. Do not write it from memory: ask the
project, which answers for the versions installed in it.

## Before writing

1. Read the project's `AGENTS.md` (or `CLAUDE.md`): its commands and rules come first.
2. Ask the `leyyo` MCP server of this plugin:
   - `leyyo_docs` with the words of the task (`["retry", "consumer"]`): the sections of the
     installed packages' docs.
   - `leyyo_list` for what exists already (routes, decorators, config keys, errors), with `deps`
     for what the installed packages bring.
   - `leyyo_search` for a published package that brings what is missing; install it with
     `npx --no-install leyyo add <package>`.
3. Without the server, read `node_modules/@leyyo/<package>/dist/llms.md` of each package you use.

When the docs do not show an API, it does not exist: say so instead of guessing a name.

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

## Writing

- Make new files with `leyyo_generate` (or `npx --no-install leyyo generate <kind>`): it writes the file, its
  export, its texts and a test.
- Never edit what `leyyo extract` writes (`src/assets/leyyo/types.json`, `src/leyyo/gen/`, `*.gen.ts`).
- What applies to a handler, a class or a field: `leyyo_explain`.

## Before saying it is done

1. `npm run fix`, then `npm run check`; the check must pass.
2. `leyyo_doctor` for the project's rules.
3. After a run of the application, `leyyo_todos`: its developer errors, each with a hint and a fix.
