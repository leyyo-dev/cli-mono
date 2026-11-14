# Todo

- [1][low] Generate the catalogs (units) of `@leyyo/build` from the manifest, once a real lazy
  unit exists (user, 2026-11-06).
- [2][nth] Port what is left of the legacy `@leyyo/leyyo-cli`: the package.json rule engine
  (`apply`; the rules and their sessions do it now), `init`, `assets` (`copy-assets.cjs`), `minify`
  (terser, javascript-obfuscator) and the changelog writer.

## `leyyo migrate nest` (user, 2026-11-08)

- [3][low] Write a codemod on ts-morph (already used by the manifest reader `@leyyo/cli-manifest`) that turns a NestJS
  project into a Leyyo one. After the refactor of the core, while its APIs stand still. Its first
  user is the move of the NestJS projects to impala-rd: every fix done by hand there becomes a
  rule of the codemod.
  - First `--dry-run`: a report only, no file touched: what converts, what doesn't and where
    ("82% converts by itself, 14 places by hand").
  - What it can't convert it marks with `// TODO(leyyo-migrate): ...` and lists in the report;
    never skipped silently.
  - Expected: 70-90% of the work converted mechanically.
  - The mapping:
    | NestJS                                            | Leyyo                                   | Effort                    |
    | ------------------------------------------------- | --------------------------------------- | ------------------------- |
    | `@Injectable`, `OnModuleInit` and the other hooks | `@Injectable`, `@OnBootstrap`, ...      | easy                      |
    | `@Controller`, `@Get`, `@Post`, ...               | the same names                          | easy                      |
    | class-transformer `@Exclude` / `@Expose`          | `@Exclude` / `@Expose`                  | easy                      |
    | legacy decorator options in tsconfig              | TC39 decorators                         | easy                      |
    | constructor injection                             | `inject()` fields or `@Inject accessor` | medium, mechanical        |
    | `@Param`, `@Query`, `@Body` parameters            | one input DTO (`@Input`), generated     | medium                    |
    | class-validator (`@IsString`, `@IsEmail`, ...)    | `@Field` and the validators             | medium, a mapping table   |
    | string tokens (`@Inject('X')`)                    | `token<T>(fqn)`                         | medium: a name and a type |
    | `HttpException` and its subclasses                | the error classes of `@leyyo/core`      | medium                    |
    | guards, interceptors, pipes                       | checks, interceptors, pipes             | medium                    |
    | `@MessagePattern`, `@EventPattern`                | broker hosts                            | medium                    |
    | `@nestjs/config`, `configService.get('X')`        | `@Config` DTOs                          | hard                      |
    | modules, `forRoot` / `forRootAsync`               | loaders, `container.provide`            | hard                      |
    | exception filters, request scope                  | none or different                       | by hand                   |
    | Jest tests, `Test.createTestingModule`            | Vitest and the test kit                 | by hand                   |
  - Out of scope: the data layer (TypeORM, Mongoose, Prisma); a guide instead.
