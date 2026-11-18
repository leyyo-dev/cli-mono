# Todo

- [1][low] Generate the catalogs (units) of `@leyyo/build` from the manifest, once a real lazy
  unit exists (user, 2026-11-06).
- [2][nth] Port what is left of the legacy `@leyyo/leyyo-cli`: the package.json rule engine
  (`apply`; the rules and their sessions do it now), `init`, `assets` (`copy-assets.cjs`), `minify`
  (terser, javascript-obfuscator) and the changelog writer.

## `leyyo migrate nest` (user, 2026-11-08)

- [3][low] Write a codemod on ts-morph (already used by the manifest reader `@leyyo/cli-manifest`)
  that turns a NestJS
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

## Type reflection (user, 2026-11-15)

- [16][mid] Type reflection, step E, what is left (done 2026-11-17: the `leyyo.fill` settings
  `ignore` and `replace`, notes on a union of formats, a redundant tag, a format named like a global
  and a setting that never matched, JSDoc `@deprecated`, `@example` and `@since` in the records,
  `leyyo gen --watch`; 2026-11-18 the warnings of `leyyo gen` and `leyyo fill` on what is said
  twice: a validator the format implies, `@ServerSet()` / `@Secret()` on `ServerSet<T>` /
  `Secret<T>`, a `@Field` repeating the type of an `@Infer` field, a tag written twice, `@Dto()` of
  an `@Infer` class, `@Strict()` with `@Dto({ extra: 'reject' })`): `leyyo doctor` offering a class
  for `@Infer` when its record matches its `@Field`s, and `--fix` removing redundant validators
  (never pipes); a note on a redundant pipe only when safe; the JSDoc tags in the catalog; the tests
  of a project generating `types.json` first (a Vitest global setup the templates of `leyyo new`
  write).
- [17][mid] Type reflection, step F, what is left (done 2026-11-17: shapes of other packages found
  by their `types.json` and put into the `packages` map; an application's merged file with the
  records it reaches, `merged: true`; 2026-11-18 the merged file goes next to a bundle with
  `leyyo-build assets`): the types of libraries without records flattened into the record with a
  note.

## Size limits in `@leyyo/cli-eslint` (user, 2026-11-15)

## Bundles (user, 2026-11-15)

## Editor support (user, 2026-11-15)

The workspaces `ts` (`@leyyo/cli-ts`), `eslint` (`@leyyo/cli-eslint`) and `schemas`
(`@leyyo/cli-schemas`) exist, empty; how they share the engine is in `CONTRIBUTING.md`.

- [7][hot] Write the first step of `@leyyo/cli-ts`: inside `FQN.of('…')` and `@Fqn('…')` complete
  the prefix of the package's `defineFqnScope` and the enclosing class name; warn when the last
  segment is not the class name and when an FQN is used twice in the project; a quick fix "add
  FQN" that runs `generate` of `@leyyo/cli`. Add `"leyyo": { "editor": { "entry": … } }` in
  package.json, next to `"leyyo": { "cli" }` (`prd.4.2`), so an area package brings its own
  completions, diagnostics and quick fixes and `@leyyo/cli-ts` loads them from the project's
  `node_modules`; the CLI never depends on the areas.
  - The forms to cover, as `leyyo g` writes them: `FQN.of('X')` (config, settings, enum, type,
    rule, unit, error params), `@Fqn(FQN)` on a DTO, and `src/fqn.ts` with
    `export const FQN = defineFqnScope('<prefix>')`. The prefix is read by `fqnPrefix` of
    `workspaces/base/src/generate/workspace.ts`; export it from `@leyyo/cli` instead of copying.
  - tsserver loads the plugin with `require`; it must hand back the plugin function (check whether
    an ESM `export { init as 'module.exports' }` or a `default` is what TypeScript reads).
  - The logic is pure functions over the AST, tested with a language service made in the test.
- [8][hot] Write `@leyyo/cli-eslint` (the mechanical leyyo rules with autofix, the same in the
  editor, in `leyyo doctor` and in CI) and `@leyyo/cli-schemas` (JSON schemas of `$i18n`, the
  settings and `cluster.yaml`); let `leyyo` write IntelliJ External Tools and a VS Code
  `tasks.json` for the repository commands (`commit`, `bump`, `publish`, `leyyo-all`).
- [9][hot] Bring the editor features of the other areas through `"leyyo": { "editor" }`, each
  built in its own monorepo: entity (field and action names, `@Field` against its validators),
  i18n (text keys, an error class without a text in `en.json` with a fix that adds it), HTTP (a
  method of a `*Api` contract missing in its controller), ctx (`defineAslRules` fields), env
  (`.env` keys against the `@Config` prefixes), gRPC (`.proto` against its contract). Template is
  template-mono [2].

## From the notes (user, 2026-11-17)

- [10][low] Decide the topic-name check (nam.9) per driver: MQTT topics use `/`, Pub/Sub has
  topics and subscriptions (`~/.claude/notes/leyyo-cli.md`, transport kinds).
- [11][mid] **`leyyo commit` and `leyyo bump`**: `commit` stages the version files (`git add`)
  before the guard runs and does not restore the index when it fails (`base/src/local/release.ts`
  near 113); `bump` alone writes the package.json files before it parses `package-lock.json`
  (`version.ts` near 359), so a broken lock leaves them half written; `npx buf` runs without
  `--no-install` (`local/proto.ts` near 96) (deep audit; audit 3, 4.5).
- [12][low] An **app template for `leyyo new`** (it makes library monorepos only;
  `assets/templates/` has `mono/`), with the first real leyyo app (`~/.claude/notes/leyyo-cli.md`).

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [18][mid] `workspaces/base/README.md` describes the cascade with `npm run version:bump` and `npm
run publish:<registry>`; `cluster.ts` now runs `npm install`, `npm run check`, a commit and the
  publish of `local/release.ts` (with the load check).
- [19][mid] `workspaces/base/README.md` says `generate` has 28 kinds; the code registers 41.
- [20][mid] `workspaces/runner/README.md` says `g test` writes `it.todo`; the code writes
  `test.todo`.
- [21][mid] [6] and [17] speak of `leyyo build`, which is not a command: builds run `npm run build`,
  ending with `leyyo-build manifest`. Name the command that copies the assets (a new `leyyo build`,
  or `leyyo-build`).

## `leyyo dev` (user, 2026-11-18)

- [22][mid] Run several services together with `leyyo dev`: the applications of a monorepo or the
  services of a playbook, each with its servers (one container per server, shared), their
  addresses given to each other (the URL of one service in the `.env` of those that call it) and
  their logs merged in one terminal, each line with its service. v1 runs one service (design in
  `docs/design.md`).

## GraphQL migration and schema-first (user, 2026-11-18)

- [23][hot] Convert `@nestjs/graphql` in `leyyo migrate nest` ([3]): `@Resolver`, `@Query`,
  `@Mutation`, `@Subscription`, `@ResolveField`, `@Parent`, `@Args`, `@ObjectType`, `@InputType`,
  `@Field(() => Int)`, `@InterfaceType`, `createUnionType`, `registerEnumType` and the federation
  decorators of `@nestjs/graphql` to their Leyyo counterparts (leyyo/graphql-mono, its [7]), in the
  same report and `TODO(leyyo-migrate)` marks; the converted schema is compared with the old one
  (no field added, removed or retyped), so its clients do not break. [3] itself is `low`: this item
  needs its base, or is built with it.
- [24][hot] Generate Leyyo code from a GraphQL SDL (schema-first), like the `.proto` path of gRPC:
  `leyyo generate graphql --from schema.graphql` writes the DTO classes, enums, unions and resolver
  stubs, so an existing schema (an Apollo Server or another subgraph moving to Leyyo, or a contract
  agreed first) stays exactly as it is.
  - Custom scalars map to formats by a table (`DateTime`, `Email`, `URL`, ...); an unknown one is a
    `TODO` with its name.
  - SDL unions carry no discriminator: map them by `__typename` to the union model of the core.
  - Federation directives (`@key`, `@external`, `@requires`, `@provides`, `@shareable`) map to the
    decorators of leyyo/graphql-mono [7].
  - Rules SDL cannot hold (lengths, patterns) are left to the developer, marked in the report.
  - The schema of the generated code equals the source SDL; a test checks it.
