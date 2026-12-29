import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { baggageCount, listOf, readManifest, type Manifest } from '@leyyo/cli-manifest';

/** A package with a rule set of context fields and a DTO one of them carries. */
function makePackage(): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
    'src/leyyo/namespace.ts':
      "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
    'src/address.dto.ts': `
import { Dto, Field, Fqn } from '@leyyo/core';
import { MaxItems, MaxLength } from '@leyyo/rule';
import { FQN } from './leyyo/namespace.ts';
@Dto()
@Fqn(FQN)
export class AddressDto {
  @Field('leyyo.core.PlainText<{ max: 20 }>') street!: string;
  @Field('string') @MaxLength(5) zip!: string;
  @Field('List<string>') @MaxItems(2) @MaxLength.items(8) @MaxLength.items(4) tags!: string[];
}
`,
    'src/sales.ctx.ts': `
import { defineAslRules } from '@leyyo/core';
import { AddressDto } from './address.dto.ts';
import { FQN } from './leyyo/namespace.ts';
export const salesCtx = defineAslRules<SalesCtx>(FQN.of('Ctx'), {
  locale: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 35, attribute: 'app.locale' },
  roles: { type: 'List<leyyo.core.PlainText>', propagate: true, maxItems: 3, maxLength: 10 },
  address: { type: AddressDto, propagate: true },
  tenant: { type: 'string', propagate: true, setOnce: true, kinds: ['http', 'event'] },
  email: { type: 'string', pii: true, propagate: true, maxLength: 100 },
  theme: { type: 'string', render: true },
  geo: { type: 'acme.geo.GeoDto', propagate: true },
});
`,
  }).path;
}

/** The manifest of a dependency that defines the DTO `acme.geo.GeoDto`. */
const GEO: Manifest = {
  version: 1,
  package: { name: '@acme/geo', version: '1.0.0' },
  fqnPrefix: 'acme.geo',
  entries: [
    {
      kind: 'dto',
      name: 'GeoDto',
      fqn: 'acme.geo.GeoDto',
      file: 'src/geo.dto.ts',
      line: 1,
      isExported: true,
      fields: [
        { name: 'lat', type: 'number', initial: undefined, isOptional: false, isSecret: false },
      ],
    },
  ],
  classes: {},
};

describe('context fields in the manifest (cli-727)', () => {
  test('[cli-t730] every field of a rule set gets its flags, its limits and how it travels', () => {
    const manifest = readManifest(makePackage());
    const fields = manifest.entries.find((e) => e.name === 'salesCtx')?.fields ?? [];
    const byName = Object.fromEntries(fields.map((f) => [f.name, f]));
    testMatch.like(byName['locale'], {
      type: 'leyyo.core.PlainText',
      limits: { maxLength: 35 },
      isPropagated: true,
      attribute: 'app.locale',
      propagation: {
        header: 'baggage',
        key: 'velo.sales.Ctx.locale',
        encoding: 'percent-encoded-json',
        inbound: ['machine-token', 'trusted-kinds'],
      },
    });
    testMatch.same(byName['roles']?.limits, { maxLength: 10, maxItems: 3 });
    // A class is written as its FQN; its properties stay in the DTO's own entry.
    const dto = manifest.entries.find((e) => e.name === 'AddressDto');
    assert.equal(dto?.fqn, 'velo.sales.AddressDto');
    assert.equal(byName['address']?.type, 'velo.sales.AddressDto');
    testMatch.like(byName['tenant'], { isSetOnce: true, kinds: ['http', 'event'] });
    assert.equal(byName['tenant']?.limits, undefined);
    testMatch.like(byName['email'], { isPii: true, isPropagated: true });
    testMatch.like(byName['theme'], { isRendered: true });
    assert.equal(byName['theme']?.propagation, undefined);
    assert.equal(byName['theme']?.isPropagated, undefined);
  });

  test('[cli-t731] a DTO field records its rules by scope, the lower of two winning', () => {
    const manifest = readManifest(makePackage());
    const fields = manifest.entries.find((e) => e.name === 'AddressDto')?.fields ?? [];
    testMatch.same(
      fields.map((f) => [f.name, f.limits]),
      [
        ['street', { maxLength: 20 }],
        ['zip', { maxLength: 5 }],
        ['tags', { maxItems: 2, items: { maxLength: 4 } }],
      ],
    );
  });

  test('[cli-t732] the worst case of each propagated field is counted as baggageBudget counts it', () => {
    const manifest = readManifest(makePackage());
    const sizes = Object.fromEntries(
      baggageCount.sizes([manifest, GEO]).map((s) => [s.key, s.bytes ?? s.unbounded]),
    );
    // A text: its quotes (6) and 9 bytes per unit; the entry adds its key, `=` and `,`.
    assert.equal(sizes['velo.sales.Ctx.locale'], 21 + 1 + (6 + 9 * 35) + 1);
    // A list: its brackets, each item and the commas between them.
    assert.equal(sizes['velo.sales.Ctx.roles'], 20 + 1 + (6 + 3 * (6 + 90) + 3 * 2) + 1);
    // A DTO: each field by its own rules; `tags` by MaxItems and MaxLength.items.
    const street = 12 + 3 + (6 + 9 * 20);
    const zip = 3 + 9 + 3 + (6 + 9 * 5);
    const tags = 3 + 10 + 3 + (6 + 2 * (6 + 9 * 4) + 3);
    assert.equal(sizes['velo.sales.Ctx.address'], 22 + 1 + (6 + street + zip + tags) + 1);
    // A DTO of a dependency, from its manifest.
    assert.equal(sizes['velo.sales.Ctx.geo'], 18 + 1 + (6 + 9 + 3 + 26) + 1);
    testMatch.same(sizes['velo.sales.Ctx.tenant'], {
      path: '$',
      reason: 'a text without maxLength',
    });
    // Without the dependency's manifest the DTO has no known size.
    testMatch.like(
      baggageCount.sizes([manifest]).find((s) => s.key === 'velo.sales.Ctx.geo')?.unbounded,
      { path: '$', reason: 'acme.geo.GeoDto, whose size the manifests do not give' },
    );
  });

  test('[cli-t733] doctor warns on pii with propagate, a field without a bound and a sum past the budget', () => {
    const manifest = readManifest(makePackage());
    const rules = (maxBytes?: number): string[] =>
      baggageCount.problems(manifest, [GEO], maxBytes).map((p) => `${p.rule} ${p.file}`);
    testMatch.same(rules(), [
      'leyyo.core.propagation.unbounded src/sales.ctx.ts',
      'leyyo.core.asl.propagate-pii src/sales.ctx.ts',
    ]);
    const tight = baggageCount.problems(manifest, [GEO], 500);
    const over = tight.find((p) => p.rule === 'leyyo.core.propagation.over-budget');
    assert.ok(over?.message.includes('past PROPAGATION_MAX_BYTES 500') === true);
    assert.ok(over.message.includes('velo.sales.Ctx.locale: 344'));
    assert.ok(
      tight
        .find((p) => p.rule === 'leyyo.core.propagation.unbounded')
        ?.message.includes('velo.sales.Ctx.tenant'),
    );
    // A package without propagated fields is not counted against the budget of its dependencies.
    const plain: Manifest = { ...GEO, entries: [] };
    testMatch.same(baggageCount.problems(plain, [manifest], 1), []);
  });

  test('[cli-t734] leyyo list asl: the flags, --propagated with the worst case, --expand from the manifests', () => {
    const manifest = readManifest(makePackage());
    const listing = listOf('asl', [manifest]);
    testMatch.same(listing?.columns, ['package', 'field', 'type', 'flags', 'limits', 'rule set']);
    const rowOf = (key: string, rows: readonly (readonly string[])[] = listing?.rows ?? []) =>
      rows.find((r) => r[1] === key);
    testMatch.same(rowOf('velo.sales.Ctx.locale'), [
      '@acme/sales',
      'velo.sales.Ctx.locale',
      'leyyo.core.PlainText',
      'propagate, attribute=app.locale',
      'maxLength=35',
      'velo.sales.Ctx',
    ]);
    assert.equal(rowOf('velo.sales.Ctx.tenant')?.[3], 'propagate, set-once, kinds=http|event');
    assert.equal(rowOf('velo.sales.Ctx.address.street'), undefined);

    const propagated = listOf('asl', [manifest], { isPropagatedOnly: true, lookup: [GEO] });
    testMatch.same(propagated?.columns, [
      'package',
      'baggage key',
      'type',
      'limits',
      'max bytes',
      'taken from',
    ]);
    testMatch.same(
      propagated?.rows.map((r) => `${r[1] ?? ''} ${r[4] ?? ''}`),
      [
        'velo.sales.Ctx.locale 344',
        'velo.sales.Ctx.roles 322',
        'velo.sales.Ctx.address 406',
        'velo.sales.Ctx.tenant unbounded',
        'velo.sales.Ctx.email 928',
        'velo.sales.Ctx.geo 64',
      ],
    );

    const expanded = listOf('asl', [manifest], { isExpanded: true, lookup: [GEO] });
    testMatch.same(rowOf('velo.sales.Ctx.address.tags', expanded?.rows), [
      '@acme/sales',
      'velo.sales.Ctx.address.tags',
      'List<string>',
      '',
      'maxItems=2, items.maxLength=4',
      'velo.sales.AddressDto',
    ]);
    assert.equal(rowOf('velo.sales.Ctx.geo.lat', expanded?.rows)?.[2], 'number');
  });
});
