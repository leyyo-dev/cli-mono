import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { configSections, readManifest, type Manifest } from '@leyyo/cli-manifest';

/** The manifest of the installed package: written before aliases and references were recorded. */
const CLOUD: Manifest = {
  package: { name: '@acme/cloud', version: '1.0.0' },
  entries: [
    {
      kind: 'config',
      name: 'CloudConfig',
      fqn: 'acme.cloud.CloudConfig',
      file: 'src/config/cloud.config.ts',
      line: 1,
      isExported: true,
      prefix: 'CLOUD',
      fields: [
        { name: 'host', type: 'leyyo.core.PlainText', isOptional: false, isSecret: false },
        {
          name: 'password',
          type: 'leyyo.core.PlainText | undefined',
          isOptional: true,
          isSecret: true,
        },
        {
          name: 'timeoutMs',
          type: 'leyyo.core.Integer',
          initial: 'CLOUD_TIMEOUT_MS',
          isOptional: false,
          isSecret: false,
        },
      ],
    },
  ],
} as unknown as Manifest;

/** A decorated class as TypeScript compiles it: without a name, its decorators in arrays. */
const CLOUD_CONFIG_JS = `export const CLOUD_TIMEOUT_MS = 30_000;
export let CloudConfig = (() => {
    let _host_decorators;
    let _host_initializers = [];
    var CloudConfig = class {
        static { _classThis = this; }
        static {
            _host_decorators = [Field('leyyo.core.PlainText'), Alias('CLOUDHOST', 'CLOUD_ADDRESS')];
        }
        host = __runInitializers(this, _host_initializers, void 0);
    };
    return CloudConfig = _classThis;
})();
`;

/** A method that makes a class: it is in no manifest. */
const CREDENTIALS_JS = `class CredentialsImpl {
    fieldsOf(base) {
        let WithCredentials = (() => {
            let _region_decorators;
            let _accessKey_decorators;
            return class WithCredentials extends base {
                static {
                    _region_decorators = [Field('leyyo.core.PlainText | undefined'), Alias('CLOUD_REGION')];
                    _accessKey_decorators = [Field('leyyo.core.PlainText'), Secret()];
                }
                region = __runInitializers(this, _region_initializers, 'eu');
                accessKey = (__runInitializers(this, _region_extraInitializers), __runInitializers(this, _accessKey_initializers, 'dev-key'));
            };
        })();
        return WithCredentials;
    }
}
export const credentials = new CredentialsImpl();
`;

const STORE_CONFIG = `import { Alias, Config, Field, forkConfig, Fqn, Secret } from '@leyyo/core';
import { CloudConfig, credentials } from '@acme/cloud';
import { FQN } from './leyyo/namespace.ts';

const STORE_RETRIES = 3;

@Fqn(FQN.of('PoolConfig'))
export class PoolConfig {
  @Field('leyyo.core.Integer')
  max = 10;

  @Secret()
  @Field('leyyo.core.PlainText | undefined')
  token: string | undefined;
}

export class CommonConfig {
  @Alias('STOREHOST')
  @Field('leyyo.core.PlainText')
  host = 'localhost';

  @Secret()
  @Field('leyyo.core.PlainText | undefined')
  password: string | undefined;

  @Field('leyyo.core.Integer')
  retries = STORE_RETRIES;
}

@Config(FQN.of('StoreConfig'), { prefix: 'STORE', onDemand: true, fallback: 'BASE' })
export class StoreConfig extends CommonConfig {
  @Field('acme.store.PoolConfig')
  pool = new PoolConfig();

  @Field('leyyo.core.PlainText | undefined')
  override password: string | undefined = undefined;

  @Field('leyyo.core.PlainText | undefined')
  tlsCAFile: string | undefined;
}

@Config(FQN.of('CloudStoreConfig'), { prefix: 'CLOUD_STORE' })
export class CloudStoreConfig extends credentials.fieldsOf(Object) {
  @Field('leyyo.core.PlainText')
  bucket!: string;
}

@Config(FQN.of('InstalledConfig'), { prefix: 'INSTALLED' })
export class InstalledConfig extends CloudConfig {}

export const ForkedConfig = forkConfig(CloudConfig, FQN.of('ForkedConfig'), { prefix: 'FORKED', fallback: 'CLOUD' });

@Config(FQN.of('LostConfig'), { prefix: 'LOST' })
export class LostConfig extends made(Object) {
  @Field('boolean')
  isOpen = false;
}
`;

describe('configSections', () => {
  test('[cli-t991] every key of a config section, as the config engine reads it: inherited, declared again, nested, made by a method of an installed package, forked, with aliases, fallback and constants', () => {
    const { path: dir } = testKit.tempFolder({
      'package.json': JSON.stringify({
        name: '@acme/store',
        version: '1.0.0',
        dependencies: { '@acme/cloud': '^1.0.0' },
      }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.store');\n",
      'src/store.config.ts': STORE_CONFIG,
      'src/index.ts': "export * from './store.config.ts';\n",
      'node_modules/@acme/cloud/package.json': JSON.stringify({
        name: '@acme/cloud',
        version: '1.0.0',
      }),
      'node_modules/@acme/cloud/dist/leyyo.manifest.json': JSON.stringify(CLOUD),
      'node_modules/@acme/cloud/dist/config/cloud.config.js': CLOUD_CONFIG_JS,
      'node_modules/@acme/cloud/dist/credentials.js': CREDENTIALS_JS,
    });
    const sections = configSections.of(dir, readManifest(dir));
    const rowsOf = (name: string): unknown[] =>
      (sections.find((s) => s.entry.name === name)?.keys ?? []).map((k) => [
        k.key,
        k.isInitialHidden === true ? '(hidden)' : k.initial,
        k.isSecret,
        [...k.aliases],
        k.fallback,
      ]);

    // The inherited fields first; one declared again takes its own place and stays a secret.
    assert.deepEqual(rowsOf('StoreConfig'), [
      ['STORE_HOST', "'localhost'", false, ['STOREHOST'], 'BASE_HOST'],
      ['STORE_RETRIES', '3', false, [], 'BASE_RETRIES'],
      ['STORE_POOL_MAX', '10', false, [], 'BASE_POOL_MAX'],
      ['STORE_POOL_TOKEN', undefined, true, [], undefined],
      ['STORE_PASSWORD', undefined, true, [], undefined],
      ['STORE_TLS_CA_FILE', undefined, false, [], 'BASE_TLS_CA_FILE'],
    ]);
    const store = sections.find((s) => s.entry.name === 'StoreConfig');
    assert.equal(store?.entry.isOnDemand, true);
    assert.equal(store.entry.fallback, 'BASE');
    assert.equal(store.keys[2]?.field, 'pool.max');

    // The default of a secret is known to exist and never told.
    assert.deepEqual(rowsOf('CloudStoreConfig'), [
      ['CLOUD_STORE_REGION', "'eu'", false, ['CLOUD_REGION'], undefined],
      ['CLOUD_STORE_ACCESS_KEY', '(hidden)', true, [], undefined],
      ['CLOUD_STORE_BUCKET', undefined, false, [], undefined],
    ]);
    assert.ok(!JSON.stringify(sections.map((s) => s.keys)).includes('dev-key'));

    // An installed class: its aliases from its code, its default from the constant it exports.
    assert.deepEqual(rowsOf('InstalledConfig'), [
      ['INSTALLED_HOST', undefined, false, ['CLOUDHOST', 'CLOUD_ADDRESS'], undefined],
      ['INSTALLED_PASSWORD', undefined, true, [], undefined],
      ['INSTALLED_TIMEOUT_MS', '30_000', false, [], undefined],
    ]);
    assert.deepEqual(rowsOf('ForkedConfig'), [
      ['FORKED_HOST', undefined, false, ['CLOUDHOST', 'CLOUD_ADDRESS'], 'CLOUD_HOST'],
      ['FORKED_PASSWORD', undefined, true, [], undefined],
      ['FORKED_TIMEOUT_MS', '30_000', false, [], 'CLOUD_TIMEOUT_MS'],
    ]);

    // A base that cannot be followed is named; the keys of the class itself are there.
    const lost = sections.find((s) => s.entry.name === 'LostConfig');
    assert.deepEqual(
      lost?.keys.map((k) => k.key),
      ['LOST_IS_OPEN'],
    );
    assert.deepEqual(lost.unread, ['made(Object)']);
  });
});
