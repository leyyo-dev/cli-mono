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

- [13][hot] Type reflection, step B, what is left (the rest done 2026-11-17: tags into `rules` in
  their written order, format options into `options`, `ServerSet<T>` and `Secret<T>`, utility types
  kept, wrappers unwrapped, a note on the pipes that are not idempotent): the fields of a rule's
  class expression (`defineRule(fqn, (params, Base) => class extends Base { ... })`) filled with its
  type parameters; `leyyo fill` reads only class declarations today, and how a rule's parameters
  reach its class is to be decided.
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
- [22][hot] Warn on rules a format already covers (user, 2026-11-18): `@Trim()` and `@IsNotEmpty()`
  on a `PlainText` field, `@IsInt()` on an `Integer` one, and a tag giving the same limit as a
  format option (`PlainText<{ max: 200 }> & leyyo.MaxLength<200>`). Keep the table with the
  formats, not in the CLI: a `covers` part of the validator spec in leyyo/core (the rule FQNs it
  implies, and its options mapped to tags: `{ max: 'leyyo.rule.MaxLength' }`), filled for the
  formats of leyyo/core and leyyo/rule-mono, written into the manifests so `leyyo gen` and
  `leyyo fill` see it also for packages the CLI does not import.
- [17][mid] Type reflection, step F, what is left (done 2026-11-17: shapes of other packages found
  by their `types.json` and put into the `packages` map; an application's merged file with the
  records it reaches, `merged: true`): the types of libraries without records flattened into the
  record with a note; the merged file copied next to a bundle by `leyyo build` ([6]).

## Size limits in `@leyyo/cli-eslint` (user, 2026-11-15)

- [5][mid] Give `@leyyo/cli-eslint` (empty today) the size limits with these defaults, all `warn`;
  a developer changes them in the project's `eslint.config.mjs`, never in another file:
  | Rule                                                                     | Default | ESLint | Sonar / PMD                    |
  | ------------------------------------------------------------------------ | ------- | ------ | ------------------------------ |
  | `leyyo/max-methods` (public methods of a service, no getters or setters) | 10      | none   | PMD 10, Sonar 35 (all methods) |
  | `leyyo/max-endpoints` (endpoints of a class that holds them)             | 10      | none   |                                |
  | `max-params`                                                             | 4       | 3      | Sonar 7                        |
  | `max-lines-per-function` (no blank lines, no comments)                   | 60      | 50     | off                            |
  | `complexity`                                                             | 15      | 20     | cognitive complexity 15        |
  | `max-depth`                                                              | 4       | 4      | 4                              |
  | `max-lines` per file (no blank lines, no comments)                       | 400     | 300    | 1,000                          |
  | `max-nested-callbacks`                                                   | 3       | 10     |                                |
  - Off in test files (`*.test.ts`, `*.spec.ts`): `max-lines-per-function`, `max-lines`,
    `max-nested-callbacks`.
  - `complexity` is ESLint's own; `eslint-plugin-sonarjs` is not added (user, 2026-11-15).
  - Left out: `max-statements` (noisy, seldom used), `max-classes-per-file` (the global `fil.1.4`
    lets small helper classes stay in the file).
  - Only public methods are counted, since the style rules (`sty.2.4.9`) put helpers into private
    methods; counting them would push helpers out of the class.
  - These two take over the size check of the leyyo `sty.3` that the core runs at startup today
    (`lifecycle/size-check.ts`, fixed at 10, silenced by `// claude-ignore sty.3`); the core's
    check is removed (leyyo/common-mono [63]). One check, in the editor, in `leyyo doctor` and in
    CI, its limit in the ESLint config; silenced with ESLint's own disable comment and a reason. `leyyo doctor`
    has the same check already (`checks.ts` of `@leyyo/cli-manifest`, fixed at 10, reading
    `claude-ignore` markers); the ESLint rules are built on it, and it takes the limit from the
    ESLint config instead of its constants.

## Bundles (user, 2026-11-15)

- [6][hot] Make `leyyo build` copy the assets of every package into a folder per package next to a
  bundle (`assets/@leyyo/core/i18n/en.json`), for `packageAssets` of the core (leyyo/common-mono
  [64]); the merged `leyyo.types.json` of an application goes beside them.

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
  `test.todo`. Its command table leaves out `leyyo run`.
- [21][mid] [6] and [17] speak of `leyyo build`, which is not a command: builds run `npm run build`,
  ending with `leyyo-build manifest`. Name the command that copies the assets (a new `leyyo build`,
  or `leyyo-build`).
