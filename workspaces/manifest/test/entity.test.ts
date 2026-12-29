import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { listOf, readManifest } from '@leyyo/cli-manifest';

/** A package with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const sources = Object.entries(files).map(([file, content]): [string, string] => [
    `src/${file}`,
    content,
  ]);
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/shop', version: '1.0.0' }),
    ...Object.fromEntries(sources),
  }).path;
}

const FILES: Readonly<Record<string, string>> = {
  'leyyo/namespace.ts':
    "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.shop');\n",
  'product-status.ts': `
// leyyo-define:literal
const ITEMS = ['draft', 'active'] as const;
export type ProductStatus = (typeof ITEMS)[number];
export const ProductStatusItems: readonly [ProductStatus, ...ProductStatus[]] = ITEMS;
`,
  'literals.ts': `
import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { ProductStatusItems } from './product-status.ts';
defineLiteral(ProductStatusItems, FQN.of('ProductStatus'));
`,
  'entities/named.ts': `
import { Field } from '@leyyo/core';
import { Filterable, Search, Sortable } from '@leyyo/entity';
export abstract class Named {
  @Field('text') @Search('high') @Filterable() @Sortable() name!: string;
}
`,
  'entities/brand.ts': `
import { Field } from '@leyyo/core';
import { Entity, InLookup } from '@leyyo/entity';
import { FQN } from '../leyyo/namespace.ts';
import { Named } from './named.ts';
@Entity(FQN.of('Brand'), {
  lookup: { color: { from: ['isActive'], compute: (d) => (d.isActive ? 'green' : 'red') } },
})
export class Brand extends Named {
  @Field('leyyo.core.PlainText | undefined') @InLookup('icon') logo?: string;
}
`,
  'entities/product.ts': `
import { Field } from '@leyyo/core';
import { Entity, Enum, Filterable, InLookup, Relation, Search, Sortable } from '@leyyo/entity';
import { ProductStatusItems } from '../product-status.ts';
import { Brand } from './brand.ts';
@Entity('velo.shop.Product', { isolation: ['tenant'], mode: 'current' })
export class Product {
  @Field('text') @InLookup('name') @Search('high') title!: string;
  @Field('text') @Search('middle') @Filterable() code!: string;
  @Field('object') @Relation(() => Brand, { inRef: true }) @Search('middle') brand!: unknown;
  @Field('object[]') @Relation(() => Tag, { isMany: true }) tags!: unknown;
  @Field('object') @Enum(ProductStatusItems, { inRef: true }) @Filterable() status!: unknown;
  @Field('integer') @Sortable() price!: number;
}
`,
  'product.api.ts': `
import { HttpApi } from '@leyyo/common-http';
import { EntityApi } from '@leyyo/entity-http';
import { Product } from './entities/product.ts';
@HttpApi('/products')
export class ProductApi extends EntityApi(Product) {}
`,
  'product.controller.ts': `
import { Controller } from '@leyyo/server';
import { EntityController } from '@leyyo/entity-http';
import { ProductApi } from './product.api.ts';
import { Product } from './entities/product.ts';
@Controller()
export class ProductController extends EntityController(ProductApi, Product) {}
`,
};

describe('entity models', () => {
  test('[cli-t286] reads the entities with their FQN, lookup, ref, relations and search fields', () => {
    const manifest = readManifest(makePackage(FILES));
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    const product = byName['Product'];
    assert.equal(product?.kind, 'entity');
    assert.equal(product.fqn, 'velo.shop.Product');
    assert.equal(product.file, 'src/entities/product.ts');
    testMatch.same(product.model, {
      isolation: ['tenant'],
      lookup: { name: 'title' },
      ref: ['brand', 'status'],
      relations: [
        {
          field: 'brand',
          target: 'Brand',
          isMany: false,
          kind: 'many-to-one',
          role: 'peer',
        },
        { field: 'tags', target: 'Tag', isMany: true, kind: 'many-to-many', role: 'peer' },
      ],
      enums: [{ field: 'status', literal: 'ProductStatus', isMany: false }],
      search: { high: ['title'], middle: ['code', 'brand.name'] },
      filterable: ['code', 'status'],
      sortable: ['price'],
      crud: { contract: 'ProductApi', path: '/products', controller: 'ProductController' },
    });
    // The fields of the classes it extends count; the name field fills the lookup's name.
    const brand = byName['Brand'];
    assert.equal(brand?.fqn, 'velo.shop.Brand');
    testMatch.same(brand.model, {
      isolation: [],
      lookup: { icon: 'logo', name: 'name', color: null },
      ref: [],
      relations: [],
      enums: [],
      search: { high: ['name'], middle: [] },
      filterable: ['name'],
      sortable: ['name'],
    });
    // A base class without @Entity is no model; with its @Field it stays a DTO.
    assert.equal(byName['Named']?.kind, 'dto');
    assert.equal(byName['Named'].model, undefined);
    assert.equal(byName['ProductStatus']?.kind, 'literal');
    assert.equal(byName['ProductStatus'].fqn, 'velo.shop.ProductStatus');
  });

  test('[cli-t1001] names the @InEvent fields, also those of a class it extends; an entity without one says nothing', () => {
    const manifest = readManifest(
      makePackage({
        'entities.ts': `
import { Field } from '@leyyo/core';
import { Entity, InEvent } from '@leyyo/entity';
export abstract class Placed {
  @Field('text') @InEvent() location!: string;
}
@Entity('velo.shop.Bike', { mode: 'current' })
export class Bike extends Placed {
  @Field('text') @InEvent() status!: string;
  @Field('text') note!: string;
}
@Entity('velo.shop.Note', { mode: 'current' })
export class Note {
  @Field('text') text!: string;
}
`,
      }),
    );
    const model = (name: string) => manifest.entries.find((e) => e.name === name)?.model;
    testMatch.same(model('Bike')?.inEvent, ['location', 'status']);
    assert.equal('inEvent' in (model('Note') ?? { inEvent: [] }), false);
  });

  test('[cli-t1048] says what a history gets of a field, with the reason of a kept secret', () => {
    const manifest = readManifest(
      makePackage({
        'entities.ts': `
import { Field, Secret } from '@leyyo/core';
import { Entity, IgnoreHistory, KeepHistory, MaskHistory } from '@leyyo/entity';
@Entity('velo.shop.Locker', { mode: 'current' })
export class Locker {
  @Field('text') status!: string;
  @Field('text') @Secret() doorCode!: string;
  @Field('text') @IgnoreHistory() note!: string;
  @Field('text') @Secret() @MaskHistory() pin!: string;
  @Field('text') @Secret() @KeepHistory({ reason: 'proves the code of a day' }) spareCode!: string;
}
`,
      }),
    );
    testMatch.same(manifest.entries.find((e) => e.name === 'Locker')?.model?.history, {
      doorCode: { mode: 'never' },
      note: { mode: 'never' },
      pin: { mode: 'masked' },
      spareCode: { mode: 'kept', reason: 'proves the code of a day' },
    });
  });

  test('[cli-t624] derives the kind and the role of a relation and mirrors them on its inverse', () => {
    // The rules of EntityMeta in @leyyo/entity, mirrored: cli-mono cannot load entity-mono.
    const manifest = readManifest(
      makePackage({
        'entities/shop.ts': `
import { Field } from '@leyyo/core';
import { Entity, Inverse, Relation, Unique } from '@leyyo/entity';
@Entity('velo.shop.Company')
export class Company {
  @Field('text') name!: string;
  @Inverse(() => Order, 'company') orders!: unknown;
  @Inverse(() => Profile, 'company') profile!: unknown;
  @Inverse(() => Order, 'partners') partnerOrders!: unknown;
}
@Entity('velo.shop.Profile')
export class Profile {
  @Field('object') @Unique() @Relation(() => Company) company!: unknown;
}
@Entity('velo.shop.Order')
export class Order {
  @Field('object') @Relation(() => Company, { role: 'parent' }) company!: unknown;
  @Field('object[]') @Relation(() => Company, { isMany: true }) partners!: unknown;
  @Field('object') @Relation(() => Company) @Unique({ with: ['code'] }) seller!: unknown;
  @Field('object') @Relation(() => Company) @Unique({ with: [] }) buyer!: unknown;
  @Field('object[]') @Unique() @Relation(() => Company, { isMany: true }) owners!: unknown;
  @Field('text') code!: string;
}
@Entity('velo.shop.Folder')
export class Folder {
  @Field('object') @Relation(() => Folder, { role: 'parent' }) parent!: unknown;
  @Inverse(() => Folder, 'parent') children!: unknown;
}
`,
      }),
    );
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    // A target of the same package is its name alone: its FQN is the one of its entry.
    const relation = (
      field: string,
      fqn: string,
      kind: string,
      role: string,
      isMany = kind !== 'many-to-one' && kind !== 'one-to-one',
    ): Record<string, unknown> => ({
      field,
      target: fqn.replace('velo.shop.', ''),
      isMany,
      kind,
      role,
    });
    const company = 'velo.shop.Company';
    testMatch.same(byName['Order']?.model?.relations, [
      relation('company', company, 'many-to-one', 'parent'),
      relation('partners', company, 'many-to-many', 'peer'),
      // @Unique with other fields keeps it many-to-one; an empty with does not.
      relation('seller', company, 'many-to-one', 'peer'),
      relation('buyer', company, 'one-to-one', 'peer'),
      // isMany wins over @Unique.
      relation('owners', company, 'many-to-many', 'peer'),
    ]);
    testMatch.same(byName['Profile']?.model?.relations, [
      relation('company', company, 'one-to-one', 'peer'),
    ]);
    testMatch.same(byName['Company']?.model?.relations, [
      { ...relation('orders', 'velo.shop.Order', 'one-to-many', 'parent'), inverseOf: 'company' },
      { ...relation('profile', 'velo.shop.Profile', 'one-to-one', 'peer'), inverseOf: 'company' },
      {
        ...relation('partnerOrders', 'velo.shop.Order', 'many-to-many', 'peer'),
        inverseOf: 'partners',
      },
    ]);
    // A parent relation to the same entity makes a tree.
    testMatch.same(byName['Folder']?.model?.relations, [
      relation('parent', 'velo.shop.Folder', 'many-to-one', 'parent'),
      { ...relation('children', 'velo.shop.Folder', 'one-to-many', 'parent'), inverseOf: 'parent' },
    ]);
  });

  test('[cli-t625] an inverse whose relation is not in the package, or is none back, has no kind', () => {
    const manifest = readManifest(
      makePackage({
        'entities/shop.ts': `
import { Field } from '@leyyo/core';
import { Entity, Inverse, Relation } from '@leyyo/entity';
import { Invoice } from '@acme/billing';
@Entity('velo.shop.Brand')
export class Brand {
  @Field('text') name!: string;
}
@Entity('velo.shop.Company')
export class Company {
  @Inverse(() => Invoice, 'company') invoices!: unknown;
  @Inverse(() => Order, 'brand') brandOrders!: unknown;
  @Inverse(() => Order, 'code') codes!: unknown;
}
@Entity('velo.shop.Order')
export class Order {
  @Field('object') @Relation(() => Brand) brand!: unknown;
  @Field('text') code!: string;
}
`,
      }),
    );
    const company = manifest.entries.find((e) => e.name === 'Company');
    testMatch.same(company?.model?.relations, [
      // The entity of a package that is not installed: named by its package.
      { field: 'invoices', target: '@acme/billing/Invoice', isMany: false, inverseOf: 'company' },
      { field: 'brandOrders', target: 'Order', isMany: false, inverseOf: 'brand' },
      { field: 'codes', target: 'Order', isMany: false, inverseOf: 'code' },
    ]);
  });

  test('[cli-t287] leyyo list entity and models', () => {
    const manifest = readManifest(makePackage(FILES));
    const entities = listOf('entity', [manifest]);
    testMatch.same(entities?.columns, [
      'package',
      'entity',
      'path',
      'lookup',
      'ref',
      'search',
      'fqn',
    ]);
    testMatch.same(entities?.rows, [
      [
        '@acme/shop',
        'Brand',
        '',
        'icon=logo, name, color (computed)',
        '',
        'name (high)',
        'velo.shop.Brand',
      ],
      [
        '@acme/shop',
        'Product',
        '/products',
        'name=title',
        'brand, status',
        'title (high), code (middle), brand.name (middle)',
        'velo.shop.Product',
      ],
    ]);
    testMatch.same(
      listOf('model', [manifest])?.rows.map((r) => `${r[1] ?? ''} ${r[2] ?? ''}`),
      ['entity Brand', 'entity Product', 'literal ProductStatus'],
    );
  });

  test('[cli-t288] an entity is still a DTO for OpenAPI, and keeps its fields', () => {
    const manifest = readManifest(
      makePackage({
        ...FILES,
        'product-view.api.ts': `
import { Input, Output } from '@leyyo/core';
import { contract, Get, HttpApi } from '@leyyo/common-http';
@HttpApi('/views')
export class ViewApi {
  @Get('/:id') @Output(Product)
  one(input: unknown): Promise<Product> { return contract(input); }
}
`,
      }),
    );
    const product = manifest.entries.find((e) => e.name === 'Product');
    testMatch.same(
      product?.fields?.map((f) => f.name),
      ['title', 'code', 'brand', 'tags', 'status', 'price'],
    );
  });
});
