<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
         888 d8b
         888 Y8P
         888
 .d8888b 888 888        .d8888b  888  888 88888b.   .d8888b
d88P"    888 888        88K      888  888 888 "88b d88P"
888      888 888 888888 "Y8888b. 888  888 888  888 888
Y88b.    888 888             X88 Y88b 888 888  888 Y88b.
 "Y8888P 888 888         88888P'  "Y88888 888  888  "Y8888P
                                      888
                                 Y8b d88P
                                  "Y88P"
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js 24 or later, on a server.

# @leyyo/cli-sync

The contract of a server that `leyyo sync` registers with. A registry of what the packages define (the
texts, the config fields, the errors) or a catalog of their manifests implements it; the CLI is
the caller. It depends on nothing of the CLI.

| Entry                 | What it has                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `@leyyo/cli-sync`     | the types of the calls, `manifestDigest`, `UnknownSyncKindError`, `ManifestConflictError`, `InvalidPublicationError` |
| `@leyyo/cli-sync/api` | `SyncApi` and `ManifestApi`, the routes a leyyo server extends; needs `@leyyo/common-http`                           |

## Setup

```bash
npm install @leyyo/cli-sync @leyyo/common-http
```

## A server of definitions

`GET` and `PUT /leyyo/sync/{kind}/{package}`. A route of the application under `/leyyo/` is refused,
so the controller extends the contract:

```ts
import { UnknownSyncKindError, type SyncState } from '@leyyo/cli-sync';
import { SyncApi, type SyncInput, type SyncPath } from '@leyyo/cli-sync/api';

@Fqn('velo.registry.SyncController')
@Controller()
@Authenticate()
class SyncController extends SyncApi {
  override async get({ kind, package: name }: SyncPath): Promise<SyncState> {
    if (kind !== 'i18n') {
      throw new UnknownSyncKindError({ kind });
    }
    return (await this._store.find(name)) ?? { version: null, definitions: [] };
  }

  override put(input: SyncInput): Promise<SyncState> {
    return this._store.register(input);
  }
}
```

The contract has no authentication; the controller carries the application's own. What a `PUT` does:

- All definitions of one version come at once and are applied as a whole or not at all.
- A definition that the same or a higher version no longer has is marked `isUnused`, never deleted.
- An older version only adds what is missing.
- `definition` is kept and answered as it came; a newer CLI may add fields.
- A 404 says only that the kind is unknown. A package never seen is `{ version: null, definitions: [] }`.

For `i18n` a definition is `{ catalog, type, key, source? }`; `source` is `{ language, text }`, the text
the code has. When it is another one than the server held, the translations are outdated. One that
had no `source` before is seen for the first time, not changed. The texts themselves go over `I18nCatalogApi` of `@leyyo/i18n`, which a server that takes `i18n` serves too.

## A server of manifests

`PUT /leyyo/manifest/{package}/{version}`, each version once and for good:

```ts
class ManifestController extends ManifestApi {
  override async put(
    input: ManifestInput,
    ctx?: HandlerContext,
  ): Promise<ManifestPublicationResult> {
    const { package: name, version, manifest } = input;
    const digest = manifestDigest.of(manifest);
    if (digest !== input.digest) {
      throw new InvalidPublicationError({ package: name, version, reason: 'another digest' });
    }
    const held = await this._store.keep(name, version, digest, manifest);
    if (held !== undefined && held !== digest) {
      throw new ManifestConflictError({ package: name, version, digest: held });
    }
    if (held === undefined) {
      ctx?.find(HTTP_RESPONSE)?.setStatus(201);
    }
    return { outcome: held === undefined ? 'created' : 'same', package: name, version, digest };
  }
}
```

`dependencies` is a snapshot of its own with its own digest (`manifestDigest.ofSbom`); a server that
keeps none leaves the field out of its answer. The digest is SHA-256 over canonical JSON (RFC 8785).

Both `PUT` routes read a body up to 16 MiB, also when the server's own limit is lower.
