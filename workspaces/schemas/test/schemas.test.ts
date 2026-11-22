import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Ajv2020 } from 'ajv/dist/2020.js';
import yaml from 'js-yaml';
import { schemaCatalog, type SchemaEntry } from '@leyyo/cli-schemas';

const ajv = new Ajv2020({ strict: true, allErrors: true });

/** The validator of the schema named `name`. */
function validatorOf(name: string): (data: unknown) => boolean {
  const entry = schemaCatalog.entries().find((e: SchemaEntry) => e.name === name);
  assert.ok(entry !== undefined, `no schema ${name}`);
  const validate = ajv.compile(schemaCatalog.read(entry));
  return (data) => validate(data);
}

const REPO = path.resolve(import.meta.dirname, '../../..');

describe('the schemas of the leyyo files', () => {
  test('[cli-t360] the catalog lists three draft 2020-12 schemas that exist', () => {
    const entries = schemaCatalog.entries();
    assert.deepEqual(
      entries.map((e) => `${e.name} ${e.format} ${e.fileMatch.join(',')}`),
      [
        'leyyo texts json **/src/assets/i18n/*.json',
        'leyyo settings json **/src/assets/settings/*.json',
        'leyyo cluster yaml **/cluster.yaml',
      ],
    );
    for (const e of entries) {
      assert.equal(
        schemaCatalog.read(e)['$schema'],
        'https://json-schema.org/draft/2020-12/schema',
      );
    }
  });

  test('[cli-t361] texts: literal, error, entity roots and variations; the CLI texts of this repo', () => {
    const isText = validatorOf('leyyo texts');
    assert.ok(
      isText({
        'leyyo.entity.PortionMode': { historical: 'Historical', 'historical#short': 'Hist.' },
        'leyyo.orm.OrmOnDelete': { 'SET NULL': 'Set null' },
        'leyyo.entity.error': { RecordNotFoundError: '{{entity}} {{id}} was not found' },
        'sales.Order': { meta: { title: 'Order' }, property: { total: 'Total' } },
      }),
    );
    const own = path.join(REPO, 'workspaces/base/src/assets/i18n/en.json');
    assert.ok(isText(JSON.parse(fs.readFileSync(own, 'utf8'))));
    assert.ok(!isText({ leyyo: { a: 'b' } }));
    assert.ok(!isText({ 'leyyo.x.Y': { a: 1 } }));
    assert.ok(!isText({ 'leyyo.x.Y': 'text' }));
  });

  test('[cli-t362] settings: values of @Settings classes by FQN', () => {
    const isSettings = validatorOf('leyyo settings');
    assert.ok(isSettings({ 'leyyo.entity.WorkerSettings': { batchSize: 500, pauseMs: 0 } }));
    assert.ok(!isSettings({ WorkerSettings: { batchSize: 500 } }));
    assert.ok(!isSettings({ 'leyyo.entity.WorkerSettings': 500 }));
  });

  test('[cli-t363] cluster.yaml: the example of the README and a typo', () => {
    const isCluster = validatorOf('leyyo cluster');
    const readme = fs.readFileSync(path.join(REPO, 'workspaces/base/README.md'), 'utf8');
    const example = /```yaml\n(# ~\/projects\/cluster\.yaml[\s\S]*?)```/.exec(readme)?.[1];
    assert.ok(example !== undefined);
    assert.ok(isCluster(yaml.load(example)));
    assert.ok(isCluster({}));
    assert.ok(!isCluster({ folder: ['leyyo'] }));
    assert.ok(!isCluster({ registry: { available: { npm: 'registry.npmjs.org' } } }));
  });
});
