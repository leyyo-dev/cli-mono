import { describe, expect, it } from 'vitest';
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
  fqn: `acme.${name}`,
  ...at,
  ...rest,
});

const MANIFEST: Manifest = {
  version: 1,
  package: { name: '@acme/x', version: '1.0.0' },
  fqnPrefix: 'acme',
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

describe('[6.1] every listing', () => {
  it('[6.1.1] each word has its columns and fills them, also without the optional values', () => {
    for (const word of LIST_WORDS) {
      const listing = listOf(word, [MANIFEST]);
      expect(listing, word).toBeDefined();
      for (const row of listing?.rows ?? []) {
        expect(row, word).toHaveLength(listing?.columns.length ?? 0);
      }
    }
    expect(listOf('config', [MANIFEST])?.rows).toEqual([
      ['@acme/x', 'DB_HOST', 'text', '(required)', '', 'DbConfig'],
      ['@acme/x', 'pass', '', '(optional)', 'secret', 'DbConfig'],
      ['@acme/x', 'DB_SIZE', 'integer', '5', '', 'DbConfig'],
    ]);
    expect(listOf('routes', [MANIFEST])?.rows.map((r) => r[3])).toEqual([
      'OrderApi.one',
      'HealthController.probe',
    ]);
    expect(listOf('errors', [MANIFEST])?.rows[1]).toEqual([
      '@acme/x',
      'BareError',
      '',
      '',
      'acme.BareError',
    ]);
    expect(listOf('literals', [MANIFEST])?.rows[1]).toEqual(['@acme/x', 'Open', '', 'acme.Open']);
    expect(listOf('controllers', [MANIFEST])?.rows.map((r) => r[2])).toEqual([
      'OrderApi',
      '/health',
      '',
    ]);
    expect(listOf('providers', [MANIFEST])?.rows.map((r) => r[3])).toEqual(['storage', '']);
    expect(listOf('decorators', [MANIFEST])?.rows[1]).toEqual([
      '@acme/x',
      'Mark',
      '',
      '',
      'acme.Mark',
    ]);
    expect(listOf('middleware', [MANIFEST])?.rows.map((r) => r[3])).toEqual(['http', '']);
    expect(listOf('validators', [MANIFEST])?.rows[1]).toEqual([
      '@acme/x',
      'IsOdd',
      '',
      'acme.IsOdd',
    ]);
    expect(listOf('services', [MANIFEST])?.rows.map((r) => r[2])).toEqual(['OnReady', '']);
    expect(listOf('rules', [MANIFEST])?.rows).toEqual([
      ['@acme/x', 'rule', 'Audited', '', 'src/a.ts:3'],
    ]);
    expect(listOf('settings', [MANIFEST])?.rows).toEqual([
      ['@acme/x', 'WorkerSettings', 'batch', '', ''],
    ]);
  });

  it('[6.1.2] Markdown escapes pipes; an empty listing still has its header', () => {
    const errors = listOf('errors', [
      { ...MANIFEST, entries: [entry('error', 'PipeError', { message: 'a | b' })] },
    ]);
    expect(errors === undefined ? '' : renderListing(errors, 'md')).toContain('a \\| b');
    const none = listOf('enums', []);
    expect(none === undefined ? '' : renderListing(none)).toBe(
      'package  enum  values  fqn\n-------  ----  ------  ---\n',
    );
  });

  it('[6.1.3] an entity without a model, and the models with literals and enums', () => {
    const manifest: Manifest = {
      ...MANIFEST,
      entries: [entry('entity', 'Bare'), entry('literal', 'Mode', { values: ['on'] })],
    };
    expect(listOf('entities', [manifest])?.rows).toEqual([
      ['@acme/x', 'Bare', '', '', '', '', 'acme.Bare'],
    ]);
    expect(listOf('models', [manifest])?.rows).toEqual([
      ['@acme/x', 'entity', 'Bare', 'acme.Bare', 'src/a.ts:3'],
      ['@acme/x', 'literal', 'Mode', 'acme.Mode', 'src/a.ts:3'],
    ]);
  });
});
