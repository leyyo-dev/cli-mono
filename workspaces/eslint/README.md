<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
          ░██░██                           ░██░██            ░██
          ░██                              ░██               ░██
 ░███████ ░██░██        ░███████  ░███████ ░██░██░████████░████████
░██    ░██░██░██░██████░██    ░██░██       ░██░██░██    ░██  ░██
░██       ░██░██       ░█████████ ░███████ ░██░██░██    ░██  ░██
░██    ░██░██░██       ░██              ░██░██░██░██    ░██  ░██
 ░███████ ░██░██        ░███████  ░███████ ░██░██░██    ░██   ░████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/cli-eslint

The ESLint plugin of the Leyyo rules: the size of classes, the same in the editor, in
`leyyo doctor` and in CI. The classes are recognized by the roles of `@leyyo/cli-manifest/roles`,
the ones the static manifest uses.

## Setup

```bash
npm install --save-dev @leyyo/cli-eslint
```

```ts
// eslint.config.ts
import leyyo from '@leyyo/cli-eslint';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  tseslint.configs.recommended,
  leyyo.configs.recommended,
  // A limit is changed here, after the recommended config, never in another file.
  { rules: { 'leyyo/max-methods': ['warn', { max: 12 }] } },
);
```

`leyyo new` writes it into a new project. The plugin needs the parser of typescript-eslint (for
the decorators); `@leyyo/cli-manifest` and `eslint` (9 or 10) are peers.

## Rules

| Rule                  | Counts                                                                                                                                                                                                                              | Option        |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `leyyo/max-methods`   | the public methods of a service (`@Injectable` and its aliases): no accessors, static, `private`, `protected`, `#x`, `_x` or `$test` methods                                                                                        | `{ max }`, 10 |
| `leyyo/max-endpoints` | the endpoints of a class that holds them (`@Controller`, `@HttpApi`, `@Listener`, `@Producer`, `@Subscriber`, `@Worker`, `@WsController`, `@GrpcController`, `@GraphqlResolver`, ...); a method with several routes is one endpoint | `{ max }`, 10 |

A decorator of an area imported from another package (a library with its own `@Listener`) does
not count; an aliased import (`Injectable as Service`) does. The finding stands on the class from
its first decorator, so a disable comment above the decorators silences it, with a reason:

```ts
// eslint-disable-next-line leyyo/max-endpoints -- the remote contract of the panel, extended whole
@HttpApi('/leyyo/scheduler')
export class SchedulerApi { ... }
```

## The recommended config

`leyyo.configs.recommended`, all `warn`:

| Rule                     | Limit                                          |
| ------------------------ | ---------------------------------------------- |
| `leyyo/max-methods`      | 10                                             |
| `leyyo/max-endpoints`    | 10                                             |
| `max-params`             | 4                                              |
| `max-lines-per-function` | 60, without blank lines and comments           |
| `complexity`             | 15                                             |
| `max-depth`              | 4                                              |
| `max-lines`              | 400 per file, without blank lines and comments |
| `max-nested-callbacks`   | 3                                              |

In test files (`*.test.ts`, `*.spec.ts`) `max-lines-per-function`, `max-lines` and
`max-nested-callbacks` are off.

## In `leyyo doctor`

`leyyo doctor` runs `leyyo/max-methods` and `leyyo/max-endpoints` with the project's own ESLint and
config, over the `src` of the project and of its workspaces, and reports the findings as warnings
that never fail it. A project without ESLint, or without the plugin in its config, gets no size
warnings.
