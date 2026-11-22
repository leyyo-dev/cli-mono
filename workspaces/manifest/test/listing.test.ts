import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  LIST_WORDS,
  listOf,
  renderListing,
  type Manifest,
  type ManifestEntry,
} from '@leyyo/cli-manifest';

const at = { file: 'src/a.ts', line: 3, isExported: true };

const entry = (kind: string, name: string, rest: Partial<ManifestEntry> = {}): ManifestEntry => ({
  kind,
  name,
  fqn: `velo.${name}`,
  ...at,
  ...rest,
});

const MANIFEST: Manifest = {
  version: 1,
  package: { name: '@acme/x', version: '1.0.0' },
  fqnPrefix: 'velo',
  classes: {},
  entries: [
    entry('error', 'GoneError', { parent: 'GoneError', message: 'Gone' }),
    entry('error', 'BareError'),
    entry('literal', 'Mode', { values: ['on', 'off'] }),
    entry('literal', 'Open'),
    entry('enum', 'Color', { values: ['red'] }),
    entry('resolver', 'NoteResolver', {
      operations: [
        {
          member: 'notes',
          kind: 'query',
          name: 'notes',
          isBatch: false,
          input: undefined,
          output: undefined,
        },
      ],
    }),
    entry('view', 'UserView', { values: ['public'] }),
    entry('config', 'DbConfig', {
      fields: [
        {
          name: 'host',
          type: 'text',
          initial: undefined,
          isOptional: false,
          isSecret: false,
          env: 'DB_HOST',
        },
        { name: 'pass', type: undefined, initial: undefined, isOptional: true, isSecret: true },
        {
          name: 'size',
          type: 'integer',
          initial: '5',
          isOptional: false,
          isSecret: false,
          env: 'DB_SIZE',
        },
      ],
    }),
    entry('config', 'EmptyConfig'),
    entry('settings', 'WorkerSettings', {
      fields: [
        { name: 'batch', type: undefined, initial: undefined, isOptional: false, isSecret: false },
      ],
    }),
    entry('settings', 'NoSettings'),
    entry('contract', 'OrderApi', {
      path: '/orders',
      routes: [
        {
          member: 'one',
          verb: 'GET',
          path: '/orders/:id',
          input: undefined,
          output: undefined,
          throws: [],
        },
      ],
    }),
    entry('contract', 'EmptyApi'),
    entry('controller', 'OrderController', { contract: 'OrderApi' }),
    entry('controller', 'HealthController', {
      path: '/health',
      routes: [
        {
          member: 'probe',
          verb: 'GET',
          path: '/health',
          input: undefined,
          output: undefined,
          throws: [],
        },
      ],
    }),
    entry('controller', 'BareController'),
    entry('remote', 'OrderRemote', { contract: 'OrderApi' }),
    entry('provider', 'S3Provider', { area: 'storage' }),
    entry('area', 'StorageProvider'),
    entry('decorator', 'Tag', { targets: ['field'], repeat: 'multiple' }),
    entry('decorator', 'Mark'),
    entry('enricher', 'Identify', { contexts: ['http'] }),
    entry('check', 'Guarded'),
    entry('validator', 'IsEven', { message: 'Must be even' }),
    entry('validator', 'IsOdd'),
    entry('service', 'OrderService', { hooks: ['OnReady'] }),
    entry('service', 'PlainService'),
    entry('rule', 'Audited', { fqn: undefined }),
  ],
};

describe('every listing', () => {
  test('[cli-t335] each word has its columns and fills them, also without the optional values', () => {
    for (const word of LIST_WORDS) {
      const listing = listOf(word, [MANIFEST]);
      assert.notEqual(listing, undefined, word);
      for (const row of listing?.rows ?? []) {
        assert.equal(row.length, listing?.columns.length ?? 0, word);
      }
    }
    testMatch.same(listOf('config', [MANIFEST])?.rows, [
      ['@acme/x', 'DB_HOST', 'text', '(required)', '', 'DbConfig'],
      ['@acme/x', 'pass', '', '(optional)', 'secret', 'DbConfig'],
      ['@acme/x', 'DB_SIZE', 'integer', '5', '', 'DbConfig'],
    ]);
    testMatch.same(
      listOf('routes', [MANIFEST])?.rows.map((r) => r[3]),
      ['OrderApi.one', 'HealthController.probe'],
    );
    testMatch.same(listOf('errors', [MANIFEST])?.rows[1], [
      '@acme/x',
      'BareError',
      '',
      '',
      'velo.BareError',
    ]);
    testMatch.same(listOf('literals', [MANIFEST])?.rows[1], ['@acme/x', 'Open', '', 'velo.Open']);
    testMatch.same(
      listOf('controllers', [MANIFEST])?.rows.map((r) => r[2]),
      ['OrderApi', '/health', ''],
    );
    testMatch.same(
      listOf('providers', [MANIFEST])?.rows.map((r) => r[3]),
      ['storage', ''],
    );
    testMatch.same(listOf('decorators', [MANIFEST])?.rows[1], [
      '@acme/x',
      'Mark',
      '',
      '',
      'velo.Mark',
    ]);
    testMatch.same(
      listOf('middleware', [MANIFEST])?.rows.map((r) => r[3]),
      ['http', ''],
    );
    testMatch.same(listOf('validators', [MANIFEST])?.rows[1], [
      '@acme/x',
      'IsOdd',
      '',
      'velo.IsOdd',
    ]);
    testMatch.same(
      listOf('services', [MANIFEST])?.rows.map((r) => r[2]),
      ['OnReady', ''],
    );
    testMatch.same(listOf('rules', [MANIFEST])?.rows, [
      ['@acme/x', 'rule', 'Audited', '', 'src/a.ts:3'],
    ]);
    testMatch.same(listOf('settings', [MANIFEST])?.rows, [
      ['@acme/x', 'WorkerSettings', 'batch', '', ''],
    ]);
  });

  test('[cli-t336] Markdown escapes pipes; an empty listing still has its header', () => {
    const errors = listOf('errors', [
      { ...MANIFEST, entries: [entry('error', 'PipeError', { message: 'a | b' })] },
    ]);
    assert.ok((errors === undefined ? '' : renderListing(errors, 'md')).includes('a \\| b'));
    const none = listOf('enums', []);
    assert.equal(
      none === undefined ? '' : renderListing(none),
      'package  enum  values  fqn\n-------  ----  ------  ---\n',
    );
  });

  test('[cli-t337] an entity without a model, and the models with literals and enums', () => {
    const manifest: Manifest = {
      ...MANIFEST,
      entries: [entry('entity', 'Bare'), entry('literal', 'Mode', { values: ['on'] })],
    };
    testMatch.same(listOf('entities', [manifest])?.rows, [
      ['@acme/x', 'Bare', '', '', '', '', 'velo.Bare'],
    ]);
    testMatch.same(listOf('models', [manifest])?.rows, [
      ['@acme/x', 'entity', 'Bare', 'velo.Bare', 'src/a.ts:3'],
      ['@acme/x', 'literal', 'Mode', 'velo.Mode', 'src/a.ts:3'],
    ]);
  });
});
