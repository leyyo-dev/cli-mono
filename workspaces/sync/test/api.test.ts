import { afterAll, beforeAll, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Fqn, type HandlerContext } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import {
  InvalidPublicationError,
  ManifestConflictError,
  manifestDigest,
  type ManifestPublication,
  type ManifestPublicationResult,
  type SyncState,
  UnknownSyncKindError,
} from '@leyyo/cli-sync';
import {
  ManifestApi,
  type ManifestInput,
  SyncApi,
  type SyncInput,
  type SyncPath,
} from '@leyyo/cli-sync/api';
import { Controller, HTTP_RESPONSE, httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';

const states = new Map<string, SyncState>();
const manifests = new Map<string, string>();
/** The manifest as the last controller call got it. */
let received: object | undefined;
let base = '';

// A server of definitions is an application of any namespace, never of `leyyo.`.
@Fqn('velo.registry.SyncController')
@Controller()
class SyncController extends SyncApi {
  override get({ kind, package: name }: SyncPath): Promise<SyncState> {
    if (kind !== 'i18n') {
      throw new UnknownSyncKindError({ kind });
    }
    return Promise.resolve(states.get(name) ?? { version: null, definitions: [] });
  }

  override put(input: SyncInput): Promise<SyncState> {
    const own = new Set(input.definitions.map((d) => d.name));
    const held = states.get(input.package)?.definitions ?? [];
    states.set(input.package, {
      version: input.version,
      definitions: [
        ...input.definitions.map((d) => ({ ...d, isUnused: false })),
        ...held.filter((d) => !own.has(d.name)).map((d) => ({ ...d, isUnused: true })),
      ],
    });
    return this.get(input);
  }
}

@Fqn('velo.registry.ManifestController')
@Controller()
class ManifestController extends ManifestApi {
  override put(input: ManifestInput, ctx?: HandlerContext): Promise<ManifestPublicationResult> {
    const { package: name, version, manifest, dependencies } = input;
    received = manifest;
    const digest = manifestDigest.of(manifest);
    const isTrue =
      digest === input.digest &&
      (dependencies === undefined ||
        dependencies.digest === manifestDigest.ofSbom(dependencies.sbom));
    if (!isTrue) {
      throw new InvalidPublicationError({ package: name, version, reason: 'another digest' });
    }
    const key = `${name}@${version}`;
    const held = manifests.get(key);
    if (held !== undefined && held !== digest) {
      throw new ManifestConflictError({ package: name, version, digest: held });
    }
    manifests.set(key, digest);
    if (held === undefined) {
      ctx?.find(HTTP_RESPONSE)?.setStatus(201);
    }
    return Promise.resolve({
      outcome: held === undefined ? 'created' : 'same',
      package: name,
      version,
      digest,
    });
  }
}

const call = async (method: string, at: string, body?: unknown): Promise<[number, unknown]> => {
  const response = await fetch(`${base}${at}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return [response.status, await response.json()];
};

beforeAll(async () => {
  const server = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
  httpServer.mount({ controllers: [SyncController, ManifestController] });
  const { port } = await server.listen();
  base = `http://127.0.0.1:${String(port)}`;
});
afterAll(async () => {
  await httpServer.close();
  httpServer.$testReset();
});
beforeEach(() => {
  states.clear();
  manifests.clear();
});

describe('the contract of a sync server', () => {
  const AT = '/leyyo/sync/i18n/%40acme%2Forders';
  const definition = {
    catalog: 'acme.orders#errors',
    type: 'errors',
    key: 'OrderGoneError',
    source: { language: 'en', text: '  The order <b>{{id}}</b> is gone ' },
  };
  const NAME = 'acme.orders#errors/OrderGoneError';

  test('[cli-t1211] an application serves the routes under /leyyo/ by extending it; a definition stays as it came', async () => {
    testMatch.same(await call('GET', AT), [200, { version: null, definitions: [] }]);
    const held = { name: NAME, definition, isUnused: false };
    testMatch.same(
      await call('PUT', AT, {
        format: 1,
        version: '1.2.0',
        definitions: [{ name: NAME, definition }],
      }),
      [200, { version: '1.2.0', definitions: [held] }],
    );
    testMatch.same(await call('PUT', AT, { format: 1, version: '1.3.0', definitions: [] }), [
      200,
      { version: '1.3.0', definitions: [{ ...held, isUnused: true }] },
    ]);
    assert.deepEqual([...states.keys()], ['@acme/orders']);
  });

  test('[cli-t1212] a kind the server does not keep is a 404, a format it does not know a 4xx that registers nothing', async () => {
    assert.equal((await call('GET', AT.replace('i18n', 'enum')))[0], 404);
    const [status] = await call('PUT', AT, { format: 2, version: '1.0.0', definitions: [] });
    assert.ok(status === 400 || status === 422, String(status));
    assert.equal(states.size, 0);
  });
});

describe('the contract of a manifest server', () => {
  const AT = '/leyyo/manifest/%40acme%2Forders/1.2.0';
  const publicationOf = (manifest: object, more: object = {}): ManifestPublication => ({
    format: 1,
    package: '@acme/orders',
    version: '1.2.0',
    digest: manifestDigest.of(manifest),
    source: { commit: 'a'.repeat(40) },
    generator: { name: '@leyyo/cli', version: '2.0.0' },
    manifest,
    ...more,
  });
  const manifest = {
    version: 5,
    package: { name: '@acme/orders', version: '1.2.0' },
    entries: [{ name: 'A', doc: ' <i>é</i>\u0001 ', values: [1.5, null, true], nested: { a: {} } }],
  };

  test('[cli-t1213] the manifest arrives as it was sent, so its digest holds: created, same, then a conflict', async () => {
    const sbom = { bomFormat: 'CycloneDX', metadata: { tools: ['x'] }, components: [] };
    const sent = publicationOf(manifest, {
      dependencies: {
        digest: manifestDigest.ofSbom(sbom),
        scope: 'production',
        source: 'package-lock.json',
        sbom,
      },
    });
    const answer = { package: '@acme/orders', version: '1.2.0', digest: sent.digest };
    testMatch.same(await call('PUT', AT, sent), [201, { outcome: 'created', ...answer }]);
    assert.deepEqual(received, manifest);
    testMatch.same(await call('PUT', AT, sent), [200, { outcome: 'same', ...answer }]);
    assert.equal((await call('PUT', AT, publicationOf({ ...manifest, entries: [] })))[0], 409);
    assert.equal(manifests.get('@acme/orders@1.2.0'), sent.digest);
  });

  test('[cli-t1214] a digest that is not of the content is a 422; a body of several MiB is read, past the limit of the server', async () => {
    const wrong = { ...publicationOf(manifest), digest: `sha256:${'0'.repeat(64)}` };
    assert.equal((await call('PUT', AT, wrong))[0], 422);
    assert.equal(manifests.size, 0);
    const large = { ...manifest, entries: ['x'.repeat(3 * 1024 * 1024)] };
    assert.equal((await call('PUT', AT, publicationOf(large)))[0], 201);
  });
});
