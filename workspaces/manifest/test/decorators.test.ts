import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { decoratorProblems, readManifest } from '@leyyo/cli-manifest';

/** A package with the given files under `src`. */
function makePackage(name: string, files: Readonly<Record<string, string>>): string {
  const sources = Object.entries(files).map(([file, content]): [string, string] => [
    `src/${file}`,
    content,
  ]);
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name, version: '1.0.0' }),
    ...Object.fromEntries(sources),
  }).path;
}

/** A library that defines decorators the way the core does. */
const LIBRARY = makePackage('@acme/lib', {
  'decorators.ts': `
const injectableDef = builtin('velo.lib.Injectable', () =>
  registry.$leyyo.defineSystem({ fqn: 'velo.lib.Injectable', targets: ['class'] }),
);
export const Injectable = injectableDef.factory(() => injectableDef.decorate());
const onReadyDef = builtin('velo.lib.OnReady', () =>
  registry.define({ fqn: 'velo.lib.OnReady', targets: ['method'], requiresClass: [injectableDef] }),
);
export const OnReady = onReadyDef.factory(() => onReadyDef.decorate());
const tagDef = registry.define({ fqn: 'velo.lib.Tag', targets: ['method', 'field'], repeat: 'multiple' });
export const Tag = tagDef.factory((label: string) => tagDef.decorate(label));
const hiddenDef = registry.define({ fqn: 'velo.lib.Hidden', targets: ['field'] });
export const Hidden = hiddenDef.factory(() => hiddenDef.decorate());
const shownDef = registry.define({ fqn: 'velo.lib.Shown', targets: ['field'] });
export const Shown = shownDef.factory(() => shownDef.decorate());
hiddenDef.conflicts(shownDef);
export const NotEmpty = defineValidator({ fqn: 'velo.lib.NotEmpty', message: 'x', check: () => undefined });
const TEXT_MODES = ['beforeValidate', 'response'] as const;
export const Squeeze = definePipe({ fqn: 'velo.lib.Squeeze', modes: TEXT_MODES, transform: (v: unknown) => v });
export const Shout = definePipe({ fqn: 'velo.lib.Shout', modes: ['response'], transform: (v: unknown) => v });
export const Stamp = definePipe({ fqn: 'velo.lib.Stamp', mode: 'response', transform: (v: unknown) => v });
`,
});

describe('decorators', () => {
  test('[cli-t279] reads definitions inside builtin, their requiresClass and conflicts', () => {
    const lib = readManifest(LIBRARY);
    const byName = Object.fromEntries(lib.entries.map((e) => [e.name, e]));
    testMatch.like(byName['Injectable'], {
      kind: 'decorator',
      fqn: 'velo.lib.Injectable',
      targets: ['class'],
      defVar: 'injectableDef',
    });
    testMatch.same(byName['OnReady']?.requiresClass, ['injectableDef']);
    testMatch.same(byName['Hidden']?.conflicts, ['shownDef']);
    assert.equal(byName['Tag']?.repeat, 'multiple');
  });

  test('[cli-t775] a pipe of several modes records them, also from a const of its file', () => {
    const lib = readManifest(LIBRARY);
    const byName = Object.fromEntries(lib.entries.map((e) => [e.name, e]));
    testMatch.same(byName['Squeeze']?.modes, ['beforeValidate', 'response']);
    testMatch.same(byName['Shout']?.modes, ['response']);
    const stamp = byName['Stamp'];
    assert.ok(stamp !== undefined);
    assert.equal(stamp.mode, 'response');
    assert.equal(stamp.modes, undefined);
  });

  test('[cli-t280] finds wrong targets, repeats, missing class decorators and conflicts', () => {
    const app = makePackage('@acme/app', {
      'service.ts': `
import { Hidden, Injectable, NotEmpty, OnReady, Shown, Tag } from '@acme/lib';
export class Plain {
  @OnReady() ready(): void {}
}
@Injectable()
export class Service {
  @OnReady() ready(): void {}
  @Tag('a') @Tag('b') tagged = 1;
  @NotEmpty() @NotEmpty() twice = '';
  @Hidden() @Shown() both = '';
  @Injectable() wrong = 1;
}
export class Child extends Service {
  @OnReady() again(): void {}
}
`,
    });
    const problems = decoratorProblems(readManifest(app), [readManifest(LIBRARY)]);
    testMatch.same(
      problems.map((p) => `${p.rule.replace('leyyo.core.decorator.', '')}: ${p.message}`).sort(),
      [
        'conflict: @Hidden conflicts with velo.lib.Shown on Service.both',
        'invalid-target: @Injectable on the field Service.wrong (line 12); it is for class',
        'repeated: @NotEmpty is used more than once on Service.twice',
        'requires-class: @OnReady on Plain.ready needs the class to carry velo.lib.Injectable',
      ].sort(),
    );
  });

  test('[cli-t281] usages of decorators no manifest defines and older manifests are left alone', () => {
    const app = makePackage('@acme/app', {
      'x.ts': "import { Other } from '@acme/other';\n@Other() export class X {}\n",
    });
    const manifest = readManifest(app);
    testMatch.same(manifest.usages, [
      {
        decorator: 'Other',
        from: '@acme/other',
        class: 'X',
        member: undefined,
        target: 'class',
        file: 'src/x.ts',
        line: 2,
      },
    ]);
    testMatch.same(decoratorProblems(manifest, [readManifest(LIBRARY)]), []);
    const { usages: _usages, ...older } = manifest;
    assert.equal(_usages?.length, 1);
    testMatch.same(decoratorProblems(older, []), []);
  });
});

describe('inheritance and hooks', () => {
  test('[cli-t282] requiresClass looks at the classes a class extends, unless one is unknown', () => {
    const app = makePackage('@acme/app', {
      'a.ts': `
import { Injectable, OnReady } from '@acme/lib';
@Injectable()
export class Base {}
export class Child extends Base {
  @OnReady() ready(): void {}
}
export class Plain {
  @Tag('x') x = 1;
}
export class Bad extends Plain {
  @OnReady() ready(): void {}
}
export class Other extends EntityApi(Product) {
  @OnReady() ready(): void {}
}
`,
    });
    const problems = decoratorProblems(readManifest(app), [readManifest(LIBRARY)]);
    testMatch.same(
      problems.map((p) => p.message),
      ['@OnReady on Bad.ready needs the class to carry velo.lib.Injectable'],
    );
  });
});

describe('hosts, endpoints and aliases', () => {
  test('[cli-t283] aliases take the targets and repeat of their original; hosts are for classes', () => {
    const lib = makePackage('@acme/http', {
      'route.ts': `
const routeDef = builtin('velo.http.Route', () => defineEndpoint({ fqn: 'velo.http.Route', context: 'http', repeat: 'multiple' }));
const getDef = builtin('velo.http.Get', () => routeDef.alias({ fqn: 'velo.http.Get', defaults: { method: 'GET' } }));
export const Get = getDef.factory((path = '') => getDef.decorate({ method: 'GET', path }));
const controllerDef = builtin('velo.http.Controller', () => defineHost({ fqn: 'velo.http.Controller', context: 'http' }));
export const Controller = controllerDef.factory(() => controllerDef.decorate());
`,
    });
    const manifest = readManifest(lib);
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    testMatch.like(byName['Get'], {
      fqn: 'velo.http.Get',
      targets: ['method'],
      repeat: 'multiple',
    });
    testMatch.like(byName['Controller'], { fqn: 'velo.http.Controller', targets: ['class'] });
    const app = makePackage('@acme/app', {
      'api.ts': `
import { Controller, Get } from '@acme/http';
@Controller()
export class Api {
  @Get('/a') @Get('/b') two(): void {}
  @Get() field = 1;
  @Controller() wrong(): void {}
}
`,
    });
    testMatch.same(
      decoratorProblems(readManifest(app), [manifest])
        .map((p) => p.message)
        .sort(),
      [
        '@Controller on the method Api.wrong (line 7); it is for class',
        '@Get on the field Api.field (line 6); it is for method',
      ],
    );
  });
});
