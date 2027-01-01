import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { type DeveloperError, logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { fieldDefaults, LIST_WORDS, type Manifest, readManifest } from '@leyyo/cli-manifest';
import { manifestDigest, type ManifestPublication } from '@leyyo/cli-sync';
import { i18nCatalogFiles } from '@leyyo/i18n';
// Everything from the sources: the sync classes are not exported, and a second copy of the package
// (its build, under `--mode dist`) would define the FQNs of its errors twice.
import { cli, CliCommandError, nodeShell } from '../src/index.ts';
import { FetchProvider } from '@leyyo/http-fetch';
import { syncKinds } from '../src/local/sync-kinds.ts';
import { syncTask } from '../src/local/sync.ts';

const KINDS = ['i18n', 'config', 'secret', 'enum', 'error', 'schema'];
const TOKEN = 'tok-of-the-pipeline';
/** Values that are never to leave the machine, nor to be printed. */
const HIDDEN = ['pw-in-the-code', 'pw-of-the-url', 'pw-forgotten'];

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
};
const read = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Writes the build of a package as `leyyo build` does: the manifest and the texts. */
function build(dir: string): void {
  write(path.join(dir, 'dist/leyyo.manifest.json'), readManifest(dir));
  fs.rmSync(path.join(dir, 'dist/assets'), { recursive: true, force: true });
  if (fs.existsSync(path.join(dir, 'src/assets'))) {
    fs.cpSync(path.join(dir, 'src/assets'), path.join(dir, 'dist/assets'), { recursive: true });
  }
}

const CONFIG = [
  "@Config('velo.orders.OrderConfig', { prefix: 'ORDERS' })",
  'export class OrderConfig {',
  "  @Field('leyyo.core.Integer')",
  '  timeoutMs = 30 * 1000;',
  "  @Field('leyyo.core.PlainText')",
  '  region!: string;',
  "  @Field('leyyo.core.PlainText')",
  "  brokerUrl = 'amqp://app:pw-of-the-url@mq';",
  "  @Field('leyyo.core.PlainText')",
  "  adminPassword = 'pw-forgotten';",
  "  @Field('leyyo.core.PlainText')",
  '  @Secret()',
  "  signingKey = 'pw-in-the-code';",
  '}',
  '',
].join('\n');

/** A monorepo with a built `orders` workspace: errors, a config section, texts in en and tr. */
function makeRepo(): { root: string; orders: string } {
  const root = testKit.tempFolder({}).path;
  write(path.join(root, 'package.json'), {
    name: 'acme-mono',
    private: true,
    workspaces: ['workspaces/orders'],
  });
  const orders = path.join(root, 'workspaces/orders');
  write(path.join(orders, 'package.json'), { name: '@acme/orders', version: '1.2.0' });
  write(
    path.join(orders, 'src/errors.ts'),
    [
      "@ErrorDef({ message: 'Order {{orderId}} is locked', fqn: 'velo.orders.OrderLockedError' })",
      'export class OrderLockedError extends ConflictError {}',
      "@ErrorDef({ message: 'Order {{orderId}} is gone', fqn: 'velo.orders.OrderGoneError' })",
      'export class OrderGoneError extends NotFoundError {}',
      '',
    ].join('\n'),
  );
  write(path.join(orders, 'src/order.config.ts'), CONFIG);
  write(path.join(orders, 'src/assets/i18n/en.json'), {
    'velo.orders.error': { OrderLockedError: 'Order {{orderId}} is locked' },
    'velo.orders.OrderStatus': { open: 'Open', closed: 'Closed' },
    'velo.orders.Order': { meta: { name: 'Order' }, property: { total: 'Total' } },
  });
  write(path.join(orders, 'src/assets/i18n/tr.json'), {
    'velo.orders.error': { OrderLockedError: 'Sipariş {{orderId}} kilitli' },
    'velo.orders.OrderStatus': { open: 'Açık' },
  });
  build(orders);
  return { root, orders };
}

interface Held {
  definition: Record<string, unknown>;
  isUnused: boolean;
  /** What a person entered on the server. */
  value?: unknown;
}

/** A server of the contract (docs/design.md): the smallest one that keeps its rules. */
class FakeServer {
  readonly calls: { method: string; path: string; auth: string | undefined; body: string }[] = [];
  readonly catalogs = new Map<string, { name: string; type: string; values: unknown }>();
  readonly states = new Map<string, { version: string; held: Map<string, Held> }>();
  /** The kinds it knows. */
  kinds: string[] = [...KINDS];
  /** The manifests it keeps, by package and version; `undefined` when it takes none. */
  manifests: Map<string, string> | undefined = new Map();
  /** The snapshots of dependencies it keeps, by package, version and digest. */
  readonly snapshots = new Set<string>();
  keepsSnapshots = true;
  /** The packages the token may not publish. */
  forbidden: string[] = [];
  /** Answers every call with this status. */
  status: number | undefined;
  isSilent = false;
  /** Runs before a catalog is written, with the number of the attempt: another writer. */
  onCatalogWrite: ((name: string, attempt: number) => void) | undefined;
  /** How a catalog's version is sent. */
  tag = (version: string): string | undefined => `"${version}"`;
  url = '';
  private _attempts = 0;
  private readonly _http = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const at = decodeURIComponent(req.url ?? '');
      const method = req.method ?? '';
      this.calls.push({ method, path: at, auth: req.headers.authorization, body });
      const catalog = /^\/leyyo\/i18n\/catalogs\/(.+)$/.exec(at)?.[1];
      if (this.isSilent) {
        return;
      }
      if (catalog !== undefined && method === 'PUT') {
        this._attempts += 1;
        this.onCatalogWrite?.(catalog, this._attempts);
      }
      const [status, answer] =
        this.status !== undefined
          ? [this.status, {}]
          : catalog !== undefined && method === 'PUT' && !this._isAt(catalog, req.headers)
            ? [412, {}]
            : this._answer(method, at, body);
      const strong = catalog === undefined ? undefined : this.tag(this.versionOf(catalog) ?? '');
      // As a proxy that compresses: the tag of a compressed answer is weak.
      const isIdentity = req.headers['accept-encoding'] === 'identity';
      const tag = strong === undefined || isIdentity || method !== 'GET' ? strong : `W/${strong}`;
      res.writeHead(status, {
        'content-type': 'application/json',
        ...(tag === undefined ? {} : { etag: tag }),
      });
      res.end(JSON.stringify(answer));
    });
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this._http.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${String((this._http.address() as AddressInfo).port)}`;
  }

  async stop(): Promise<void> {
    this._http.closeAllConnections();
    await new Promise<void>((resolve) =>
      this._http.close(() => {
        resolve();
      }),
    );
  }

  reset(): void {
    this.calls.length = 0;
    this.catalogs.clear();
    this.states.clear();
    this.kinds = [...KINDS];
    this.manifests = new Map();
    this.snapshots.clear();
    this.keepsSnapshots = true;
    this.forbidden = [];
    this.status = undefined;
    this.isSilent = false;
    this.onCatalogWrite = undefined;
    this.tag = (version) => `"${version}"`;
    this._attempts = 0;
  }

  /** The version of a catalog: a hash of what it holds. */
  versionOf(name: string): string | undefined {
    const held = this.catalogs.get(name);
    return held === undefined
      ? undefined
      : createHash('sha256').update(JSON.stringify(held)).digest('hex').slice(0, 16);
  }

  /** Whether the condition of a write holds; one without a condition never does here. */
  private _isAt(name: string, headers: http.IncomingHttpHeaders): boolean {
    const version = this.versionOf(name);
    return version === undefined
      ? headers['if-none-match'] === '*'
      : headers['if-match'] === `"${version}"`;
  }

  writes(): string[] {
    return this.calls.filter((c) => c.method !== 'GET').map((c) => c.path);
  }

  held(kind: string, name: string): Held | undefined {
    return this.states.get(`${kind}/@acme/orders`)?.held.get(name);
  }

  private _answer(method: string, at: string, body: string): [number, unknown] {
    const catalog = /^\/leyyo\/i18n\/catalogs\/(.+)$/.exec(at)?.[1];
    if (catalog !== undefined) {
      if (method === 'PUT') {
        const put = JSON.parse(body) as { type: string; values: unknown };
        this.catalogs.set(catalog, { name: catalog, type: put.type, values: put.values });
      }
      const found = this.catalogs.get(catalog);
      return found === undefined ? [404, {}] : [200, found];
    }
    if (at.startsWith('/leyyo/manifest/')) {
      return this._publish(JSON.parse(body) as ManifestPublication);
    }
    const [, kind = '', name = ''] = /^\/leyyo\/sync\/([^/]+)\/(.+)$/.exec(at) ?? [];
    if (!this.kinds.includes(kind)) {
      return [404, {}];
    }
    const key = `${kind}/${name}`;
    if (method === 'PUT') {
      this._register(key, JSON.parse(body) as Parameters<FakeServer['_register']>[1]);
    }
    const state = this.states.get(key);
    return [
      200,
      {
        version: state?.version ?? null,
        definitions: [...(state?.held ?? [])].map(([n, h]) => ({ name: n, ...h })),
      },
    ];
  }

  private _publish(sent: ManifestPublication): [number, unknown] {
    if (this.manifests === undefined) {
      return [404, {}];
    }
    if (this.forbidden.includes(sent.package)) {
      return [403, {}];
    }
    const key = `${sent.package}@${sent.version}`;
    const digest = manifestDigest.of(sent.manifest);
    const held = this.manifests.get(key);
    this.manifests.set(key, held ?? digest);
    const outcome = held === undefined ? 'created' : held === digest ? 'same' : 'conflict';
    const snapshot = sent.dependencies && `${key} ${manifestDigest.ofSbom(sent.dependencies.sbom)}`;
    const isKept = snapshot !== undefined && this.keepsSnapshots && outcome !== 'conflict';
    const dependencies = isKept && this.snapshots.has(snapshot) ? 'same' : 'created';
    if (isKept) {
      this.snapshots.add(snapshot);
    }
    return [
      { created: 201, same: 200, conflict: 409 }[outcome],
      {
        outcome,
        package: sent.package,
        version: sent.version,
        digest: held ?? digest,
        ...(isKept ? { dependencies } : {}),
      },
    ];
  }

  private _register(
    key: string,
    body: { version: string; definitions: { name: string; definition: Record<string, unknown> }[] },
  ): void {
    const state = this.states.get(key) ?? { version: body.version, held: new Map<string, Held>() };
    this.states.set(key, state);
    const isOlder = body.version < state.version;
    for (const { name, definition } of body.definitions) {
      const known = state.held.get(name);
      if (known === undefined || !isOlder) {
        state.held.set(name, { ...known, definition, isUnused: false });
      }
    }
    if (!isOlder) {
      state.version = body.version;
      const names = new Set(body.definitions.map((d) => d.name));
      for (const [name, held] of state.held) {
        held.isUnused = !names.has(name);
      }
    }
  }
}

const server = new FakeServer();
let stdout = '';
let logged: ReturnType<typeof logger.$testCapture>;
/** What was printed and logged while a test ran. */
const output = (): string => stdout + JSON.stringify(logged);
/** Forgets it. */
const clearOutput = (): void => {
  stdout = '';
  logged.length = 0;
};

beforeAll(async () => {
  // As the leyyo bin does: the engine calls the server through HttpClient of @leyyo/http.
  FetchProvider.create().attach();
  await server.start();
});
afterAll(() => server.stop());
beforeEach(() => {
  server.reset();
  stdout = '';
  logged = logger.$testCapture();
  const keep = (chunk: string | Uint8Array): boolean => {
    stdout += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(keep);
  vi.spyOn(process.stderr, 'write').mockImplementation(keep);
  vi.stubEnv('LEYYO_SYNC_TOKEN', TOKEN);
  vi.stubEnv('LEYYO_SYNC_URL', server.url);
  vi.stubEnv('LEYYO_I18N_SERVER_TOKEN', '');
  vi.stubEnv('LEYYO_TEXT_SERVER_TOKEN', '');
});
afterEach(() => {
  logger.$testReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const code = (expected: string): ReturnType<typeof testMatch.error> =>
  testMatch.error({ params: { $code: expected } });

describe('leyyo sync i18n --out', () => {
  test('[cli-t250] writes one file { version, name, type, data } per catalog, empty where no text is known, and calls no server', async () => {
    const { root } = makeRepo();
    await cli.one(['sync', 'i18n', '--languages', 'en,tr', '--out', 'out'], root);
    const out = path.join(root, 'out');
    testMatch.same(fs.readdirSync(out).sort(), [
      'velo.orders#errors.json',
      'velo.orders.Order#meta.json',
      'velo.orders.Order#properties.json',
      'velo.orders.OrderStatus.json',
    ]);
    testMatch.same(read(path.join(out, 'velo.orders#errors.json')), {
      version: i18nCatalogFiles.version,
      name: 'velo.orders#errors',
      type: 'errors',
      data: {
        OrderLockedError: { en: 'Order {{orderId}} is locked', tr: 'Sipariş {{orderId}} kilitli' },
        // No text in the assets: the default message of the class, the rest empty.
        OrderGoneError: { en: 'Order {{orderId}} is gone', tr: '' },
      },
    });
    testMatch.like(read(path.join(out, 'velo.orders.OrderStatus.json')), {
      type: 'enum',
      data: { open: { en: 'Open', tr: 'Açık' }, closed: { en: 'Closed', tr: '' } },
    });
    testMatch.like(read(path.join(out, 'velo.orders.Order#properties.json')), {
      type: 'properties',
      data: { total: { en: 'Total', tr: '' } },
    });
    testMatch.like(read(path.join(out, 'velo.orders.Order#meta.json')), { type: 'entity' });
    // Without --languages: those of the texts.
    await cli.one(['sync', 'i18n', '--out', 'all'], root);
    testMatch.like(read(path.join(root, 'all/velo.orders.OrderStatus.json')), {
      data: { open: { en: 'Open', tr: 'Açık' } },
    });
    assert.equal(server.calls.length, 0);
  });

  test('[cli-t251] files are of i18n only, in languages that are codes; texts is gone', async () => {
    const { root } = makeRepo();
    for (const args of [
      ['config', 'error', '--out', 'out'],
      ['config', '--languages', 'en', '--out', 'out'],
      ['i18n', '--check', '--out', 'out'],
      ['--all', '--out', 'out'],
      ['i18n', '--languages', 'en'],
    ]) {
      await assert.rejects(cli.one(['sync', ...args], root), code('leyyo.cli.sync.files-usage'));
    }
    await assert.rejects(
      cli.one(['sync', 'i18n', '--out', 'out', '--languages', 'EN!'], root),
      code('leyyo.cli.sync.invalid-languages'),
    );
    await assert.rejects(cli.one(['texts', 'export'], root), code('leyyo.cli.unknown-command'));
  });
});

describe('leyyo sync', () => {
  test('[cli-t252] adds only the texts the server lacks, never overwriting one, with the token on every call', async () => {
    const { root } = makeRepo();
    server.catalogs.set('velo.orders#errors', {
      name: 'velo.orders#errors',
      type: 'errors',
      values: { OrderLockedError: { en: 'Edited on the server' } },
    });
    await cli.one(['sync', 'i18n', '--url', `${server.url}/`], root);
    testMatch.same(server.catalogs.get('velo.orders#errors'), {
      name: 'velo.orders#errors',
      type: 'errors',
      values: {
        OrderLockedError: { en: 'Edited on the server', tr: 'Sipariş {{orderId}} kilitli' },
        OrderGoneError: { en: 'Order {{orderId}} is gone' },
      },
    });
    testMatch.same(server.held('i18n', 'velo.orders#errors/OrderGoneError'), {
      definition: {
        catalog: 'velo.orders#errors',
        type: 'errors',
        key: 'OrderGoneError',
        source: { language: 'en', text: 'Order {{orderId}} is gone' },
      },
      isUnused: false,
    });
    assert.ok(server.calls.every((c) => c.auth === `Bearer ${TOKEN}`));
  });

  test('[cli-t1215] a source text changed in the code is told with its definition; the text of the server stays, and a key without a text has none', async () => {
    const { root, orders } = makeRepo();
    const file = path.join(orders, 'src/assets/i18n/en.json');
    const texts = read(file) as Record<string, Record<string, unknown>>;
    write(file, { ...texts, 'velo.orders.OrderStatus': { open: 'Open' } });
    write(path.join(orders, 'src/assets/i18n/tr.json'), {
      'velo.orders.OrderStatus': { closed: 'Kapalı' },
    });
    build(orders);
    await cli.one(['sync', 'i18n'], root);
    // No text in English: nothing says what the others are translated from.
    testMatch.same(server.held('i18n', 'velo.orders.OrderStatus/closed')?.definition, {
      catalog: 'velo.orders.OrderStatus',
      type: 'enum',
      key: 'closed',
    });
    write(file, { ...texts, 'velo.orders.OrderStatus': { open: 'Open for changes' } });
    build(orders);
    clearOutput();
    await assert.rejects(cli.one(['sync', 'i18n', '--check'], root));
    assert.ok(output().includes('~ velo.orders.OrderStatus/open (source)'), output());
    assert.ok(!output().includes('Open for changes'));
    await cli.one(['sync', 'i18n'], root);
    testMatch.like(server.held('i18n', 'velo.orders.OrderStatus/open'), {
      definition: { source: { language: 'en', text: 'Open for changes' } },
    });
    testMatch.like(server.catalogs.get('velo.orders.OrderStatus')?.values, {
      open: { en: 'Open' },
      closed: { tr: 'Kapalı' },
    });
    await cli.one(['sync', 'i18n', '--check'], root);
  });

  test('[cli-t1134] a text a translator saves between the read and the write stays: the catalog is read and merged again', async () => {
    const { root } = makeRepo();
    const name = 'velo.orders#errors';
    server.catalogs.set(name, { name, type: 'errors', values: {} });
    let saved = 0;
    server.onCatalogWrite = (catalog) => {
      if (catalog === name && saved < 2) {
        saved += 1;
        const text = `Saved in between ${String(saved)}`;
        server.catalogs.set(name, {
          name,
          type: 'errors',
          values: { OrderLockedError: { en: text }, [`Own${String(saved)}`]: { en: text } },
        });
      }
    };
    await cli.one(['sync', 'i18n'], root);
    testMatch.same(server.catalogs.get(name)?.values, {
      OrderLockedError: { en: 'Saved in between 2', tr: 'Sipariş {{orderId}} kilitli' },
      Own2: { en: 'Saved in between 2' },
      OrderGoneError: { en: 'Order {{orderId}} is gone' },
    });
  });

  test('[cli-t1135] a catalog another writer creates first is merged too, and one that never stands still ends with an error', async () => {
    const { root } = makeRepo();
    const name = 'velo.orders#errors';
    server.onCatalogWrite = (catalog, attempt) => {
      if (catalog === name) {
        server.catalogs.set(name, {
          name,
          type: 'errors',
          values: { OrderLockedError: { en: `Text ${String(attempt)}` } },
        });
      }
    };
    await assert.rejects(cli.one(['sync', 'i18n'], root), code('leyyo.cli.sync.busy'));
    server.onCatalogWrite = undefined;
    await cli.one(['sync', 'i18n'], root);
    testMatch.like(server.catalogs.get(name)?.values, {
      OrderGoneError: { en: 'Order {{orderId}} is gone' },
    });
  });

  test('[cli-t1136] an answer without a strong ETag is refused before anything is written', async () => {
    const { root } = makeRepo();
    const name = 'velo.orders#errors';
    server.catalogs.set(name, { name, type: 'errors', values: {} });
    for (const tag of [(): undefined => undefined, (v: string): string => `W/"${v}"`]) {
      server.tag = tag;
      await assert.rejects(cli.one(['sync', 'i18n'], root), code('leyyo.cli.sync.no-version'));
    }
    testMatch.same(server.catalogs.get(name)?.values, {});
  });

  test('[cli-t1123] without a kind it lists the kinds, each a word of leyyo list; an unknown one is refused', async () => {
    const { root } = makeRepo();
    await cli.one(['sync'], root);
    testMatch.same(
      logged.map((e) => e.fields?.['name']),
      [...KINDS, 'manifest'],
    );
    testMatch.same(
      syncKinds.words.filter((w) => !LIST_WORDS.includes(w)),
      [],
    );
    await assert.rejects(cli.one(['sync', 'route'], root), code('leyyo.cli.sync.unknown-kind'));
    await assert.rejects(cli.one(['sync', 'toString'], root), code('leyyo.cli.sync.unknown-kind'));
    assert.equal(server.calls.length, 0);
  });

  test('[cli-t1124] config sends definitions with plain defaults, secret the definition alone; no secret in a request or in the output', async () => {
    const { root } = makeRepo();
    await cli.one(['sync', '--all'], root);
    const section = {
      section: 'velo.orders.OrderConfig',
      aliases: [],
    };
    testMatch.same(server.held('config', 'velo.orders.OrderConfig#timeoutMs')?.definition, {
      ...section,
      field: 'timeoutMs',
      env: 'ORDERS_TIMEOUT_MS',
      type: 'leyyo.core.Integer',
      isRequired: false,
      hasDefault: true,
      default: 30_000,
    });
    testMatch.like(server.held('config', 'velo.orders.OrderConfig#region')?.definition, {
      isRequired: true,
      hasDefault: false,
    });
    for (const field of ['brokerUrl', 'adminPassword']) {
      const sent = server.held('config', `velo.orders.OrderConfig#${field}`)?.definition ?? {};
      testMatch.like(sent, { hasDefault: true, isDefaultHidden: true });
      assert.ok(!('default' in sent), field);
    }
    assert.equal(server.held('config', 'velo.orders.OrderConfig#signingKey'), undefined);
    testMatch.same(
      [...(server.states.get('secret/@acme/orders')?.held ?? [])],
      [
        [
          'velo.orders.OrderConfig#signingKey',
          {
            definition: {
              ...section,
              field: 'signingKey',
              env: 'ORDERS_SIGNING_KEY',
              type: 'leyyo.core.PlainText',
              isRequired: false,
            },
            isUnused: false,
          },
        ],
      ],
    );
    const sent = JSON.stringify(server.calls.map((c) => [c.path, c.body]));
    for (const value of [...HIDDEN, TOKEN]) {
      assert.ok(!sent.includes(value), `sent ${value}`);
      assert.ok(!output().includes(value), `printed ${value}`);
    }
    assert.ok(output().includes('ORDERS_ADMIN_PASSWORD looks like a credential'));
  });

  test('[cli-t1125] --dry-run and --check write nothing; the check fails on a difference and passes after the sync', async () => {
    const { root } = makeRepo();
    await cli.one(['sync', '--all', '--dry-run'], root);
    assert.ok(output().includes('config @acme/orders: + velo.orders.OrderConfig#region'), output());
    await assert.rejects(cli.one(['sync', '--all', '--check'], root), code('leyyo.cli.sync.open'));
    testMatch.same(server.writes(), []);
    await cli.one(['sync', '--all'], root);
    await cli.one(['sync', '--all', '--check'], root);
  });

  test('[cli-t1126] a second sync writes nothing; the same definitions under a new version are registered', async () => {
    const { root, orders } = makeRepo();
    await cli.one(['sync', '--all'], root);
    server.calls.length = 0;
    await cli.one(['sync', '--all'], root);
    testMatch.same(server.writes(), []);
    write(path.join(orders, 'package.json'), { name: '@acme/orders', version: '1.3.0' });
    build(orders);
    await cli.one(['sync', 'config', '--check'], root);
    await cli.one(['sync', 'config'], root);
    testMatch.same(server.writes(), ['/leyyo/sync/config/@acme/orders']);
    assert.equal(server.states.get('config/@acme/orders')?.version, '1.3.0');
  });

  test('[cli-t1127] a value of the server stays and is not printed; a removed definition is marked unused and comes back', async () => {
    const { root, orders } = makeRepo();
    await cli.one(['sync', 'config', 'secret', 'i18n'], root);
    const name = 'velo.orders.OrderConfig#timeoutMs';
    const held = server.held('config', name);
    assert.ok(held !== undefined);
    held.value = 'typed-on-the-server';
    write(
      path.join(orders, 'src/order.config.ts'),
      CONFIG.replace('30 * 1000', '5000').replace(/ {2}@Field\('[^']+'\)\n {2}region.*\n/, ''),
    );
    build(orders);
    clearOutput();
    await cli.one(['sync', 'config'], root);
    testMatch.like(server.held('config', name), {
      definition: { default: 5000 },
      value: 'typed-on-the-server',
      isUnused: false,
    });
    assert.ok(output().includes(`~ ${name} (default)`), output());
    assert.ok(output().includes('- velo.orders.OrderConfig#region (unused)'), output());
    assert.ok(!output().includes('typed-on-the-server'));
    testMatch.like(server.held('config', 'velo.orders.OrderConfig#region'), { isUnused: true });
    // Marked once: it is no difference any more.
    await cli.one(['sync', 'config', '--check'], root);
    write(path.join(orders, 'src/order.config.ts'), CONFIG);
    build(orders);
    await cli.one(['sync', 'config'], root);
    testMatch.like(server.held('config', 'velo.orders.OrderConfig#region'), { isUnused: false });
  });

  test('[cli-t1128] an older version only adds what the server lacks', async () => {
    const { root, orders } = makeRepo();
    await cli.one(['sync', 'config'], root);
    write(path.join(orders, 'package.json'), { name: '@acme/orders', version: '1.1.9' });
    write(
      path.join(orders, 'src/order.config.ts'),
      CONFIG.replace('30 * 1000', '1').replace('region!', 'zone!'),
    );
    build(orders);
    clearOutput();
    await cli.one(['sync', 'config'], root);
    assert.ok(output().includes('+ velo.orders.OrderConfig#zone'), output());
    assert.ok(!output().includes('(unused)') && !output().includes('~ '), output());
    assert.equal(server.states.get('config/@acme/orders')?.version, '1.2.0');
    testMatch.like(server.held('config', 'velo.orders.OrderConfig#timeoutMs'), {
      definition: { default: 30_000 },
    });
  });

  test('[cli-t1129] it reads the build: without one, or with one that differs from the sources, no call is made', async () => {
    const { root, orders } = makeRepo();
    write(path.join(orders, 'src/assets/i18n/tr.json'), { 'velo.orders.error': {} });
    await assert.rejects(cli.one(['sync', 'i18n'], root), code('leyyo.cli.sync.stale'));
    build(orders);
    write(path.join(orders, 'src/order.config.ts'), CONFIG.replace('region!', 'zone!'));
    await assert.rejects(cli.one(['sync', 'config'], root), code('leyyo.cli.sync.stale'));
    fs.rmSync(path.join(orders, 'dist'), { recursive: true });
    await assert.rejects(cli.one(['sync', 'config'], root), code('leyyo.cli.sync.not-built'));
    assert.equal(server.calls.length, 0);
  });

  test('[cli-t1130] a kind the server does not know is an error by name and left out of --all; a text server still gets the texts', async () => {
    const { root } = makeRepo();
    server.kinds = ['config'];
    await assert.rejects(cli.one(['sync', 'secret'], root), code('leyyo.cli.sync.not-taken'));
    await cli.one(['sync', '--all'], root);
    assert.ok(output().includes('the server does not know secret'), output());
    assert.ok(server.catalogs.has('velo.orders.OrderStatus'));
    assert.ok(server.states.has('config/@acme/orders'));
    // No server of the contract at all: the texts cannot be written either.
    server.status = 404;
    await assert.rejects(cli.one(['sync', '--all'], root), CliCommandError);
  });

  test('[cli-t257] 401 and 403 name the key of the token, 500 its status; the token is in neither', async () => {
    const { root } = makeRepo();
    for (const status of [401, 403]) {
      server.status = status;
      const error = await testTool.rejectionOf(cli.one(['sync', 'config'], root));
      assert.equal((error as DeveloperError).code, 'leyyo.cli.sync.refused');
      assert.ok(JSON.stringify((error as DeveloperError).params).includes('LEYYO_SYNC_TOKEN'));
      assert.ok(!JSON.stringify((error as DeveloperError).params).includes(TOKEN));
    }
    server.status = 500;
    const failure = await testTool.rejectionOf(cli.one(['sync', 'config'], root));
    assert.ok(failure instanceof CliCommandError);
    assert.ok(String(failure.params['command']).endsWith('(500)'));
    // As the bin logs it, with its causes.
    logger.named('velo.Test').error('command failed', failure);
    assert.ok(output().includes('(500)'));
    assert.ok(!output().includes(TOKEN));
  });

  test('[cli-t255] a server that does not answer ends the call after the timeout', async () => {
    const { root, orders } = makeRepo();
    server.isSilent = true;
    const started = Date.now();
    await assert.rejects(
      syncTask.run(['config'], syncTask.packages([orders]), {
        url: server.url,
        root,
        shell: nodeShell,
        env: {},
        isWrite: true,
        timeoutMs: 100,
      }),
      CliCommandError,
    );
    assert.ok(Date.now() - started < 2_000);
  });

  test('[cli-t1131] an answer of another service is refused', async () => {
    const { root } = makeRepo();
    server.status = 200;
    await assert.rejects(cli.one(['sync', 'config'], root), code('leyyo.cli.sync.wrong-answer'));
    testMatch.same(server.writes(), []);
  });

  test('[cli-t254] the token goes only over https or to this machine, and an address with a password is not told', async () => {
    const { root } = makeRepo();
    for (const target of [
      'http://sync.example.com',
      'ftp://127.0.0.1',
      'not a url',
      'https://app:pw-of-the-url@sync.example.com',
    ]) {
      const error = await testTool.rejectionOf(cli.one(['sync', 'config', '--url', target], root));
      assert.equal((error as DeveloperError).code, 'leyyo.cli.sync.invalid-url', target);
      assert.ok(!(error as DeveloperError).message.includes('pw-of-the-url'));
    }
    assert.equal(server.calls.length, 0);
  });

  test('[cli-t1132] the address: --url, then LEYYO_SYNC_URL, then leyyo.sync of the root package.json', async () => {
    const { root } = makeRepo();
    vi.stubEnv('LEYYO_SYNC_URL', '');
    await assert.rejects(cli.one(['sync', 'config'], root), code('leyyo.cli.sync.no-url'));
    const json = read(path.join(root, 'package.json')) as Record<string, unknown>;
    write(path.join(root, 'package.json'), { ...json, leyyo: { sync: server.url } });
    await cli.one(['sync', 'config'], root);
    assert.ok(server.calls.length > 0);
    vi.stubEnv('LEYYO_SYNC_URL', 'http://127.0.0.1:1');
    await assert.rejects(cli.one(['sync', 'config'], root), CliCommandError);
    await cli.one(['sync', 'config', '--url', server.url], root);
  });

  test('[cli-t1133] a default is a plain value, code, or hidden when it looks like a credential', () => {
    const of = (initial: string, field = 'mode'): unknown =>
      fieldDefaults.of(field, 'APP_MODE', initial);
    testMatch.same(of("'fast'"), { kind: 'value', value: 'fast' });
    testMatch.same(of('10_000'), { kind: 'value', value: 10_000 });
    testMatch.same(of('-1'), { kind: 'value', value: -1 });
    testMatch.same(of("{ a: ['b', true, null] }"), {
      kind: 'value',
      value: { a: ['b', true, null] },
    });
    for (const text of ['os.tmpdir()', 'new Retry()', '`${HOST}:1`', '[...KEYS]']) {
      testMatch.same(of(text), { kind: 'code' }, text);
    }
    for (const text of [
      "'postgres://app:x@db/main'",
      "'Bearer abc'",
      "'Server=db;Password=x'",
      "{ apiKey: 'x' }",
      "['k3yk3yk3yk3yk3yk3yk3yk3y']",
    ]) {
      testMatch.same(of(text), { kind: 'hidden' }, text);
    }
    for (const field of ['dbPassword', 'authToken', 's3AccessKeyId', 'clientSecret']) {
      testMatch.same(of("'x'", field), { kind: 'hidden' }, field);
    }
    testMatch.same(of('8', 'passwordMinLength'), { kind: 'value', value: 8 });
  });

  test('[cli-t256] a command of the shell that hangs is ended after its timeout', () => {
    const started = Date.now();
    assert.throws(
      () =>
        nodeShell.capture(
          process.execPath,
          ['-e', 'setTimeout(() => {}, 10000)'],
          os.tmpdir(),
          200,
        ),
      CliCommandError,
    );
    assert.ok(Date.now() - started < 5_000);
  });
});

describe('leyyo sync enum, errors and schemas', () => {
  /** Adds an enum, a literal, errors with a status and DTOs to the package. */
  function addObjects(orders: string): void {
    write(
      path.join(orders, 'src/objects.ts'),
      [
        '// leyyo-define:literal',
        "const ITEMS = ['open', 'closed'] as const;",
        'export type OrderStatus = (typeof ITEMS)[number];',
        "export const OrderStatusItems = defineLiteral(ITEMS, 'velo.orders.OrderStatus');",
        "@ErrorDef({ message: 'Stock', status: 409, fqn: 'velo.orders.StockError' })",
        'export class StockError extends HttpError {}',
        "@ErrorDef({ message: 'No {{sku}}', params: ['sku'], fqn: 'velo.orders.NoStockError' })",
        'export class NoStockError extends StockError {}',
        "@Fqn('velo.orders.OrderDto')",
        '@Dto()',
        "export class OrderDto { @Field('leyyo.core.PlainText') note!: string; }",
        '@Dto()',
        "export class UnnamedDto { @Field('leyyo.core.PlainText') note!: string; }",
        '',
      ].join('\n'),
    );
    build(orders);
  }

  /** Installs a package that brings the kind `schema` as `@leyyo/doc` does, answering `result`. */
  function addDoc(
    root: string,
    result: unknown,
    kind: Record<string, unknown> = { summary: 'x', sync: { reads: ['dto', 'entity'] } },
  ): void {
    const pkg = path.join(root, 'node_modules/@leyyo/doc');
    write(path.join(pkg, 'package.json'), {
      name: '@leyyo/doc',
      version: '2.0.0',
      leyyo: { cli: { entry: './cli.mjs', kinds: { schema: { contract: 1, ...kind } } } },
    });
    write(
      path.join(pkg, 'cli.mjs'),
      [
        "import fs from 'node:fs';",
        "const request = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
        "fs.writeFileSync('request.json', JSON.stringify(request));",
        `fs.writeFileSync(request.result, ${JSON.stringify(JSON.stringify(result))});`,
        '',
      ].join('\n'),
    );
    write(path.join(root, 'package.json'), {
      name: 'acme-mono',
      private: true,
      workspaces: ['workspaces/orders'],
      devDependencies: { '@leyyo/doc': '*' },
    });
  }

  test('[cli-t1138] enums sends the literals with their values, errors the status of the nearest base; one out of reach is told', async () => {
    const { root, orders } = makeRepo();
    addObjects(orders);
    await cli.one(['sync', 'enum', 'error'], root);
    testMatch.same(server.held('enum', 'velo.orders.OrderStatus')?.definition, {
      kind: 'literal',
      values: ['open', 'closed'],
    });
    testMatch.same(server.held('error', 'velo.orders.NoStockError')?.definition, {
      status: 409,
      message: 'No {{sku}}',
      params: ['sku'],
      extends: 'velo.orders.StockError',
    });
    const gone = server.held('error', 'velo.orders.OrderGoneError')?.definition ?? {};
    assert.ok(!('status' in gone));
    assert.ok(output().includes('OrderGoneError: its status is not known'), output());
  });

  test('[cli-t1221] a literal whose values cannot be read is told by its name and place and goes without values, never with an empty list; the others go as they are', async () => {
    const { root, orders } = makeRepo();
    addObjects(orders);
    write(
      path.join(orders, 'src/zone.ts'),
      "import { ZoneItems } from '@acme/gone';\ndefineLiteral(ZoneItems, 'velo.orders.Zone');\n",
    );
    build(orders);
    clearOutput();
    await cli.one(['sync', 'enum'], root);
    assert.ok(
      output().includes(
        'Zone: its values are not known, as its list cannot be read from the sources (src/zone.ts:2)',
      ),
      output(),
    );
    testMatch.same(server.held('enum', 'velo.orders.Zone')?.definition, { kind: 'literal' });
    testMatch.same(server.held('enum', 'velo.orders.OrderStatus')?.definition, {
      kind: 'literal',
      values: ['open', 'closed'],
    });
  });

  test('[cli-t1139] schemas are made by the @leyyo/doc of the project; no default or example of a credential is sent', async () => {
    const { root, orders } = makeRepo();
    addObjects(orders);
    addDoc(root, {
      'velo.orders.OrderDto': {
        kind: 'dto',
        source: 'amqp://app:pw-of-the-url@mq',
        schema: {
          $ref: '#/$defs/velo.orders.OrderDto',
          $defs: {
            'velo.orders.OrderDto': {
              type: 'object',
              properties: {
                note: { type: 'string', default: 'none', examples: ['a'] },
                default: { type: 'integer', default: 3 },
                pin: { type: 'string', writeOnly: true, default: 'pw-in-the-code' },
                adminPassword: {
                  type: 'string',
                  default: 'pw-forgotten',
                  examples: ['pw-forgotten'],
                },
                urls: { type: 'array', items: { default: 'amqp://app:pw-of-the-url@mq' } },
              },
            },
          },
        },
      },
    });
    await cli.one(['sync', 'schema'], root);
    testMatch.same(
      [...(server.states.get('schema/@acme/orders')?.held ?? [])],
      [
        [
          'velo.orders.OrderDto',
          {
            definition: {
              kind: 'dto',
              schema: {
                $ref: '#/$defs/velo.orders.OrderDto',
                $defs: {
                  'velo.orders.OrderDto': {
                    type: 'object',
                    properties: {
                      note: { type: 'string', default: 'none', examples: ['a'] },
                      default: { type: 'integer', default: 3 },
                      pin: { type: 'string', writeOnly: true },
                      adminPassword: { type: 'string' },
                      urls: { type: 'array', items: {} },
                    },
                  },
                },
              },
            },
            isUnused: false,
          },
        ],
      ],
    );
    for (const value of HIDDEN) {
      assert.ok(!output().includes(value), `printed ${value}`);
    }
    assert.ok(output().includes('OrderDto: adminPassword looks like a credential'), output());
    testMatch.same(fs.readdirSync(path.join(root, 'node_modules/.cache/leyyo')), []);
  });

  test('[cli-t1140] without @leyyo/doc schemas is refused when named and left out with --all, and what the server holds is not marked unused', async () => {
    const { root, orders } = makeRepo();
    addObjects(orders);
    const held = { definition: { kind: 'dto' }, isUnused: false };
    server.states.set('schema/@acme/orders', {
      version: '1.0.0',
      held: new Map([['velo.orders.OrderDto', held]]),
    });
    await assert.rejects(cli.one(['sync', 'schema'], root), code('leyyo.cli.contribution-missing'));
    await cli.one(['sync', '--all'], root);
    assert.ok(output().includes('its schema definitions are left out'), output());
    testMatch.same(server.held('schema', 'velo.orders.OrderDto'), held);
  });

  test('[cli-t1141] a server that does not know schemas is found out before code of the project runs', async () => {
    const { root, orders } = makeRepo();
    addObjects(orders);
    addDoc(root, {});
    write(path.join(root, 'node_modules/@leyyo/doc/cli.mjs'), 'process.exit(3);\n');
    server.kinds = ['i18n', 'config', 'secret'];
    await cli.one(['sync', '--all'], root);
    assert.ok(output().includes('the server does not know schema; it is left out'), output());
  });

  const SCHEMA = { 'velo.orders.OrderDto': { kind: 'dto', schema: { type: 'object' } } };

  test('[cli-t1144] --out writes the definitions of a kind as one file by name and calls no server; --dry-run writes nothing', async () => {
    const { root, orders } = makeRepo();
    addObjects(orders);
    addDoc(root, SCHEMA);
    await cli.one(['sync', 'schema', '--out', 'out/schemas.json', '--dry-run'], root);
    assert.equal(fs.existsSync(path.join(root, 'out')), false);
    await cli.one(['sync', 'schema', '--out', 'out/schemas.json'], root);
    testMatch.same(read(path.join(root, 'out/schemas.json')), SCHEMA);
    await cli.one(['sync', 'enum', '--out', 'enums.json'], root);
    testMatch.same(read(path.join(root, 'enums.json')), {
      'velo.orders.OrderStatus': { kind: 'literal', values: ['open', 'closed'] },
    });
    assert.equal(server.calls.length, 0);
  });

  test('[cli-t1145] an entry gets the request of the contract with its own options; one of another contract, or with a shared option of its own, is refused', async () => {
    const { root, orders } = makeRepo();
    addObjects(orders);
    const sync = { options: { draft: { summary: 'the draft', value: 'name' } } };
    addDoc(root, SCHEMA, { summary: 'x', sync });
    await cli.one(['sync', 'schema', '--draft', '2020-12'], root);
    const { definitions, result, ...request } = read(path.join(root, 'request.json')) as {
      definitions: { name: string }[];
      result: string;
    };
    testMatch.same(request, {
      contract: 1,
      command: 'sync',
      kind: 'schema',
      words: [],
      options: { draft: '2020-12' },
      project: { name: '@acme/orders', version: '1.2.0' },
    });
    assert.ok(definitions.some((d) => d.name === 'OrderDto'));
    assert.equal(fs.existsSync(result), false);
    // The option belongs to the kind: another kind does not take it.
    await assert.rejects(
      cli.one(['sync', 'enum', '--draft', '2020-12'], root),
      code('leyyo.cli.unknown-flag'),
    );
    for (const [contract, fix] of [
      [2, /@leyyo\/cli-runner@latest/],
      [undefined, /leyyo update/],
    ] as const) {
      addDoc(root, SCHEMA, { summary: 'x', contract, sync: {} });
      const error = await testTool.rejectionOf(cli.one(['sync', 'schema'], root));
      testMatch.like(error, { code: 'leyyo.cli.contribution-contract' });
      assert.match(String((error as DeveloperError).params['fix']), fix);
    }
    addDoc(root, SCHEMA, { summary: 'x', sync: { options: { 'dry-run': { summary: 'mine' } } } });
    await assert.rejects(cli.one(['sync', 'schema'], root), code('leyyo.cli.contribution-options'));
  });

  test('[cli-t1146] a word has one owner: a second package that brings it is refused, also for another command, and so is a word of the CLI', async () => {
    const { root, orders } = makeRepo();
    addObjects(orders);
    addDoc(root, SCHEMA);
    const other = (kinds: unknown): void => {
      write(path.join(root, 'node_modules/@acme/kinds/package.json'), {
        name: '@acme/kinds',
        leyyo: { cli: { entry: './cli.mjs', kinds } },
      });
      write(path.join(root, 'package.json'), {
        name: 'acme-mono',
        private: true,
        workspaces: ['workspaces/orders'],
        devDependencies: { '@leyyo/doc': '*', '@acme/kinds': '*' },
      });
    };
    for (const kinds of [
      { schema: { contract: 1, summary: 'x', sync: {} } },
      { schema: { contract: 1, summary: 'x', generate: {} } },
      { error: { contract: 1, summary: 'x', sync: {} } },
    ]) {
      other(kinds);
      await assert.rejects(cli.one(['sync', 'schema'], root), code('leyyo.cli.contribution-clash'));
    }
    assert.equal(server.calls.length, 0);
  });

  test('[cli-t1147] the help shows what the packages bring, on the screen, on the page of the command and as JSON; a package the project lacks with how to add it', async () => {
    const { root } = makeRepo();
    const printed = async (...args: string[]): Promise<string> => {
      clearOutput();
      await cli.one(args, root);
      return stdout;
    };
    const lacking = await printed('sync', '--help');
    assert.match(lacking, /From packages\n {2}schema {2}.*add it with leyyo add @leyyo\/doc --dev/);
    assert.ok(!(await printed('help')).includes('sync schema'));
    addDoc(root, SCHEMA, { summary: 'the schemas', sync: {} });
    assert.match(await printed('sync', '--help'), /\n {2}schema {2}the schemas \(@leyyo\/doc\)/);
    assert.match(
      await printed('help'),
      /From the packages of this project\n {2}sync schema +the schemas \(@leyyo\/doc\)/,
    );
    const page = 'leyyo sync schema  the schemas\n\nBrought by @leyyo/doc.\n';
    assert.equal(await printed('sync', 'schema', '--help'), page);
    assert.equal(await printed('help', 'sync', 'schema'), page);
    const all = JSON.parse(await printed('help', '--json')) as {
      name: string;
      package?: string;
      parts?: unknown;
    }[];
    testMatch.same(all.find((c) => c.name === 'sync')?.parts, [
      { name: 'schema', summary: 'the schemas', package: '@leyyo/doc' },
    ]);
    assert.equal(all.find((c) => c.name === 'sync schema')?.package, '@leyyo/doc');
  });

  test('[cli-t1148] an entry that writes no definitions is an error, never an empty list', async () => {
    const { root, orders } = makeRepo();
    addObjects(orders);
    for (const result of [[], { 'velo.orders.OrderDto': 'text' }]) {
      addDoc(root, result);
      await assert.rejects(cli.one(['sync', 'schema'], root), code('leyyo.cli.sync.no-result'));
    }
    write(path.join(root, 'node_modules/@leyyo/doc/cli.mjs'), '');
    await assert.rejects(cli.one(['sync', 'schema'], root), code('leyyo.cli.sync.no-result'));
    testMatch.same(server.writes(), []);
  });
});

describe('leyyo sync manifest', () => {
  const git = (root: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: root,
      encoding: 'utf8',
    }).trim();

  const commitAll = (root: string): void => {
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'x');
  };

  /** The repository of `makeRepo` with a library `kit` that never runs, both built and committed. */
  function makeCommitted(): { root: string; orders: string; kit: string } {
    const { root, orders } = makeRepo();
    const kit = path.join(root, 'workspaces/kit');
    write(path.join(root, 'package.json'), {
      name: 'acme-mono',
      private: true,
      workspaces: ['workspaces/orders', 'workspaces/kit'],
      repository: { type: 'git', url: 'git+https://bot:pw-of-the-url@git.example.com/acme.git' },
    });
    write(path.join(kit, 'package.json'), { name: '@acme/kit', version: '3.0.0' });
    write(path.join(kit, 'src/state.ts'), 'export enum State { Open = "open" }\n');
    build(kit);
    write(path.join(root, '.gitignore'), 'dist/\n');
    git(root, 'init', '-q');
    commitAll(root);
    return { root, orders, kit };
  }

  const sent = (): ManifestPublication[] =>
    server.calls.map((c) => JSON.parse(c.body) as ManifestPublication);

  const outcomes = (): unknown[] =>
    logged.filter((l) => l.message === 'manifest').map((l) => l.fields?.['outcome']);

  test('[cli-t1199] each workspace goes in a call of its own with its source, a library that never runs too; sent again it is the same', async () => {
    const { root, orders } = makeCommitted();
    await cli.one(['sync', 'manifest'], root);
    testMatch.same(server.writes(), [
      '/leyyo/manifest/@acme/orders/1.2.0',
      '/leyyo/manifest/@acme/kit/3.0.0',
    ]);
    const [first] = sent();
    const manifest = read(path.join(orders, 'dist/leyyo.manifest.json')) as Manifest;
    testMatch.like(first, {
      format: 1,
      project: 'acme',
      package: '@acme/orders',
      version: '1.2.0',
      digest: manifestDigest.of(manifest),
      source: {
        repository: 'git+https://git.example.com/acme.git',
        directory: 'workspaces/orders',
        commit: git(root, 'rev-parse', 'HEAD'),
      },
    });
    testMatch.same(first?.manifest, manifest);
    assert.ok(server.calls.every((c) => c.auth === `Bearer ${TOKEN}`));
    await cli.one(['sync', 'manifest'], root);
    testMatch.same(outcomes(), ['created', 'created', 'same', 'same']);
  });

  test('[cli-t1200] another content under the same version is a conflict: the others go on, the command fails, the first one stays', async () => {
    const { root, kit } = makeCommitted();
    await cli.one(['sync', 'manifest'], root);
    const held = server.manifests?.get('@acme/kit@3.0.0');
    write(
      path.join(kit, 'src/state.ts'),
      'export enum State { Open = "open" }\nexport class Added {}\n',
    );
    build(kit);
    commitAll(root);
    logged.length = 0;
    await assert.rejects(cli.one(['sync', 'manifest'], root), code('leyyo.cli.sync.manifest-open'));
    testMatch.same(outcomes(), ['same', 'conflict']);
    assert.equal(server.manifests?.get('@acme/kit@3.0.0'), held);
    // A new version is a publication of its own.
    write(path.join(kit, 'package.json'), { name: '@acme/kit', version: '3.0.1' });
    build(kit);
    commitAll(root);
    await cli.one(['sync', 'manifest'], root);
    assert.equal(server.manifests?.size, 3);
  });

  test('[cli-t1201] a package the token may not publish fails alone; a server without the route is told', async () => {
    const { root } = makeCommitted();
    server.forbidden = ['@acme/orders'];
    await assert.rejects(cli.one(['sync', 'manifest'], root), code('leyyo.cli.sync.manifest-open'));
    testMatch.same(outcomes(), ['failed', 'created']);
    server.manifests = undefined;
    await assert.rejects(cli.one(['sync', 'manifest'], root), code('leyyo.cli.sync.not-taken'));
  });

  test('[cli-t1202] nothing is sent with --dry-run, with an open change of the package, or beside another kind', async () => {
    const { root, orders } = makeCommitted();
    await cli.one(['sync', 'manifest', '--dry-run'], root);
    assert.equal(logged.filter((l) => l.message === 'would publish manifest').length, 2);
    for (const more of [['config'], ['--all'], ['--check'], ['--out', 'x.json']]) {
      await assert.rejects(
        cli.one(['sync', 'manifest', ...more], root),
        code('leyyo.cli.sync.manifest-usage'),
      );
    }
    // A new file outside the packages says nothing of them; one inside does.
    write(path.join(root, 'notes.txt'), 'x');
    await cli.one(['sync', 'manifest', '--dry-run'], root);
    write(path.join(orders, 'notes.txt'), 'x');
    await assert.rejects(cli.one(['sync', 'manifest'], root), code('leyyo.cli.sync.uncommitted'));
    testMatch.same(server.calls, []);
  });

  const snapshots = (): unknown[] =>
    logged.filter((l) => l.message === 'manifest').map((l) => l.fields?.['dependencies']);

  /** Writes the lockfile of `makeCommitted`: `orders` on `kit` and `ms`, `kit` on its own `ms`. */
  function lock(root: string, ms: string): void {
    const orders = path.join(root, 'workspaces/orders');
    const needs = { '@acme/kit': '^3.0.0', ms: '^2.0.0' };
    write(path.join(orders, 'package.json'), {
      name: '@acme/orders',
      version: '1.2.0',
      dependencies: needs,
    });
    write(path.join(root, 'package-lock.json'), {
      lockfileVersion: 3,
      packages: {
        '': { name: 'acme-mono' },
        'workspaces/orders': { name: '@acme/orders', version: '1.2.0', dependencies: needs },
        'workspaces/kit': { name: '@acme/kit', version: '3.0.0' },
        'node_modules/@acme/kit': { resolved: 'workspaces/kit', link: true },
        'node_modules/ms': { version: ms },
      },
    });
  }

  test('[cli-t1206] a dependency that resolves anew is a new snapshot of the same manifest, only of the package that has it', async () => {
    const { root } = makeCommitted();
    lock(root, '2.1.2');
    commitAll(root);
    await cli.one(['sync', 'manifest'], root);
    const first = sent()[0]?.dependencies;
    testMatch.like(first, { scope: 'production', source: 'package-lock.json' });
    testMatch.like(first?.sbom, {
      metadata: { component: { purl: 'pkg:npm/%40acme/orders@1.2.0' } },
      components: [{ purl: 'pkg:npm/%40acme/kit@3.0.0' }, { purl: 'pkg:npm/ms@2.1.2' }],
    });
    lock(root, '2.1.3');
    commitAll(root);
    await cli.one(['sync', 'manifest'], root);
    testMatch.same(outcomes(), ['created', 'created', 'same', 'same']);
    testMatch.same(snapshots(), ['created', 'created', 'created', 'same']);
    assert.equal(server.snapshots.size, 3);
  });

  test('[cli-t1207] a lockfile with an open change is refused: the commit would name other versions', async () => {
    const { root } = makeCommitted();
    lock(root, '2.1.2');
    commitAll(root);
    lock(root, '2.1.3');
    await assert.rejects(cli.one(['sync', 'manifest'], root), code('leyyo.cli.sync.uncommitted'));
    testMatch.same(server.calls, []);
  });

  test('[cli-t1208] a package whose dependencies cannot be read goes without them, and a server that keeps none is told apart', async () => {
    const { root, orders } = makeCommitted();
    server.keepsSnapshots = false;
    write(path.join(orders, 'package.json'), {
      name: '@acme/orders',
      version: '1.2.0',
      dependencies: { 'not-installed-anywhere': '^1.0.0' },
    });
    commitAll(root);
    await cli.one(['sync', 'manifest'], root);
    assert.equal(sent()[0]?.dependencies, undefined);
    testMatch.same(outcomes(), ['created', 'created']);
    testMatch.same(snapshots(), ['unknown', 'not-kept']);
    assert.ok(output().includes('its dependencies are not sent'));
  });

  test('[cli-t1203] a default of a secret, or one that looks like a credential, is in no manifest: only that there is one', () => {
    const { orders } = makeRepo();
    write(
      path.join(orders, 'src/key.config.ts'),
      [
        "@Config('velo.orders.KeyConfig', { prefix: 'KEYS' })",
        'export class KeyConfig {',
        "  @Field('leyyo.core.PlainText')",
        '  @Secret()',
        '  none?: string = undefined;',
        "  @Field('leyyo.core.PlainText')",
        "  store = new Store({ password: 'pw-in-the-code' });",
        "  @Field('leyyo.core.PlainText')",
        "  apiKey = '';",
        "  @Field('leyyo.core.PlainText')",
        "  mode = 'fast';",
        '}',
        '',
      ].join('\n'),
    );
    build(orders);
    const text = fs.readFileSync(path.join(orders, 'dist/leyyo.manifest.json'), 'utf8');
    assert.ok(!HIDDEN.some((h) => text.includes(h)));
    const fields = (JSON.parse(text) as Manifest).entries.flatMap((e) => e.fields ?? []);
    const told = Object.fromEntries(
      fields.map((f) => [f.name, f.isInitialHidden === true ? '(hidden)' : f.initial]),
    );
    testMatch.same(told, {
      timeoutMs: '30 * 1000',
      region: undefined,
      brokerUrl: '(hidden)',
      adminPassword: '(hidden)',
      signingKey: '(hidden)',
      none: 'undefined',
      store: '(hidden)',
      apiKey: "''",
      mode: "'fast'",
    });
  });
});
