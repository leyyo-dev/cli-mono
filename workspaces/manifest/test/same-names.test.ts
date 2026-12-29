import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import {
  baggageCount,
  crossProblems,
  decoratorProblems,
  dependencyManifests,
  generateTypes,
  listOf,
  manifestRef,
  readManifest,
  type Manifest,
  type ManifestEntry,
} from '@leyyo/cli-manifest';

const NAMESPACE =
  "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.app');\n";

/** A package with its sources under `src`; `json` is added to its package.json. */
function makePackage(
  files: Readonly<Record<string, string>>,
  json: Readonly<Record<string, unknown>> = {},
): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({
      name: '@acme/app',
      version: '1.0.0',
      keywords: ['x-bare-app'],
      ...json,
    }),
    ...Object.fromEntries(Object.entries(files).map(([file, text]) => [`src/${file}`, text])),
  }).path;
}

/**
 * `@acme/kit` with an `Address` in `billing` (without an FQN) and one in `shipping` (with one), as
 * its entry points export them; an `Area` and a `Job` per folder.
 */
const KIT_FILES: Readonly<Record<string, string>> = {
  'src/billing/address.ts': `
import { Field } from '@leyyo/core';
export class Address { @Field('text') iban!: string; }
export class Job { @Tick() run(): void {} }
`,
  'src/shipping/address.ts': `
import { Field, Fqn } from '@leyyo/core';
@Fqn('velo.kit.shipping.Address')
export class Address { @Field('text') street!: string; }
export class Job { run(): void {} }
`,
  'src/index.ts':
    "export { Address, Job } from './billing/address';\nexport { Address as ShippingAddress } from './shipping/address';\n",
  'src/shipping/index.ts': "export * from './address';\n",
  'src/hidden.ts': 'export const nothing = 1;\n',
};
const KIT_JSON = JSON.stringify({
  name: '@acme/kit',
  version: '1.0.0',
  exports: {
    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
    './shipping': './dist/shipping/index.js',
    './areas/*': './dist/*/address.js',
    './hidden': './dist/hidden.js',
  },
});

const APP_OF_KIT: Readonly<Record<string, string>> = {
  'dtos.ts': `
import { Dto, Field } from '@leyyo/core';
import { Address, ShippingAddress } from '@acme/kit';
import { Address as Sent } from '@acme/kit/shipping';
import { Address as Billed } from '@acme/kit/areas/billing';
import { Address as Lost } from '@acme/kit/hidden';
export class RootDto extends Address { @Field('text') a!: string; }
export class RenamedDto extends ShippingAddress { @Field('text') a!: string; }
export class SubpathDto extends Sent { @Field('text') a!: string; }
export class PatternDto extends Billed { @Field('text') a!: string; }
export class LostDto extends Lost { @Field('text') a!: string; }
`,
};

/** `@acme/app` beside `@acme/kit`: linked (read from its sources), or installed (its manifest). */
function makeWithKit(isLinked: boolean, files = APP_OF_KIT): string {
  const kit = testKit.tempFolder({ 'package.json': KIT_JSON, ...KIT_FILES }).path;
  const root = testKit.tempFolder({
    'app/package.json': JSON.stringify({
      name: '@acme/app',
      version: '1.0.0',
      dependencies: { '@acme/kit': '^1.0.0' },
    }),
    ...Object.fromEntries(Object.entries(files).map(([f, text]) => [`app/src/${f}`, text])),
  }).path;
  const at = path.join(root, 'node_modules/@acme/kit');
  fs.mkdirSync(path.dirname(at), { recursive: true });
  if (isLinked) {
    fs.symlinkSync(kit, at);
  } else {
    fs.mkdirSync(path.join(at, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(at, 'package.json'), KIT_JSON);
    fs.writeFileSync(path.join(at, 'dist/index.d.ts'), 'export {};\n');
    fs.writeFileSync(path.join(at, 'dist/leyyo.manifest.json'), JSON.stringify(readManifest(kit)));
  }
  return path.join(root, 'app');
}

const entryAt = (manifest: Manifest, file: string, name: string): ManifestEntry => {
  const found = manifest.entries.find((e) => e.name === name && e.file === `src/${file}`);
  assert.ok(found, `no ${name} in ${file}`);
  return found;
};

describe('two classes of one name in a package', () => {
  test('[cli-t986] a reference to a class whose name is not unique says its file, however the file reaches it; the others stay the bare name', () => {
    const dir = makePackage({
      'leyyo/namespace.ts': NAMESPACE,
      'billing/address.ts': `
import { Field } from '@leyyo/core';
/** Where the invoice goes. */
export class Address { @Field('text') iban!: string; }
export class Only { @Field('text') a!: string; }
`,
      'shipping/address.ts': `
import { Field } from '@leyyo/core';
export class Address { @Field('text') street!: string; }
class Mapper {}
`,
      'geo/address.ts': `
import { Field } from '@leyyo/core';
export default class Address { @Field('text') lat!: string; }
class Mapper {}
`,
      'index.ts':
        "export { Address as ShippingAddress } from './shipping/address';\nexport * from './billing/address';\n",
      'dtos.ts': `
import { Dto, Field } from '@leyyo/core';
import { Address } from './billing/address.js';
import { Address as Sent } from './shipping/address';
import { ShippingAddress, Address as Barrel } from './index';
import Place from './geo/address';
import { Only } from './index';
export class ADto extends Address { @Field('text') a!: string; }
export class BDto extends Sent { @Field('text') a!: string; }
export class CDto extends ShippingAddress { @Field('text') a!: string; }
export class DDto extends Barrel { @Field('text') a!: string; }
export class EDto extends Place { @Field('text') a!: string; }
export class FDto extends Only { @Field('text') a!: string; }
@Dto()
export class HolderDto { @Field(Sent) to!: Sent; @Field(Only) only!: Only; }
`,
      'controller.ts': `
import { Controller, Get, Input, Output } from '@leyyo/http';
import { Address } from './shipping/address';
import { Only } from './billing/address';
@Controller('/addresses')
export class AddressController {
  @Get('/') @Input(Only) @Output(Address) list(): void {}
}
`,
    });
    const manifest = readManifest(dir);
    const parentOf = (name: string): string | undefined =>
      entryAt(manifest, 'dtos.ts', name).parent;
    testMatch.same(
      ['ADto', 'BDto', 'CDto', 'DDto', 'EDto', 'FDto'].map((n) => parentOf(n)),
      [
        'billing/address#Address',
        'shipping/address#Address',
        'shipping/address#Address',
        'billing/address#Address',
        'geo/address#Address',
        'Only',
      ],
    );
    testMatch.same(
      entryAt(manifest, 'dtos.ts', 'HolderDto').fields?.map((f) => f.type),
      ['shipping/address#Address', 'Only'],
    );
    const [route] = entryAt(manifest, 'controller.ts', 'AddressController').routes ?? [];
    testMatch.like(route, { input: 'Only', output: 'shipping/address#Address' });
    // Every class of a shared name, exported or not, an entry or not.
    testMatch.same(
      manifest.sameNames?.map((s) => s.ref),
      [
        'billing/address#Address',
        'geo/address#Address',
        'shipping/address#Address',
        'geo/address#Mapper',
        'shipping/address#Mapper',
      ],
    );
    // The JSDoc of one is not the description of the other.
    testMatch.same(
      ['billing', 'shipping'].map((f) => entryAt(manifest, `${f}/address.ts`, 'Address').doc),
      ['Where the invoice goes.', undefined],
    );
    // The form is read in the one place, and is no other form.
    testMatch.same(manifestRef.parse('billing/address#Address'), {
      kind: 'local',
      name: 'Address',
      file: 'billing/address',
    });
    assert.equal(manifestRef.parse("'billing/address#Address'").kind, 'expression');
    assert.equal(manifestRef.ofFile('src/a b/x.mts', 'Address'), 'a%20b/x.mts#Address');
    assert.equal(manifestRef.parse('a%20b/x.mts#Address').kind, 'local');
    assert.equal(manifestRef.nameOf('billing/address#Address'), 'Address');
    const resolved = manifestRef.resolve(parentOf('BDto'), manifest);
    assert.equal(resolved?.entry?.file, 'src/shipping/address.ts');
    assert.equal(
      manifestRef.isSame(resolved, manifestRef.resolve(parentOf('CDto'), manifest)),
      true,
    );
    assert.equal(
      manifestRef.isSame(resolved, manifestRef.resolve(parentOf('ADto'), manifest)),
      false,
    );
    // The bare name is never one of them.
    const bare = manifestRef.resolve('Address', manifest);
    testMatch.like(bare, { isUnclear: true });
    assert.equal(manifestRef.isSame(bare, bare), false);
  });

  test('[cli-t987] a class of another package is the one the entry point exports by that name: a subpath, a pattern, a renamed export; linked and installed alike', () => {
    for (const isLinked of [true, false]) {
      const app = makeWithKit(isLinked);
      const manifest = readManifest(app);
      const deps = dependencyManifests(app);
      const names = ['RootDto', 'RenamedDto', 'SubpathDto', 'PatternDto', 'LostDto'];
      const parents = names.map((n) => entryAt(manifest, 'dtos.ts', n).parent);
      testMatch.same(parents, [
        '@acme/kit/Address',
        'velo.kit.shipping.Address',
        'velo.kit.shipping.Address',
        '@acme/kit/areas/billing/Address',
        '@acme/kit/hidden/Address',
      ]);
      const resolved = parents.map((p) => manifestRef.resolve(p, manifest, deps));
      testMatch.same(
        resolved.map((r) => r?.entry?.file),
        [
          'src/billing/address.ts',
          'src/shipping/address.ts',
          'src/shipping/address.ts',
          'src/billing/address.ts',
          undefined,
        ],
      );
      // An entry point that exports none of them: told apart from both, never guessed.
      testMatch.like(resolved[4], { isUnclear: true });
      assert.equal(manifestRef.isSame(resolved[0], resolved[3]), true);
      assert.equal(manifestRef.isSame(resolved[0], resolved[1]), false);
    }
  });

  test('[cli-t988] doctor, gen, list and the baggage budget read the class the source means, not its namesake', () => {
    const dir = makePackage({
      'leyyo/namespace.ts': NAMESPACE,
      'billing/address.ts': `
import { Dto, Field, Fqn, Infer } from '@leyyo/core';
import { FQN } from '../leyyo/namespace';
@Infer() @Dto() @Fqn(FQN.sub('billing'))
export class Address { @Field('leyyo.core.PlainText<{ max: 5 }>') iban!: string; }
`,
      'shipping/address.ts': `
import { Dto, Field, Fqn, Infer } from '@leyyo/core';
import { FQN } from '../leyyo/namespace';
@Infer() @Dto() @Fqn(FQN.sub('shipping'))
export class Address { @Field('text') street!: string; }
`,
      'index.ts': "export { Address } from './shipping/address';\n",
      'dtos.ts': `
import { Dto, Field, Fqn, Infer } from '@leyyo/core';
import { Address } from './index';
import { FQN } from './leyyo/namespace';
@Infer() @Dto() @Fqn(FQN)
export class HolderDto { to!: Address; }
@Infer() @Dto() @Fqn(FQN)
export class ChildDto extends Address { a!: string; }
`,
      'variants.ts': `
import { variants } from '@leyyo/core';
import { Address } from './billing/address';
import { Address as Sent } from './index';
variants.define('kind', ['bill', 'ship'], { bill: Address, ship: Sent });
`,
    });
    const manifest = readManifest(dir);
    const { file, problems } = generateTypes(dir, []);
    const { types } = file;
    testMatch.same(problems, []);
    assert.equal(types['velo.app.HolderDto']?.fields?.['to']?.type, 'velo.app.shipping.Address');
    testMatch.same(types['velo.app.ChildDto']?.extends, ['velo.app.shipping.Address']);

    // A field typed with a class another package exports renamed.
    const app = makeWithKit(false, {
      'jobs.ts': `
import { Dto, Field, Fqn, Infer } from '@leyyo/core';
import { ShippingAddress } from '@acme/kit';
@Infer() @Dto() @Fqn('velo.app.SentDto')
export class SentDto { to!: ShippingAddress; }
`,
    });
    const sent = generateTypes(app, dependencyManifests(app));
    assert.equal(
      sent.file.types['velo.app.SentDto']?.fields?.['to']?.type,
      'velo.kit.shipping.Address',
    );

    // An undecorated override of a dependency's class: only the Job of `a` has the decorator. And
    // the direction of a driver: of the base the entry point exports.
    const jobs = {
      'package.json': JSON.stringify({
        name: '@acme/jobs',
        version: '1.0.0',
        main: 'dist/index.js',
      }),
      'src/a/job.ts': `
import { builtin, defineEndpoint, Input } from '@leyyo/core';
const runDef = builtin('velo.jobs.Run', () => defineEndpoint({ fqn: 'velo.jobs.Run', context: 'cron' }));
export class Job { @runDef.decorate() @Input('unknown') run(): unknown { return undefined; } }
export abstract class Base { static direction = 'inbound' as const; }
`,
      'src/b/job.ts': `
import { Injectable } from '@leyyo/core';
@Injectable()
export class Job { run(): unknown { return undefined; } }
export abstract class Base { static direction = 'outbound' as const; }
`,
      'src/index.ts':
        "export { Job } from './a/job';\nexport { Job as Idle, Base } from './b/job';\n",
    };
    const linked = testKit.tempFolder(jobs).path;
    const user = makePackage(
      {
        'jobs.ts': `
import { Fqn, Injectable } from '@leyyo/core';
import { Base, Idle, Job } from '@acme/jobs';
@Injectable() @Fqn('velo.app.Night')
export class Night extends Job { override run(): string { return ''; } }
@Injectable() @Fqn('velo.app.Quiet')
export class Quiet extends Idle { override run(): string { return ''; } }
export class QueueDriver extends Base { static create(): QueueDriver { return new QueueDriver(); } }
`,
      },
      { dependencies: { '@acme/jobs': '^1.0.0' } },
    );
    fs.mkdirSync(path.join(user, 'node_modules/@acme'), { recursive: true });
    fs.symlinkSync(linked, path.join(user, 'node_modules/@acme/jobs'));
    testMatch.same(Object.keys(generateTypes(user, dependencyManifests(user)).file.handlers), [
      'velo.app.Night.run',
    ]);
    assert.equal(entryAt(readManifest(user), 'jobs.ts', 'QueueDriver').direction, 'outbound');

    // The class decorators a class inherits come from its own parent.
    const usages = readManifest(
      makePackage({
        'a/base.ts': "import { Host } from '@acme/kit';\n@Host() export class Base {}\n",
        'b/base.ts': "import { Mark } from '@acme/kit';\n@Mark() export class Base {}\n",
        'jobs.ts': `
import { Tick } from '@acme/kit';
import { Base } from './a/base';
import { Base as Other } from './b/base';
export class Good extends Base { @Tick() run(): void {} }
export class Bad extends Other { @Tick() run(): void {} }
`,
      }),
    );
    const definition = (name: string, more: Partial<ManifestEntry>): ManifestEntry => ({
      kind: 'decorator',
      name,
      fqn: `velo.kit.${name}`,
      file: 'src/index.ts',
      line: 1,
      isExported: true,
      ...more,
    });
    const kit: Manifest = {
      version: 1,
      package: { name: '@acme/kit', version: '1.0.0' },
      fqnPrefix: 'velo.kit',
      entries: [
        definition('Host', { targets: ['class'] }),
        definition('Mark', { targets: ['class'] }),
        definition('Tick', { targets: ['method'], requiresClass: ['Host'] }),
      ],
      classes: {},
    };
    const missing = decoratorProblems(usages, [kit]).map((p) => p.message);
    assert.equal(missing.length, 1, missing.join('\n'));
    assert.match(missing[0] ?? '', /Bad/);

    // A listing says which one a class without a unique name is.
    const listed = listOf('dto', [manifest])?.rows.flat() ?? [];
    assert.ok(listed.includes('billing/address#Address'), listed.join(' '));
    assert.ok(listed.includes('shipping/address#Address'), listed.join(' '));

    // The bounded one fits, the unbounded one does not; the bare name is neither.
    const sizeOf = (type: string): number | undefined =>
      baggageCount.sizeOf(
        { name: 'at', type, initial: undefined, isOptional: false, isSecret: false },
        '@acme/app',
        'at',
        [manifest],
      ).bytes;
    assert.notEqual(sizeOf('billing/address#Address'), undefined);
    assert.equal(sizeOf('shipping/address#Address'), undefined);
    assert.equal(sizeOf('Address'), undefined);
  });

  test('[cli-t990] two classes that get one FQN are told with both files and how one gets its own: the area form, or a name', () => {
    const address = `
import { Dto, Field, Fqn } from '@leyyo/core';
import { FQN } from '../leyyo/namespace';
@Dto() @Fqn(FQN)
export class Address { @Field('text') a!: string; }
`;
    const files = {
      'leyyo/namespace.ts': NAMESPACE,
      'billing/address.ts': address,
      'back-office/address.ts': address,
    };
    const messagesOf = (dir: string): string[] =>
      crossProblems(readManifest(dir), []).map((p) => p.message);
    const [message = '', ...more] = messagesOf(makePackage(files));
    testMatch.same(more, []);
    for (const part of [
      'src/billing/address.ts:4',
      'src/back-office/address.ts:4',
      'have the same FQN velo.app.Address',
      '@Fqn(FQN) names a class by the namespace and its name alone',
      "FQN.sub('billing')",
      "FQN.of('BillingAddress')",
    ]) {
      assert.ok(message.includes(part), `${part}: ${message}`);
    }
    // A name written in both is told as such.
    const written = address.replace('(FQN)', "(FQN.of('Place'))");
    const [ofBoth = ''] = messagesOf(
      makePackage({ ...files, 'billing/address.ts': written, 'back-office/address.ts': written }),
    );
    assert.match(ofBoth, /Both are given the name Place: write FQN\.of\('BillingPlace'\)/);
    // What the message says is what helps.
    const fixed = {
      ...files,
      'billing/address.ts': address.replace('(FQN)', "(FQN.sub('billing'))"),
    };
    testMatch.same(messagesOf(makePackage(fixed)), []);
    const named = {
      ...files,
      'billing/address.ts': address.replace('(FQN)', "(FQN.of('BillingAddress'))"),
    };
    testMatch.same(messagesOf(makePackage(named)), []);
  });
});
