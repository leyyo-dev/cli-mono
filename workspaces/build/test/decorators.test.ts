import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decoratorProblems,
  manifestProblems,
  openApiOf,
  readManifest,
  type Manifest,
} from '@leyyo/build';

/** A package with the given files under `src`. */
function makePackage(name: string, files: Readonly<Record<string, string>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-dec-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'src', file)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', file), content);
  }
  return dir;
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
  it('[4.1.1] reads definitions inside builtin, their requiresClass and conflicts', () => {
    const lib = readManifest(LIBRARY);
    const byName = Object.fromEntries(lib.entries.map((e) => [e.name, e]));
    expect(byName['Injectable']).toMatchObject({
      kind: 'decorator',
      fqn: 'acme.lib.Injectable',
      targets: ['class'],
      defVar: 'injectableDef',
    });
    expect(byName['OnReady']?.requiresClass).toEqual(['injectableDef']);
    expect(byName['Hidden']?.conflicts).toEqual(['shownDef']);
    expect(byName['Tag']?.repeat).toBe('multiple');
  });

  it('[4.1.2] finds wrong targets, repeats, missing class decorators and conflicts', () => {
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
    expect(
      problems.map((p) => `${p.rule.replace('leyyo.core.decorator.', '')}: ${p.message}`).sort(),
    ).toEqual(
      [
        'conflict: @Hidden conflicts with acme.lib.Shown on Service.both',
        'invalid-target: @Injectable on the field Service.wrong (line 12); it is for class',
        'repeated: @NotEmpty is used more than once on Service.twice',
        'requires-class: @OnReady on Plain.ready needs the class to carry acme.lib.Injectable',
      ].sort(),
    );
  });

  it('[4.1.3] usages of decorators no manifest defines and older manifests are left alone', () => {
    const app = makePackage('@acme/app', {
      'x.ts': "import { Other } from '@acme/other';\n@Other() export class X {}\n",
    });
    const manifest = readManifest(app);
    expect(manifest.usages).toEqual([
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
    expect(decoratorProblems(manifest, [readManifest(LIBRARY)])).toEqual([]);
    const { usages: _usages, ...older } = manifest;
    expect(_usages).toHaveLength(1);
    expect(decoratorProblems(older, [])).toEqual([]);
  });
});

describe('[4.2] inheritance and hooks', () => {
  it('[4.2.1] requiresClass looks at the classes a class extends, unless one is unknown', () => {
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
    expect(problems.map((p) => p.message)).toEqual([
      '@OnReady on Bad.ready needs the class to carry acme.lib.Injectable',
    ]);
  });

  it('[4.2.2] an import() of a hook that nothing waits for is a problem', () => {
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
    expect(manifest.hookImports?.map((h) => `${h.member}:${String(h.line)}`)).toEqual([
      'd:7',
      'e:8',
    ]);
    expect(
      manifestProblems(app, manifest)
        .filter((p) => p.rule === 'lifecycle.defer')
        .map((p) => p.message),
    ).toEqual([
      'import() in the hook Loader.d (line 7) is neither awaited nor in lifecycle.defer(...); the start does not see it fail',
      'import() in the hook Loader.e (line 8) is neither awaited nor in lifecycle.defer(...); the start does not see it fail',
    ]);
  });
});

describe('[4.3] hosts, endpoints and aliases', () => {
  it('[4.3.1] aliases take the targets and repeat of their original; hosts are for classes', () => {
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
    expect(byName['Get']).toMatchObject({
      fqn: 'acme.http.Get',
      targets: ['method'],
      repeat: 'multiple',
    });
    expect(byName['Controller']).toMatchObject({ fqn: 'acme.http.Controller', targets: ['class'] });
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
    expect(
      decoratorProblems(readManifest(app), [manifest])
        .map((p) => p.message)
        .sort(),
    ).toEqual([
      '@Controller on the method Api.wrong (line 7); it is for class',
      '@Get on the field Api.field (line 6); it is for method',
    ]);
  });
});

describe('[5.1] openapi', () => {
  it('[5.1.1] paths, parameters, bodies, answers and errors of the contracts', () => {
    const app = makePackage('@acme/orders', {
      'order.api.ts': `
export class OrderDto { @Field('integer') id!: number; @Field('text[]') tags!: string[]; @Field('ItemDto') item?: ItemDto; }
export class ItemDto { @Field('text') name!: string; }
export class OrderIdDto { @Path() @Field('integer') orderId!: number; @Header('Accept-Language') @Field('text | undefined') language?: string; }
export class NewOrderDto { @Field('text') title!: string; @Field('integer') size = 1; @Query() @Field('boolean | undefined') dry?: boolean; }
@ErrorDef({ fqn: 'acme.orders.OrderLockedError', message: 'Order {{orderId}} is locked' })
export class OrderLockedError extends ConflictError {}
@HttpApi('/orders')
export class OrderApi {
  @Get('/:orderId') @Input(OrderIdDto) @Output(OrderDto) @Throws(OrderLockedError, Unknown)
  one(input: OrderIdDto): Promise<OrderDto> { return contract(input); }
  @Get() @Output(HttpList.type(OrderDto))
  list(): Promise<HttpList<OrderDto>> { return contract(); }
  @Post() @Input(NewOrderDto) @Output(OrderDto)
  create(input: NewOrderDto): Promise<OrderDto> { return contract(input); }
  @Delete('/:orderId') @Input(OrderIdDto)
  remove(input: OrderIdDto): Promise<void> { return contract(input); }
}
`,
    });
    const core: Manifest = {
      version: 1,
      package: { name: '@leyyo/core', version: '4.1.50' },
      fqnPrefix: undefined,
      entries: [
        {
          kind: 'error',
          name: 'ConflictError',
          fqn: 'leyyo.core.ConflictError',
          file: 'src/e.ts',
          line: 1,
          isExported: true,
          status: 409,
        },
      ],
      classes: {},
    };
    const doc = openApiOf([readManifest(app), core], {
      title: '@acme/orders',
      version: '1.0.0',
    }) as {
      info: unknown;
      paths: Record<string, Record<string, Record<string, unknown>>>;
      components: { schemas: Record<string, unknown> };
    };
    expect(doc.info).toEqual({ title: '@acme/orders', version: '1.0.0' });
    expect(Object.keys(doc.paths)).toEqual(['/orders/{orderId}', '/orders']);
    const one = doc.paths['/orders/{orderId}']?.['get'];
    expect(one?.['parameters']).toEqual([
      { name: 'orderId', in: 'path', required: true, schema: { type: 'integer' } },
      { name: 'Accept-Language', in: 'header', required: false, schema: { type: 'string' } },
    ]);
    expect(Object.keys(one?.['responses'] as object)).toEqual(['200', '409', '500']);
    const create = doc.paths['/orders']?.['post'];
    expect(create?.['requestBody']).toEqual({
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: { title: { type: 'string' }, size: { type: 'integer' } },
            required: ['title'],
          },
        },
      },
    });
    expect(Object.keys(create?.['responses'] as object)).toEqual(['201']);
    expect(
      Object.keys(doc.paths['/orders/{orderId}']?.['delete']?.['responses'] as object),
    ).toEqual(['204']);
    expect(Object.keys(doc.components.schemas).sort()).toEqual(['Error', 'ItemDto', 'OrderDto']);
    expect(doc.components.schemas['OrderDto']).toEqual({
      type: 'object',
      properties: {
        id: { type: 'integer' },
        tags: { type: 'array', items: { type: 'string' } },
        item: { $ref: '#/components/schemas/ItemDto' },
      },
      required: ['id', 'tags'],
    });
  });
});
