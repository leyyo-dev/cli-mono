import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listOf, openApiOf, readManifest } from '@leyyo/build';

/** A package with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-build-entity-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@acme/shop', version: '1.0.0' }),
  );
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'src', file)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', file), content);
  }
  return dir;
}

const FILES: Readonly<Record<string, string>> = {
  'fqn.ts':
    "import { defineFqnScope } from '@leyyo/core';\nexport const FQN = defineFqnScope('com.acme.shop');\n",
  'product-status.ts': `
// samet-define:literal
const ITEMS = ['draft', 'active'] as const;
export type ProductStatus = (typeof ITEMS)[number];
export const ProductStatusItems: readonly [ProductStatus, ...ProductStatus[]] = ITEMS;
`,
  'literals.ts': `
import { defineLiteral } from '@leyyo/core';
import { FQN } from './fqn.ts';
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
import { FQN } from '../fqn.ts';
import { Named } from './named.ts';
@Entity(FQN.of('Brand'), { pair: { color: (d) => (d.isActive ? 'green' : 'red') } })
export class Brand extends Named {
  @Field('text | undefined') @InPair('icon') logo?: string;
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
  it('[8.1.1] reads the entities with their FQN, pair, portion, relations and search fields', () => {
    const manifest = readManifest(makePackage(FILES));
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    const product = byName['Product'];
    expect(product?.kind).toBe('entity');
    expect(product?.fqn).toBe('com.acme.shop.Product');
    expect(product?.file).toBe('src/entities/product.ts');
    expect(product?.model).toEqual({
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
    expect(brand?.fqn).toBe('com.acme.shop.Brand');
    expect(brand?.model).toEqual({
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
    expect(byName['Named']?.kind).toBe('dto');
    expect(byName['Named']?.model).toBeUndefined();
    expect(byName['ProductStatus']?.kind).toBe('literal');
    expect(byName['ProductStatus']?.fqn).toBe('com.acme.shop.ProductStatus');
  });

  it('[8.1.2] leyyo list entities and models', () => {
    const manifest = readManifest(makePackage(FILES));
    const entities = listOf('entities', [manifest]);
    expect(entities?.columns).toEqual([
      'package',
      'entity',
      'path',
      'pair',
      'portion',
      'search',
      'fqn',
    ]);
    expect(entities?.rows).toEqual([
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
    expect(listOf('models', [manifest])?.rows.map((r) => `${r[1] ?? ''} ${r[2] ?? ''}`)).toEqual([
      'entity Brand',
      'entity Product',
      'literal ProductStatus',
    ]);
  });

  it('[8.1.3] an entity is still a DTO for OpenAPI, and keeps its fields', () => {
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
    expect(product?.fields?.map((f) => f.name)).toEqual([
      'title',
      'code',
      'brand',
      'tags',
      'status',
      'price',
    ]);
    const doc = JSON.stringify(openApiOf([manifest], { title: 'shop', version: '1.0.0' }));
    expect(doc).toContain('"title":{"type":"string"}');
  });
});
