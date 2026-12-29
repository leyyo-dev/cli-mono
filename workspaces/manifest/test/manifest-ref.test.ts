import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import {
  decoratorProblems,
  generateTypes,
  listOf,
  manifestProblems,
  manifestRef,
  readManifest,
  type Manifest,
  type ManifestEntry,
} from '@leyyo/cli-manifest';

const entry = (kind: string, name: string, fqn?: string): ManifestEntry => ({
  kind,
  name,
  fqn,
  file: `src/${name}.ts`,
  line: 1,
  isExported: true,
});

/**
 * The manifest of `@acme/kit`, an installed dependency: `PageDto`, `BadInputError`, `FqnApi` and
 * `Brand` have an FQN; `PlainDto`, `PlainError` and `KitApi` have none.
 */
const KIT: Manifest = {
  version: 1,
  package: { name: '@acme/kit', version: '1.0.0' },
  fqnPrefix: 'velo.kit',
  entries: [
    entry('dto', 'PageDto', 'velo.kit.PageDto'),
    entry('dto', 'PlainDto'),
    entry('error', 'BadInputError', 'velo.kit.BadInputError'),
    entry('error', 'PlainError'),
    entry('contract', 'KitApi'),
    entry('contract', 'FqnApi', 'velo.kit.FqnApi'),
    entry('entity', 'Brand', 'velo.kit.Brand'),
  ],
  classes: {},
};

/**
 * The package `@acme/app` with the given files under `src`, `@acme/kit` installed beside it with
 * its manifest; `@leyyo/core`, `kafkajs` and `@acme/tags` are not installed.
 */
function makeApp(files: Readonly<Record<string, string>>, name = '@acme/app'): string {
  const sources = Object.entries(files).map(([file, content]): [string, string] => [
    `src/${file}`,
    content,
  ]);
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name, version: '1.0.0', keywords: ['x-be-component'] }),
    'node_modules/@acme/kit/package.json': JSON.stringify({ name: '@acme/kit', version: '1.0.0' }),
    'node_modules/@acme/kit/dist/leyyo.manifest.json': JSON.stringify(KIT),
    ...Object.fromEntries(sources),
  }).path;
}

const byName = (manifest: Manifest): Record<string, ManifestEntry> =>
  Object.fromEntries(manifest.entries.map((e) => [e.name, e]));

const OWN =
  "import { Field } from '@leyyo/core';\nexport class OwnDto { @Field('text') a!: string; }\n";

describe('the references of a manifest', () => {
  test('[cli-t935] a value is read by its form: with a slash a package, else dotted an FQN, else a local name; the rest is an expression', () => {
    testMatch.same(manifestRef.parse('OrderDto'), { kind: 'local', name: 'OrderDto' });
    testMatch.same(manifestRef.parse('leyyo.core.BadRequestError'), {
      kind: 'fqn',
      fqn: 'leyyo.core.BadRequestError',
      name: 'BadRequestError',
    });
    testMatch.same(manifestRef.parse('@leyyo/sql/SqlDriverBase'), {
      kind: 'package',
      package: '@leyyo/sql',
      module: '@leyyo/sql',
      name: 'SqlDriverBase',
    });
    testMatch.same(manifestRef.parse('kafkajs/Kafka'), {
      kind: 'package',
      package: 'kafkajs',
      module: 'kafkajs',
      name: 'Kafka',
    });
    // The object is what follows the last slash; the subpath stays in the module.
    testMatch.same(manifestRef.parse('@leyyo/core/testing/TestStage'), {
      kind: 'package',
      package: '@leyyo/core',
      module: '@leyyo/core/testing',
      name: 'TestStage',
    });
    // A package name with a dot is no FQN: the slash decides first.
    assert.equal(manifestRef.parse('socket.io/Server').kind, 'package');
    assert.equal(manifestRef.parse('kafkajs/default').kind, 'package');
    for (const text of [
      'PartialType(OrderDto)',
      "'unknown'",
      "'leyyo.core.Integer'",
      'HttpList.type(OrderDto)',
      "'Record<string, x>'",
      'Wrap<A>(B)',
      "'a/b'",
    ]) {
      testMatch.same(manifestRef.parse(text), { kind: 'expression', text });
    }
    // The type arguments of a parent follow the reference and are no part of it.
    testMatch.same(manifestRef.parse('@leyyo/broker/BrokerBase<KafkaClient, Map<string, x/y>>'), {
      kind: 'package',
      package: '@leyyo/broker',
      module: '@leyyo/broker',
      name: 'BrokerBase',
      typeArguments: 'KafkaClient, Map<string, x/y>',
    });
    testMatch.same(manifestRef.parse('Base<Client>'), {
      kind: 'local',
      name: 'Base',
      typeArguments: 'Client',
    });
    assert.equal(manifestRef.nameOf('velo.kit.PageDto<string>'), 'PageDto');
    assert.equal(manifestRef.nameOf('leyyo.core.BadRequestError'), 'BadRequestError');
    assert.equal(manifestRef.nameOf('@leyyo/core/testing/TestStage'), 'TestStage');
    assert.equal(manifestRef.nameOf('PartialType(OrderDto)'), 'PartialType(OrderDto)');
    assert.equal(manifestRef.packageOf('@leyyo/server/testing'), '@leyyo/server');
    assert.equal(manifestRef.packageOf('kafkajs/lib/x'), 'kafkajs');
    testMatch.same(manifestRef.callOf('EntityController( ProductApi,Product )'), {
      callee: 'EntityController',
      args: ['ProductApi', 'Product'],
    });
    testMatch.same(manifestRef.callOf('remoteContract.of(Wrap(A, B))'), {
      callee: 'remoteContract.of',
      args: ['Wrap(A, B)'],
    });
    assert.equal(manifestRef.callOf('OrderApi'), undefined);
  });

  test('[cli-t936] parent of an entry and of a usage: a name of the package, the FQN of another, @package/Name without one; type arguments after it, a call as written', () => {
    const manifest = readManifest(
      makeApp({
        'own.dto.ts': OWN,
        'dtos.ts': `
import { Field } from '@leyyo/core';
import { PageDto, PlainDto } from '@acme/kit';
import { Kafka } from 'kafkajs';
import { OwnDto } from './own.dto.ts';
export class LocalChild extends OwnDto { @Field('text') b!: string; }
export class FqnChild extends PageDto<string> { @Field('text') b!: string; }
export class PackageChild extends PlainDto { @Field('text') b!: string; }
export class OutsideChild extends Kafka { @Field('text') b!: string; }
export class CallChild extends PartialType(OwnDto) { @Field('text') b!: string; }
export const ForkConfig = forkConfig(PlainDto, 'velo.app.ForkConfig', { prefix: 'FORK' });
`,
      }),
    );
    const entries = byName(manifest);
    const parents = {
      LocalChild: 'OwnDto',
      FqnChild: 'velo.kit.PageDto<string>',
      PackageChild: '@acme/kit/PlainDto',
      OutsideChild: 'kafkajs/Kafka',
      CallChild: 'PartialType(OwnDto)',
    };
    for (const [name, parent] of Object.entries(parents)) {
      assert.equal(entries[name]?.parent, parent, name);
      // A usage names the class alone, without the type arguments.
      assert.equal(
        manifest.usages?.find((u) => u.class === name)?.parent,
        parent.replace('<string>', ''),
        name,
      );
    }
    assert.equal(entries['OwnDto']?.parent, undefined);
    // A reference is resolved over the manifests at hand; one without them keeps what it says.
    testMatch.like(manifestRef.resolve('velo.kit.PageDto', manifest, [KIT]), {
      name: 'PageDto',
      package: '@acme/kit',
      fqn: 'velo.kit.PageDto',
    });
    testMatch.same(manifestRef.resolve('kafkajs/Kafka', manifest, [KIT]), {
      name: 'Kafka',
      package: 'kafkajs',
    });
    testMatch.like(manifestRef.resolve('OwnDto', manifest), {
      name: 'OwnDto',
      package: '@acme/app',
    });
    assert.equal(manifestRef.resolve('PartialType(OwnDto)', manifest), undefined);
  });

  test('[cli-t937] input, output and throws of a route take the three forms; a type written as a string and a call stay as written', () => {
    const manifest = readManifest(
      makeApp({
        'own.dto.ts': OWN,
        'own.error.ts':
          "@ErrorDef({ message: 'x', fqn: 'velo.app.OwnError' })\nexport class OwnError extends BaseError {}\n",
        'order.api.ts': `
import { Input, Output } from '@leyyo/core';
import { contract, Get, HttpApi, Post, Throws } from '@leyyo/common-http';
import { BadInputError, PageDto, PlainDto, PlainError } from '@acme/kit';
import { OwnDto } from './own.dto.ts';
import { OwnError } from './own.error.ts';
@HttpApi('/orders')
export class OrderApi {
  @Get() @Input(PageDto) @Output(HttpList.type(OwnDto)) @Throws(BadInputError, OwnError, PlainError)
  list(): Promise<unknown> { return contract(); }
  @Post() @Input(OwnDto) @Output(PlainDto)
  create(): Promise<unknown> { return contract(); }
  @Get('/count') @Input(PlainDto) @Output('leyyo.core.Integer')
  count(): Promise<unknown> { return contract(); }
  @Get('/first') @Output(PageDto)
  first(): Promise<unknown> { return contract(); }
}
`,
      }),
    );
    testMatch.same(
      byName(manifest)['OrderApi']?.routes?.map((r) => [r.member, r.input, r.output, r.throws]),
      [
        [
          'list',
          'velo.kit.PageDto',
          'HttpList.type(OwnDto)',
          ['velo.kit.BadInputError', 'OwnError', '@acme/kit/PlainError'],
        ],
        ['create', 'OwnDto', '@acme/kit/PlainDto', []],
        ['count', '@acme/kit/PlainDto', "'leyyo.core.Integer'", []],
        ['first', undefined, 'velo.kit.PageDto', []],
      ],
    );
  });

  test('[cli-t938] contract of a controller and of a remote, and input of a handler and of a GraphQL operation, take the three forms', () => {
    const manifest = readManifest(
      makeApp({
        'own.dto.ts': OWN,
        'own.api.ts': "@HttpApi('/own')\nexport class OwnApi {}\n",
        'controllers.ts': `
import { Controller } from '@leyyo/server';
import { Remote, remoteContract } from '@leyyo/http';
import { FqnApi, KitApi } from '@acme/kit';
import { OwnApi } from './own.api.ts';
@Controller()
export class OwnController extends OwnApi {}
@Controller()
export class FqnController extends FqnApi {}
@Controller()
export class KitController extends KitApi {}
@Remote({ baseUrl: 'http://kit' })
export class KitRemote extends remoteContract.of(KitApi) {}
@Remote({ baseUrl: 'http://kit' })
export class FqnRemote extends remoteContract.of(FqnApi) {}
`,
        'order.listener.ts': `
import { Input } from '@leyyo/core';
import { PageDto, PlainDto } from '@acme/kit';
import { OwnDto } from './own.dto.ts';
@Listener()
export class OrderListener {
  @OnEvent('orders.order-created') @Input(OwnDto) own(): void {}
  @OnEvent('orders.order-paid') @Input(PageDto) paid(): void {}
  @OnEvent('orders.order-sent') @Input(PlainDto) sent(): void {}
}
@GraphqlResolver()
export class OrderResolver {
  @GraphqlQuery() @Input(PlainDto) @Output(PageDto) orders(): void {}
}
`,
      }),
    );
    const entries = byName(manifest);
    assert.equal(entries['OwnController']?.contract, 'OwnApi');
    assert.equal(entries['FqnController']?.contract, 'velo.kit.FqnApi');
    assert.equal(entries['KitController']?.contract, '@acme/kit/KitApi');
    // A remote: its parent is the call as written, its contract the reference inside it.
    testMatch.like(entries['KitRemote'], {
      parent: 'remoteContract.of(KitApi)',
      contract: '@acme/kit/KitApi',
    });
    assert.equal(entries['FqnRemote']?.contract, 'velo.kit.FqnApi');
    testMatch.same(
      entries['OrderListener']?.handlers?.map((h) => [h.member, h.input]),
      [
        ['own', 'OwnDto'],
        ['paid', 'velo.kit.PageDto'],
        ['sent', '@acme/kit/PlainDto'],
      ],
    );
    testMatch.like(entries['OrderResolver']?.operations?.[0], {
      input: '@acme/kit/PlainDto',
      output: 'velo.kit.PageDto',
    });
  });

  test('[cli-t939] target of an entity relation takes the three forms and has no fqn beside it; an inverse too', () => {
    const manifest = readManifest(
      makeApp({
        'shop.ts': `
import { Field } from '@leyyo/core';
import { Entity, Inverse, Relation } from '@leyyo/entity';
import { Brand } from '@acme/kit';
import { Tag } from '@acme/tags';
@Entity('velo.app.Company')
export class Company {
  @Field('text') name!: string;
  @Inverse(() => Product, 'company') products!: unknown;
  @Inverse(() => Brand, 'company') brands!: unknown;
}
@Entity('velo.app.Product')
export class Product {
  @Field('object') @Relation(() => Company) company!: unknown;
  @Field('object') @Relation(() => Brand) brand!: unknown;
  @Field('object[]') @Relation(() => Tag, { isMany: true }) tags!: unknown;
}
`,
      }),
    );
    const entries = byName(manifest);
    testMatch.same(entries['Product']?.model?.relations, [
      { field: 'company', target: 'Company', isMany: false, kind: 'many-to-one', role: 'peer' },
      {
        field: 'brand',
        target: 'velo.kit.Brand',
        isMany: false,
        kind: 'many-to-one',
        role: 'peer',
      },
      { field: 'tags', target: '@acme/tags/Tag', isMany: true, kind: 'many-to-many', role: 'peer' },
    ]);
    testMatch.same(entries['Company']?.model?.relations, [
      {
        field: 'products',
        target: 'Product',
        isMany: true,
        kind: 'one-to-many',
        role: 'peer',
        inverseOf: 'company',
      },
      // The relation it mirrors is in another package: not read, so no kind.
      { field: 'brands', target: 'velo.kit.Brand', isMany: false, inverseOf: 'company' },
    ]);
    // The FQN of a target of the same package is the one of its entry.
    assert.equal(manifestRef.resolve('Company', manifest)?.fqn, 'velo.app.Company');
  });

  test('[cli-t940] the name is the one the package exports, never the alias; a subpath stays; a default export is default; a namespace import is read through', () => {
    const manifest = readManifest(
      makeApp({
        'own.dto.ts': OWN,
        'default.dto.ts':
          "import { Field } from '@leyyo/core';\nexport default class DefaultDto { @Field('text') a!: string; }\n",
        'dtos.ts': `
import { Field } from '@leyyo/core';
import { PageDto as Page, PlainDto as Plain } from '@acme/kit';
import { PageDto as SubPage } from '@acme/kit/sub';
import { TestStage } from '@acme/kit/testing';
import Client from 'kafkajs';
import { default as Named } from 'named-default';
import * as kit from '@acme/kit';
import * as own from './own.dto.ts';
import { OwnDto as Own } from './own.dto.ts';
import Default from './default.dto.ts';
import { OwnDto as Self } from '@acme/app';
export class A extends Page { @Field('text') b!: string; }
export class B extends Plain { @Field('text') b!: string; }
export class C extends SubPage { @Field('text') b!: string; }
export class D extends TestStage { @Field('text') b!: string; }
export class E extends Client { @Field('text') b!: string; }
export class F extends Named { @Field('text') b!: string; }
export class G extends kit.PageDto { @Field('text') b!: string; }
export class H extends kit.PlainDto { @Field('text') b!: string; }
export class I extends own.OwnDto { @Field('text') b!: string; }
export class J extends Own { @Field('text') b!: string; }
export class K extends Default { @Field('text') b!: string; }
export class L extends Self { @Field('text') b!: string; }
export class M extends Statics.Inner { @Field('text') b!: string; }
`,
      }),
    );
    const entries = byName(manifest);
    testMatch.same(
      'ABCDEFGHIJKLM'.split('').map((name) => `${name} ${entries[name]?.parent ?? ''}`),
      [
        'A velo.kit.PageDto',
        'B @acme/kit/PlainDto',
        // An FQN is found through a subpath too; without one the subpath stays.
        'C velo.kit.PageDto',
        'D @acme/kit/testing/TestStage',
        'E kafkajs/default',
        'F named-default/default',
        'G velo.kit.PageDto',
        'H @acme/kit/PlainDto',
        'I OwnDto',
        'J OwnDto',
        // A default export of the package itself is its class.
        'K DefaultDto',
        // The package imported by its own name is still the same package.
        'L OwnDto',
        // A member of something that is no namespace import stays as it is written.
        'M Statics.Inner',
      ],
    );
  });

  test('[cli-t942] a linked dependency is read from its sources for its FQNs, also when the two depend on each other, and read again when its sources change', () => {
    const root = testKit.tempFolder({
      'workspaces/app/package.json': JSON.stringify({ name: '@acme/app', version: '1.0.0' }),
      'workspaces/app/src/errors.ts': `
import { Field } from '@leyyo/core';
import { Base, LockedError } from '@acme/lib';
@ErrorDef({ message: 'x', fqn: 'velo.app.AppError' })
export class AppError extends LockedError {}
export class AppDto extends Base { @Field('text') a!: string; }
`,
      'workspaces/lib/package.json': JSON.stringify({ name: '@acme/lib', version: '1.0.0' }),
      'workspaces/lib/src/errors.ts': `
import { Field } from '@leyyo/core';
import { AppError } from '@acme/app';
@ErrorDef({ message: 'x', fqn: 'velo.lib.LockedError' })
export class LockedError extends BaseError {}
@ErrorDef({ message: 'x', fqn: 'velo.lib.BackError' })
export class BackError extends AppError {}
export class Base { @Field('text') b!: string; }
`,
    }).path;
    const app = path.join(root, 'workspaces/app');
    const lib = path.join(root, 'workspaces/lib');
    fs.mkdirSync(path.join(root, 'node_modules/@acme'), { recursive: true });
    fs.symlinkSync(lib, path.join(root, 'node_modules/@acme/lib'));
    fs.symlinkSync(app, path.join(root, 'node_modules/@acme/app'));
    const parentsOf = (dir: string): Record<string, string | undefined> =>
      Object.fromEntries(readManifest(dir).entries.map((e) => [e.name, e.parent]));
    testMatch.like(parentsOf(app), { AppError: 'velo.lib.LockedError', AppDto: '@acme/lib/Base' });
    testMatch.like(parentsOf(lib), { BackError: 'velo.app.AppError' });
    // The base gets an FQN: the next reading of the application names it by it.
    fs.writeFileSync(
      path.join(lib, 'src/base.dto.ts'),
      "@Fqn('velo.lib.Base')\nexport class Base { @Field('text') b!: string; }\n",
    );
    fs.writeFileSync(
      path.join(lib, 'src/errors.ts'),
      "@ErrorDef({ message: 'x', fqn: 'velo.lib.LockedError' })\nexport class LockedError extends BaseError {}\n",
    );
    testMatch.like(parentsOf(app), { AppError: 'velo.lib.LockedError', AppDto: 'velo.lib.Base' });
  });

  test('[cli-t943] two classes of one name in a package are listed with the reference, file and line of each; a package without any has no list', () => {
    const dir = makeApp({
      'a/order.ts': 'export class Order {}\nclass Helper {}\n',
      'b/order.ts': '\n\nclass Order {}\nexport class Other {}\n',
      'c.ts': 'class Helper {}\n',
    });
    testMatch.same(readManifest(dir).sameNames, [
      { name: 'Helper', ref: 'a/order#Helper', file: 'src/a/order.ts', line: 2 },
      { name: 'Helper', ref: 'c#Helper', file: 'src/c.ts', line: 1 },
      { name: 'Order', ref: 'a/order#Order', file: 'src/a/order.ts', line: 1 },
      { name: 'Order', ref: 'b/order#Order', file: 'src/b/order.ts', line: 3 },
    ]);
    assert.equal('sameNames' in readManifest(makeApp({ 'own.dto.ts': OWN })), false);
  });

  test('[cli-t945] an error that extends DeveloperError of @leyyo/core needs no text, in each form; a class of that name of another package does', () => {
    const dir = makeApp({
      'leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.app');\n",
      'errors.ts': `
import { DeveloperError, LateSetupError as Late } from '@leyyo/core';
import { DeveloperError as KitDeveloperError } from '@acme/kit';
import { FQN } from './leyyo/namespace.ts';
@ErrorDef(FQN, { message: 'x' })
export class SetupError extends DeveloperError {}
@ErrorDef(FQN, { message: 'x' })
export class LateError extends Late {}
@ErrorDef(FQN, { message: 'x' })
export class KitError extends KitDeveloperError {}
@ErrorDef(FQN, { message: 'x' })
export class UserError extends BaseError {}
`,
    });
    const manifest = readManifest(dir);
    testMatch.like(byName(manifest), {
      SetupError: { parent: '@leyyo/core/DeveloperError' },
      LateError: { parent: '@leyyo/core/LateSetupError' },
      KitError: { parent: '@acme/kit/DeveloperError' },
    });
    const messagesOf = (m: Manifest): string[] =>
      manifestProblems(dir, m)
        .map((p) => p.message)
        .sort();
    const expected = [
      'no text for error KitError under "velo.app.error"',
      'no text for error UserError under "velo.app.error"',
    ];
    testMatch.same(messagesOf(manifest), expected);
    // The same once the class has an FQN, and in the manifest of the core itself by its name.
    const withParent = (m: Manifest, parent: string): Manifest => ({
      ...m,
      entries: m.entries.map((e) => (e.name === 'SetupError' ? { ...e, parent } : e)),
    });
    testMatch.same(messagesOf(withParent(manifest, 'leyyo.core.DeveloperError')), expected);
    const core: Manifest = { ...manifest, package: { name: '@leyyo/core', version: '1.0.0' } };
    testMatch.same(
      messagesOf(withParent(core, 'DeveloperError')).filter((m) => m.includes('SetupError')),
      [],
    );
    // A bare name in another package is a class of that package, not the one of the core.
    testMatch.same(
      messagesOf(withParent(manifest, 'DeveloperError')).filter((m) => m.includes('SetupError')),
      ['no text for error SetupError under "velo.app.error"'],
    );
  });
});

/** A library whose `@OnReady` needs `@Injectable` on the class, and a base class with it. */
function makeLibrary(): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/lib', version: '1.0.0' }),
    'src/decorators.ts': `
const injectableDef = builtin('velo.lib.Injectable', () =>
  registry.$leyyo.defineSystem({ fqn: 'velo.lib.Injectable', targets: ['class'] }),
);
export const Injectable = injectableDef.factory(() => injectableDef.decorate());
const onReadyDef = builtin('velo.lib.OnReady', () =>
  registry.define({ fqn: 'velo.lib.OnReady', targets: ['method'], requiresClass: [injectableDef] }),
);
export const OnReady = onReadyDef.factory(() => onReadyDef.decorate());
`,
    'src/base.ts': `
@Injectable()
export class LibBase {}
@Injectable()
@Fqn('velo.lib.FqnBase')
@Dto()
export class FqnBase {}
@Tag()
export class Plain {}
`,
  }).path;
}

describe('the readers of a reference', () => {
  test('[cli-t946] the inherited class decorators are followed across packages by the reference of each parent; a namesake of another package is another class; an unknown link skips the check', () => {
    const lib = readManifest(makeLibrary());
    // `@acme/mid` is installed with its manifest: `Mid` extends `LibBase` of `@acme/lib`.
    const usage = (cls: string, parent: string | undefined): NonNullable<Manifest['usages']> => [
      {
        decorator: 'Tag',
        from: '@acme/lib',
        class: cls,
        ...(parent === undefined ? {} : { parent }),
        member: undefined,
        target: 'class',
        file: 'src/mid.ts',
        line: 1,
      },
    ];
    const mid = (parent: string): Manifest => ({
      version: 1,
      package: { name: '@acme/mid', version: '1.0.0' },
      fqnPrefix: undefined,
      entries: [],
      classes: {},
      usages: [...usage('Mid', parent), ...usage('Plain', undefined)],
    });
    const app = readManifest(
      testKit.tempFolder({
        'package.json': JSON.stringify({ name: '@acme/app', version: '1.0.0' }),
        'src/a.ts': `
import { OnReady, Plain as LibPlain } from '@acme/lib';
import { Mid, Plain } from '@acme/mid';
import { FqnBase as Renamed } from '@acme/lib';
export class ThroughMid extends Mid {
  @OnReady() ready(): void {}
}
export class ThroughFqn extends Renamed {
  @OnReady() ready(): void {}
}
export class OfMidPlain extends Plain {
  @OnReady() ready(): void {}
}
export class OfLibPlain extends LibPlain {
  @OnReady() ready(): void {}
}
`,
      }).path,
    );
    testMatch.like(Object.fromEntries((app.usages ?? []).map((u) => [u.class, u.parent])), {
      ThroughMid: '@acme/mid/Mid',
      ThroughFqn: '@acme/lib/FqnBase',
      OfMidPlain: '@acme/mid/Plain',
      OfLibPlain: '@acme/lib/Plain',
    });
    const messagesOf = (own: Manifest, deps: readonly Manifest[]): string[] =>
      decoratorProblems(own, deps)
        .map((p) => p.message)
        .sort();
    const plains = [
      '@OnReady on OfLibPlain.ready needs the class to carry velo.lib.Injectable',
      '@OnReady on OfMidPlain.ready needs the class to carry velo.lib.Injectable',
    ];
    // The chain ThroughMid -> Mid (@acme/mid) -> LibBase (@acme/lib) carries @Injectable.
    testMatch.same(messagesOf(app, [lib, mid('@acme/lib/LibBase')]), plains);
    // The same class named by its FQN: found in the manifest that defines it.
    const byFqn: Manifest = {
      ...app,
      usages: (app.usages ?? []).map((u) =>
        u.class === 'ThroughFqn' ? { ...u, parent: 'velo.lib.FqnBase' } : u,
      ),
    };
    testMatch.same(messagesOf(byFqn, [lib, mid('@acme/lib/LibBase')]), plains);
    // `Plain` of `@acme/mid` and of `@acme/lib` are two classes: a parent without @Injectable.
    testMatch.same(messagesOf(app, [lib, mid('@acme/lib/Plain')]), [
      ...plains,
      '@OnReady on ThroughMid.ready needs the class to carry velo.lib.Injectable',
    ]);
    // An older manifest names the class of another package by its bare name: it reads as a class
    // of `@acme/mid`, which is not there, so the chain is unknown and the check is skipped.
    testMatch.same(messagesOf(app, [lib, mid('LibBase')]), plains);
  });

  test('[cli-t947] an undecorated override takes the handler decorators of a dependency class, found by the import and then by the reference of each parent', () => {
    const base = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/jobs', version: '1.0.0' }),
      'src/job.ts': `import { builtin, defineEndpoint, Input, RawOutput } from '@leyyo/core';
const runDef = builtin('velo.jobs.Run', () => defineEndpoint({ fqn: 'velo.jobs.Run', context: 'cron' }));
export const Run = runDef.factory(() => runDef.decorate());
export class BaseJob {
  @runDef.decorate()
  @Input('unknown')
  summary(): unknown {
    return undefined;
  }
}
`,
    }).path;
    const jobs = readManifest(base);
    // `@acme/nightly` extends it: `TimedJob extends BaseJob`, a reference to `@acme/jobs`.
    const nightly = readManifest(
      testKit.tempFolder({
        'package.json': JSON.stringify({ name: '@acme/nightly', version: '1.0.0' }),
        'src/timed.ts': `import { Injectable } from '@leyyo/core';
import { BaseJob as Job } from '@acme/jobs';
@Injectable()
export class TimedJob extends Job {}
@Injectable()
export class BaseJob {}
`,
      }).path,
    );
    assert.equal(nightly.usages?.find((u) => u.class === 'TimedJob')?.parent, '@acme/jobs/BaseJob');
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'src/jobs.ts': `import { Fqn, Injectable } from '@leyyo/core';
import { TimedJob as Timed, BaseJob as Empty } from '@acme/nightly';
import { FQN } from './leyyo/namespace.ts';
export interface Report {
  total: number;
}
@Injectable()
@Fqn(FQN.of('NightlyJob'))
export class NightlyJob extends Timed {
  override summary(): Report {
    return { total: 0 };
  }
}
@Injectable()
@Fqn(FQN.of('EmptyJob'))
export class EmptyJob extends Empty {
  override summary(): Report {
    return { total: 0 };
  }
}
`,
    }).path;
    const result = generateTypes(dir, [jobs, nightly]);
    testMatch.same(result.problems, []);
    // NightlyJob -> TimedJob (@acme/nightly) -> BaseJob (@acme/jobs) is a handler; `BaseJob` of
    // `@acme/nightly`, a namesake without the decorator, makes none.
    testMatch.same(result.file.handlers, {
      'velo.sales.NightlyJob.summary': { output: 'velo.sales.Report' },
    });
  });

  test('[cli-t1193] an override of a handler of an installed package takes its decorators from the manifest, also when the declaration files of the package are there', () => {
    const jobs = readManifest(
      testKit.tempFolder({
        'package.json': JSON.stringify({ name: '@acme/jobs', version: '1.0.0' }),
        'src/job.ts': `import { builtin, defineEndpoint, Input } from '@leyyo/core';
const runDef = builtin('velo.jobs.Run', () => defineEndpoint({ fqn: 'velo.jobs.Run', context: 'cron' }));
export class BaseJob {
  @runDef.decorate()
  @Input('unknown')
  summary(): unknown {
    return undefined;
  }
}
`,
      }).path,
    );
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/sales', version: '1.2.3' }),
      'node_modules/@acme/jobs/package.json': JSON.stringify({
        name: '@acme/jobs',
        version: '1.0.0',
        types: 'dist/job.d.ts',
      }),
      'node_modules/@acme/jobs/dist/job.d.ts':
        'export declare class BaseJob { summary(): unknown }\n',
      'src/leyyo/namespace.ts':
        "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.sales');\n",
      'src/jobs.ts': `import { Fqn, Injectable } from '@leyyo/core';
import { BaseJob } from '@acme/jobs';
import { FQN } from './leyyo/namespace.ts';
export interface Report {
  total: number;
}
@Injectable()
@Fqn(FQN.of('NightlyJob'))
export class NightlyJob extends BaseJob {
  override summary(): Report {
    return { total: 0 };
  }
}
`,
    }).path;
    testMatch.same(generateTypes(dir, [jobs]).file.handlers, {
      'velo.sales.NightlyJob.summary': { output: 'velo.sales.Report' },
    });
  });

  test('[cli-t948] a listing shows the name of a referenced object; the standard routes of an entity are found by the call its contract extends', () => {
    const manifest = readManifest(
      makeApp({
        'leyyo/namespace.ts':
          "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.app');\n",
        'own.dto.ts': OWN,
        'errors.ts': `
import { BadInputError, PlainError } from '@acme/kit';
import { FQN } from './leyyo/namespace.ts';
@ErrorDef(FQN, { message: 'a' })
export class FirstError extends BadInputError {}
@ErrorDef(FQN, { message: 'b' })
export class SecondError extends PlainError {}
`,
        'order.api.ts': `
import { Input, Output } from '@leyyo/core';
import { Get, HttpApi } from '@leyyo/common-http';
import { KitApi, PageDto, PlainDto } from '@acme/kit';
@HttpApi('/orders')
export class OrderApi {
  @Get() @Input(PageDto) @Output(PlainDto) list(): void {}
  @Get('/all') @Output(HttpList.type(OwnDto)) all(): void {}
}
@Controller()
export class KitController extends KitApi {}
`,
        'product.ts': `
import { Entity } from '@leyyo/entity';
import { EntityApi, EntityController } from '@leyyo/entity-http';
@Entity('velo.app.Product')
export class Product { @Field('text') name!: string; }
@HttpApi('/products')
export class ProductApi extends EntityApi( Product ) {}
@Controller()
export class ProductController extends EntityController(ProductApi,
  Product) {}
@HttpApi('/others')
export class OtherApi extends EntityApi(Product, Extra) {}
`,
      }),
    );
    testMatch.same(
      listOf('error', [manifest])?.rows.map((r) => r.slice(1, 3)),
      [
        ['FirstError', 'BadInputError'],
        ['SecondError', 'PlainError'],
      ],
    );
    testMatch.same(
      listOf('route', [manifest])
        ?.rows.filter((r) => r[3]?.startsWith('OrderApi.'))
        .map((r) => r.slice(3)),
      [
        ['OrderApi.list', 'PageDto', 'PlainDto'],
        ['OrderApi.all', '', 'HttpList.type(OwnDto)'],
      ],
    );
    testMatch.same(
      listOf('controller', [manifest])
        ?.rows.filter((r) => r[1] === 'KitController')
        .map((r) => r[2]),
      ['KitApi'],
    );
    testMatch.same(byName(manifest)['Product']?.model?.crud, {
      contract: 'ProductApi',
      path: '/products',
      controller: 'ProductController',
    });
  });
});
