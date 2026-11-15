import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { decoratorProblems, manifestProblems, readManifest } from '@leyyo/cli-manifest';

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
const injectableDef = builtin('acme.lib.Injectable', () =>
  registry.$leyyo.defineSystem({ fqn: 'acme.lib.Injectable', targets: ['class'] }),
);
export const Injectable = injectableDef.factory(() => injectableDef.decorate());
const onReadyDef = builtin('acme.lib.OnReady', () =>
  registry.define({ fqn: 'acme.lib.OnReady', targets: ['method'], requiresClass: [injectableDef] }),
);
export const OnReady = onReadyDef.factory(() => onReadyDef.decorate());
const tagDef = registry.define({ fqn: 'acme.lib.Tag', targets: ['method', 'field'], repeat: 'multiple' });
export const Tag = tagDef.factory((label: string) => tagDef.decorate(label));
const hiddenDef = registry.define({ fqn: 'acme.lib.Hidden', targets: ['field'] });
export const Hidden = hiddenDef.factory(() => hiddenDef.decorate());
const shownDef = registry.define({ fqn: 'acme.lib.Shown', targets: ['field'] });
export const Shown = shownDef.factory(() => shownDef.decorate());
hiddenDef.conflicts(shownDef);
export const NotEmpty = defineValidator({ fqn: 'acme.lib.NotEmpty', message: 'x', check: () => undefined });
`,
});

describe('[4.1] decorators', () => {
  test('[4.1.1] reads definitions inside builtin, their requiresClass and conflicts', () => {
    const lib = readManifest(LIBRARY);
    const byName = Object.fromEntries(lib.entries.map((e) => [e.name, e]));
    testMatch.like(byName['Injectable'], {
      kind: 'decorator',
      fqn: 'acme.lib.Injectable',
      targets: ['class'],
      defVar: 'injectableDef',
    });
    testMatch.same(byName['OnReady']?.requiresClass, ['injectableDef']);
    testMatch.same(byName['Hidden']?.conflicts, ['shownDef']);
    assert.equal(byName['Tag']?.repeat, 'multiple');
  });

  test('[4.1.2] finds wrong targets, repeats, missing class decorators and conflicts', () => {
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
        'conflict: @Hidden conflicts with acme.lib.Shown on Service.both',
        'invalid-target: @Injectable on the field Service.wrong (line 12); it is for class',
        'repeated: @NotEmpty is used more than once on Service.twice',
        'requires-class: @OnReady on Plain.ready needs the class to carry acme.lib.Injectable',
      ].sort(),
    );
  });

  test('[4.1.3] usages of decorators no manifest defines and older manifests are left alone', () => {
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

describe('[4.2] inheritance and hooks', () => {
  test('[4.2.1] requiresClass looks at the classes a class extends, unless one is unknown', () => {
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
      ['@OnReady on Bad.ready needs the class to carry acme.lib.Injectable'],
    );
  });

  test('[4.2.2] an import() of a hook that nothing waits for is a problem', () => {
    const app = makePackage('@acme/app', {
      'service.ts': `
@Injectable()
export class Loader {
  @OnBootstrap() async a(): Promise<void> { await import('./x.ts'); }
  @OnReady() b(): Promise<unknown> { return import('./x.ts'); }
  @OnReady() c(): void { void lifecycle.defer(() => import('./x.ts')); }
  @OnReady() d(): void { void import('./x.ts').then(() => undefined); }
  @OnShutdown() e(): void { import('./y.ts'); }
  later(): void { void import('./z.ts'); }
}
`,
    });
    const manifest = readManifest(app);
    testMatch.same(
      manifest.hookImports?.map((h) => `${h.member}:${String(h.line)}`),
      ['d:7', 'e:8'],
    );
    testMatch.same(
      manifestProblems(app, manifest)
        .filter((p) => p.rule === 'lifecycle.defer')
        .map((p) => p.message),
      [
        'import() in the hook Loader.d (line 7) is neither awaited nor in lifecycle.defer(...); the start does not see it fail',
        'import() in the hook Loader.e (line 8) is neither awaited nor in lifecycle.defer(...); the start does not see it fail',
      ],
    );
  });
});

describe('[4.3] hosts, endpoints and aliases', () => {
  test('[4.3.1] aliases take the targets and repeat of their original; hosts are for classes', () => {
    const lib = makePackage('@acme/http', {
      'route.ts': `
const routeDef = builtin('acme.http.Route', () => defineEndpoint({ fqn: 'acme.http.Route', context: 'http', repeat: 'multiple' }));
const getDef = builtin('acme.http.Get', () => routeDef.alias({ fqn: 'acme.http.Get', defaults: { method: 'GET' } }));
export const Get = getDef.factory((path = '') => getDef.decorate({ method: 'GET', path }));
const controllerDef = builtin('acme.http.Controller', () => defineHost({ fqn: 'acme.http.Controller', context: 'http' }));
export const Controller = controllerDef.factory(() => controllerDef.decorate());
`,
    });
    const manifest = readManifest(lib);
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    testMatch.like(byName['Get'], {
      fqn: 'acme.http.Get',
      targets: ['method'],
      repeat: 'multiple',
    });
    testMatch.like(byName['Controller'], { fqn: 'acme.http.Controller', targets: ['class'] });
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
