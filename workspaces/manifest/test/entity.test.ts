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
  'namespace.ts':
    "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('com.acme.shop');\n",
  'product-status.ts': `
// samet-define:literal
const ITEMS = ['draft', 'active'] as const;
export type ProductStatus = (typeof ITEMS)[number];
export const ProductStatusItems: readonly [ProductStatus, ...ProductStatus[]] = ITEMS;
`,
  'literals.ts': `
import { defineLiteral } from '@leyyo/core';
import { FQN } from './namespace.ts';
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
import { Entity, InPair } from '@leyyo/entity';
import { FQN } from '../namespace.ts';
import { Named } from './named.ts';
@Entity(FQN.of('Brand'), { pair: { color: (d) => (d.isActive ? 'green' : 'red') } })
export class Brand extends Named {
  @Field('leyyo.core.PlainText | undefined') @InPair('icon') logo?: string;
}
`,
  'entities/product.ts': `
import { Field } from '@leyyo/core';
import { Entity, Enum, Filterable, InPair, Relation, Search, Sortable } from '@leyyo/entity';
import { ProductStatusItems } from '../product-status.ts';
import { Brand } from './brand.ts';
@Entity('com.acme.shop.Product', { isolation: ['tenant'], mode: 'current' })
export class Product {
  @Field('text') @InPair('name') @Search('high') title!: string;
  @Field('text') @Search('middle') @Filterable() code!: string;
  @Field('object') @Relation(() => Brand, { inPortion: true }) @Search('middle') brand!: unknown;
  @Field('object[]') @Relation(() => Tag, { isMany: true }) tags!: unknown;
  @Field('object') @Enum(ProductStatusItems, { inPortion: true }) @Filterable() status!: unknown;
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
import { Controller } from '@leyyo/common-http';
import { EntityController } from '@leyyo/entity-http';
import { ProductApi } from './product.api.ts';
import { Product } from './entities/product.ts';
@Controller()
export class ProductController extends EntityController(ProductApi, Product) {}
`,
};

describe('[8.1] entity models', () => {
  test('[8.1.1] reads the entities with their FQN, pair, portion, relations and search fields', () => {
    const manifest = readManifest(makePackage(FILES));
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    const product = byName['Product'];
    assert.equal(product?.kind, 'entity');
    assert.equal(product.fqn, 'com.acme.shop.Product');
    assert.equal(product.file, 'src/entities/product.ts');
    testMatch.same(product.model, {
      isolation: ['tenant'],
      pair: { name: 'title' },
      portion: ['brand', 'status'],
      relations: [
        { field: 'brand', target: 'Brand', fqn: 'com.acme.shop.Brand', isMany: false },
        { field: 'tags', target: 'Tag', isMany: true },
      ],
      enums: [{ field: 'status', literal: 'ProductStatus', isMany: false }],
      search: { high: ['title'], middle: ['code', 'brand.name'] },
      filterable: ['code', 'status'],
      sortable: ['price'],
      crud: { contract: 'ProductApi', path: '/products', controller: 'ProductController' },
    });
    // The fields of the classes it extends count; the name field fills the pair's name.
    const brand = byName['Brand'];
    assert.equal(brand?.fqn, 'com.acme.shop.Brand');
    testMatch.same(brand.model, {
      isolation: [],
      pair: { icon: 'logo', name: 'name', color: null },
      portion: [],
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
    assert.equal(byName['ProductStatus'].fqn, 'com.acme.shop.ProductStatus');
  });

  test('[8.1.2] leyyo list entities and models', () => {
    const manifest = readManifest(makePackage(FILES));
    const entities = listOf('entities', [manifest]);
    testMatch.same(entities?.columns, [
      'package',
      'entity',
      'path',
      'pair',
      'portion',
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
        'com.acme.shop.Brand',
      ],
      [
        '@acme/shop',
        'Product',
        '/products',
        'name=title',
        'brand, status',
        'title (high), code (middle), brand.name (middle)',
        'com.acme.shop.Product',
      ],
    ]);
    testMatch.same(
      listOf('models', [manifest])?.rows.map((r) => `${r[1] ?? ''} ${r[2] ?? ''}`),
      ['entity Brand', 'entity Product', 'literal ProductStatus'],
    );
  });

  test('[8.1.3] an entity is still a DTO for OpenAPI, and keeps its fields', () => {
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
