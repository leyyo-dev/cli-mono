<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
          ░██░██
          ░██
 ░███████ ░██░██       ░██░████░██    ░██░████████ ░████████  ░███████ ░██░████
░██    ░██░██░██░██████░███    ░██    ░██░██    ░██░██    ░██░██    ░██░███
░██       ░██░██       ░██     ░██    ░██░██    ░██░██    ░██░█████████░██
░██    ░██░██░██       ░██     ░██   ░███░██    ░██░██    ░██░██       ░██
 ░███████ ░██░██       ░██      ░█████░██░██    ░██░██    ░██ ░███████ ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 cli
🟩 bin

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/cli-runner

The `leyyo` and `leyyo-all` commands. They find `cluster.yaml` in the current folder or a parent
(see `@leyyo/cli`).

Install it once per machine: `npm i -g @leyyo/cli-runner`. Nothing a CI runs (`npm ci`,
`npm run build`, `npm test`, `npm run check`) needs it; it is for the developer's desk.

| `leyyo <command>` (this project)                                                                                  | What it does                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bump [minor\|major\|patch\|beta\|rc\|x.y.z]`                                                                     | raises the version of every version file (the build number by default) and the lock file                                                                                                                                                                                                                                                                                    |
| `commit "<message>" [--staged]`                                                                                   | `git add -A` (or only the staged files), raises the build number when needed, commits                                                                                                                                                                                                                                                                                       |
| `publish [-m "<message>"] [--registry k] [--minify] [--dry-run]`                                                  | commits (with a message), pushes, tests, builds, publishes what the registry lacks (Verdaccio by default)                                                                                                                                                                                                                                                                   |
| `assets`                                                                                                          | `src/assets` → `dist/assets` in every package folder                                                                                                                                                                                                                                                                                                                        |
| `banner`                                                                                                          | the ASCII banner at the top of every README                                                                                                                                                                                                                                                                                                                                 |
| `minify`                                                                                                          | terser over `dist/**/*.js` with source maps; class and function names kept                                                                                                                                                                                                                                                                                                  |
| `guard` / `guard install`                                                                                         | the pre-commit version check / sets up `.githooks/pre-commit`                                                                                                                                                                                                                                                                                                               |
| `clean-check`                                                                                                     | fails unless the tree matches a pushed commit                                                                                                                                                                                                                                                                                                                               |
| `status` (default)                                                                                                | version, git state, staged message, what it uses and serves (needs `cluster.yaml`)                                                                                                                                                                                                                                                                                          |
| `stage <message>` / `unstage`                                                                                     | stages or drops the message of the next commit or publish                                                                                                                                                                                                                                                                                                                   |
| `version [--registry k]`                                                                                          | local version of each package and the one in the registry                                                                                                                                                                                                                                                                                                                   |
| `clear-dist` / `clear-nm`                                                                                         | deletes `dist/` / `node_modules/` (the lock file stays)                                                                                                                                                                                                                                                                                                                     |
| `list <errors\|literals\|enums\|config\|routes\|resolvers\|services\|...\|all> [--deps] [--json\|--md] [-w <ws>]` | what the packages define, read from their sources (`@leyyo/build`); at a monorepo root every workspace; `--deps` adds the dependencies                                                                                                                                                                                                                                      |
| `routes`, `config`                                                                                                | `list routes`, `list config`                                                                                                                                                                                                                                                                                                                                                |
| `openapi [--out <file>] [-w <ws>]`                                                                                | an OpenAPI 3.1 document of the HTTP contracts, from the sources and the dependencies' manifests                                                                                                                                                                                                                                                                             |
| `start [-w <app>] [--prod]`                                                                                       | runs the `dev` script of the application (`x-bare-app`, `x-nest-app`); `--prod` runs `build`, then `start`                                                                                                                                                                                                                                                                  |
| `add <name[@range]> [-w <ws>] [--no-install]`                                                                     | adds a package: peer and dev dependency of a component (`one`), dependency of an app, with its missing `@leyyo` peers; notes how to attach a provider                                                                                                                                                                                                                       |
| `doctor [--fix]`                                                                                                  | checks the mechanical rules (keywords, package.json fields, scripts, `.gitignore`, the hook, `.nvmrc`, banners, `src/assets`, the package guard) and, from the manifests, missing texts, file names, config folders, duplicate FQNs and the targets, repeats, required class decorators and conflicts of decorators; `--fix` fixes what it can; fails while problems remain |
| `info [--scope @x] [--registry k]`                                                                                | every `@leyyo` dependency: its ranges, installed copies and the registry version; warns on old ranges (`npm.2.1`) and second copies (`one`)                                                                                                                                                                                                                                 |
| `update [--dry-run] [--no-install] [--scope @x] [--registry k]`                                                   | raises every `@leyyo` range below the registry version to `^<version>` (links `*` stay), then `npm install`                                                                                                                                                                                                                                                                 |
| `new <name> [--scope @x] [--github org] [--doc "<text>"] [--no-git] [--no-banner]`                                | creates the Leyyo monorepo `<name>-mono` here with its base workspace; also `npm create @leyyo <name>`                                                                                                                                                                                                                                                                      |
| `generate <kind> <Name>` / `g` (`--dry-run`, `-w <workspace>`)                                                    | writes a new file of a kind with its export, text and test; see "Generate" below                                                                                                                                                                                                                                                                                            |

| `leyyo-all <command>` (every project)                          | What it does                                    |
| -------------------------------------------------------------- | ----------------------------------------------- |
| `show` (default)                                               | version, git state and staged message of each   |
| `graph`                                                        | what each project uses, in publish order        |
| `pull`, `install`, `check`, `lint`, `format`, `test`, `doctor` | the command in every project, one after another |
| `clear-dist` / `clear-nm`                                      | deletes `dist/` / `node_modules/` everywhere    |
| `publish [--force] [--registry k] [names...]`                  | the cascade publish of `@leyyo/cli`             |

`help` lists the commands. Publishing to npm (`--registry npm`) is the developer's own call.

## Generate

`leyyo generate <kind> <Name> [flags]` (`leyyo g`) writes a new file into the package of the
current folder (at a monorepo root, `-w <workspace>` names one). The name may be written as
`order-locked`, `OrderLocked` or `OrderLockedError`. Besides the file it adds, when they apply:

- the export to `src/index.ts` (published components only), in the order of the paths;
- the English text to `src/assets/i18n/en.json`: under `<prefix>.error` (errors, validators), or
  one per value under the literal's FQN;
- a test, `test/<file>.test.ts`, numbered with the next free file number.

It never overwrites: when a new file exists already, nothing is written. `--dry-run` only lists
the files. The written files are formatted with the project's Prettier. A package the new code
imports but the workspace does not depend on is reported with its `npm i` line. FQNs come from
`src/fqn.ts` (`FQN.of('X')`), so every kind but `fqn` needs it first.

| Kind             | Example                                                                                             | Writes                                                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fqn`            | `g fqn com.acme.sales`                                                                              | `src/fqn.ts` with `defineFqnScope`                                                                                                                      |
| `error`          | `g error OrderLocked --parent conflict --params orderId:integer,lockedBy`                           | `src/errors/order-locked.error.ts`; with params a typed constructor and getters                                                                         |
| `dto`            | `g dto Order --fields id:integer,note:text?,size:integer=10 [--generic T]`                          | `src/order.dto.ts`                                                                                                                                      |
| `dto`            | `g dto UpdateOrder --from Order --partial` (or `--pick a,b`, `--omit a`)                            | a DTO derived with `PartialType`, `PickType` or `OmitType`                                                                                              |
| `config`         | `g config Orders --fields host:text,timeoutMs:integer=3000 --secret a --url b`                      | `src/config/orders.config.ts`, prefix `ORDERS` (`--prefix` changes it)                                                                                  |
| `validator`      | `g validator IsEven [--option integer] [-m "<message>"]`                                            | `src/validators/is-even.ts` with `defineValidator`                                                                                                      |
| `literal`        | `g literal OrderStatus --values draft,in-progress,closed [--no-type]`                               | `src/order-status.ts` (`lit` case 1); with `--no-type` only `OrderStatusItems` in `src/constants.ts`; registered in `src/literals.ts`, a text per value |
| `asl`            | `g asl Sales --fields tenantId,locale:text=tr --set-once tenantId --pii a --propagate locale`       | `src/sales.ctx.ts`: `SalesCtx` and `salesCtx = defineAslRules(...)`                                                                                     |
| `enum`           | `g enum PaymentMethod --values credit-card,bank-transfer`                                           | `src/payment-method.ts` with `defineEnum` and a text per value (a literal is preferred, `lit.2.7`)                                                      |
| `type`           | `g type Iban`                                                                                       | `src/types/iban.ts`: `ibanType` with `defineType`                                                                                                       |
| `view` / `group` | `g view User --keys public,admin [--default]`                                                       | `src/user.view.ts`: `UserView = defineView(...)` for `@Expose`; `group` for `@Groups`                                                                   |
| `decorator`      | `g decorator Tag [--targets method,field] [--option text] [--repeat multiple]`                      | `src/decorators/tag.ts` with `registry.define` and its factory                                                                                          |
| `pipe`           | `g pipe Trim [--mode beforeValidate] [--option integer]`                                            | `src/pipes/trim.ts` with `definePipe`                                                                                                                   |
| `rule`           | `g rule Timestamped`                                                                                | `src/rules/timestamped.ts` with `defineRule`: `class X extends Timestamped() {}`                                                                        |
| `preset`         | `g preset Title --parts "Field('text'),Pii()"`                                                      | `src/presets/title.ts` with `preset(...)` (parts from `@leyyo/core`)                                                                                    |
| `middleware`     | `g middleware Identify --kind enricher\|check\|interceptor [--contexts http] [--failure forbidden]` | `src/middleware/identify.ts` with `defineEnricher`, `defineCheck` or `defineInterceptor`                                                                |
| `service`        | `g service Order [--hooks bootstrap,ready,drain,shutdown]`                                          | `src/order.service.ts`: `@Injectable()` with the hook methods                                                                                           |
| `settings`       | `g settings Worker --fields batchSize:integer=500`                                                  | `src/worker.settings.ts`: `@Settings`, every field with a default                                                                                       |
| `overrider`      | `g overrider MyPriceService --target PriceService [--package x]`                                    | `src/my-price.service.ts`: `@Overrider(PriceService)`                                                                                                   |
| `unit`           | `g unit Reports`                                                                                    | `src/units/reports.unit.ts`: `reportsUnit = defineUnit(...)`                                                                                            |
| `area`           | `g area Storage`                                                                                    | `src/storage.provider.ts`: `StorageProvider`, `StorageSetup`, `provider.defineArea` (`prv`)                                                             |
| `provider`       | `g provider S3 --area storage [--package x]`                                                        | `src/s3-storage.provider.ts`: `S3StorageProvider` with `create()`                                                                                       |
| `contract`       | `g contract Order [--routes list,one,create,update,remove] [--fields name:text]`                    | `src/order.api.ts` (`@HttpApi('/orders')`), its input DTOs and `OrderDto` when missing                                                                  |
| `controller`     | `g controller Order` / `g controller Health --path /health`                                         | `src/order.controller.ts`: serves `OrderApi`, or has its own path                                                                                       |
| `remote`         | `g remote Order [--timeout 5000]`                                                                   | `src/order.remote.ts` of `OrderApi` and `OrderRemoteConfig` (`ORDER_REMOTE_BASE_URL`)                                                                   |
| `resource`       | `g resource Invoice [the flags of contract] [--no-controller] [--no-remote]`                        | the contract with its DTOs, the controller and the remote at once                                                                                       |
| `resolver`       | `g resolver Order [--type OrderDto]`                                                                | `src/order.resolver.ts`: a GraphQL resolver with one query; `--type` gives the type of its `@GraphqlField`s                                             |
| `test`           | `g test order-flow [--cases "lists the orders,adds one"]`                                           | `test/order-flow.test.ts` with the next free number, the cases as `it.todo`                                                                             |
| `workspace`      | `g workspace sales-types [--type x-js-component] [--like core] [--package @x/y]`                    | at a monorepo root: `workspaces/sales-types` set up like a sibling (package.json, tsconfig, vitest), listed in the root                                 |

Fields are `name:type`, `name:type?` (optional) or `name:type=default`; the type is a `@Field`
expression (`text`, `integer`, `number`, `boolean`, `T[]`...). `--dir <folder in src>` puts the
file elsewhere, `--doc "<text>"` sets its JSDoc. `leyyo generate help` lists the kinds.
