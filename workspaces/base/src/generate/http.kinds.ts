import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { basicKinds, findClass } from './basic.kinds.ts';
import { fieldLine, parseFields } from './fields.ts';
import {
  addTest,
  folderOf,
  fqnImport,
  needs,
  needsAtLeast,
  withFqn,
  type Kind,
  type KindInput,
} from './kind.ts';
import {
  baseWordsOf,
  camelOf,
  kebabOf,
  pascalOf,
  pluralOf,
  sentenceOf,
  withArticle,
} from './names.ts';

/** The routes `leyyo generate contract` knows, in this order. */
const ROUTES = ['list', 'one', 'create', 'update', 'remove'] as const;
type Route = (typeof ROUTES)[number];

const IMPORT = /import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+'([^']+)'/g;
const METHOD = /^ {2}(\w+)\((?:\w+: \w+)?\): (Promise<.+>) \{$/gm;

function draftContract(input: KindInput, words: readonly string[]): void {
  const pascal = pascalOf(words);
  const cls = `${pascal}Api`;
  const file = path.join(folderOf(input), `${kebabOf(words)}.api.ts`);
  const routes = (input.options['routes'] ?? ROUTES.join(','))
    .split(',')
    .map((r) => r.trim()) as Route[];
  const unknown = routes.filter((r) => !ROUTES.includes(r));
  if (unknown.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.generate.unknown-route',
      `Unknown routes ${unknown.join(', ')}; any of: ${ROUTES.join(', ')}`,
      {
        routes: unknown,
        hint: '--routes picks which of the standard CRUD routes the contract gets; other names are not known.',
        fix: `List some of them, comma-separated: --routes ${ROUTES.join(',')}.`,
      },
    );
  }
  const has = (...names: Route[]): boolean => names.some((n) => routes.includes(n));
  const fields = input.options['fields'] ?? 'name:text';
  const dto = `${pascal}Dto`;
  let dtoFile: string;
  try {
    dtoFile = findClass(input, dto);
  } catch {
    basicKinds['dto']?.run({
      ...input,
      name: pascal,
      options: { ...input.options, fields: `id:text,${fields}` },
    });
    dtoFile = findClass(input, dto);
  }
  const id = `${camelOf(words)}Id`;
  const idPath = `'/:${id}'`;
  const resourcePath =
    input.options['path'] ?? `/${kebabOf([...words.slice(0, -1), pluralOf(words.at(-1) ?? '')])}`;
  const inputs: string[] = [];
  const http = new Set(['HttpApi', 'contract']);
  // A contract is named by its FQN (cli-33): remotes, records and lists find it by it.
  input.workspace.fqnPrefix(input.draft);
  const core = new Set(['Fqn', 'Input']);
  if (has('one', 'update', 'remove')) {
    http.add('Path');
    core.add('Field');
    inputs.push(
      `/** The id of ${withArticle(words.join(' '))} in the path. */`,
      '@Fqn(FQN)',
      `export class ${pascal}IdDto {`,
      '  @Path()',
      `  @Field('leyyo.core.PlainText')`,
      `  ${id}!: string;`,
      '}',
      '',
    );
  }
  if (has('create', 'update')) {
    core.add('Field');
    inputs.push(
      `/** The fields of a new ${words.join(' ')}. */`,
      '@Fqn(FQN)',
      `export class New${pascal}Dto {`,
      ...parseFields(fields).map((f) => fieldLine(f)),
      '}',
      '',
    );
  }
  if (has('update')) {
    // A partial update, as NestJS's resource generator writes it (`PATCH`, `PartialType`): the
    // fields left out stay as they are (nvl-1029).
    core.add('PartialType');
    inputs.push(
      `/** The fields of ${withArticle(words.join(' '))} to change, and its id. */`,
      '@Fqn(FQN)',
      `export class ${pascal}PatchDto extends PartialType(New${pascal}Dto) {`,
      '  @Path()',
      `  @Field('leyyo.core.PlainText')`,
      `  ${id}!: string;`,
      '}',
      '',
    );
  }
  if (has('list')) {
    http.add('PageQuery');
    inputs.push(
      `/** The search of the ${pluralOf(words.join(' '))}: paging and filters. */`,
      '@Fqn(FQN)',
      `export class ${pascal}Query extends PageQuery {}`,
      '',
    );
  }
  const methods: string[] = [];
  const route = (
    doc: string,
    verb: string,
    at: string,
    inputDto: string,
    output: string | undefined,
    name: string,
    result: string,
  ): void => {
    http.add(verb);
    if (output !== undefined) {
      core.add('Output');
    }
    methods.push(
      `  /** ${doc} */`,
      `  @${verb}(${at})`,
      `  @Input(${inputDto})`,
      ...(output === undefined ? [] : [`  @Output(${output})`]),
      `  ${name}(input: ${inputDto}): Promise<${result}> {`,
      '    return contract(input);',
      '  }',
      '',
    );
  };
  const noun = words.join(' ');
  if (has('list')) {
    http.add('HttpList');
    route(
      `The ${pluralOf(noun)}, a page of them.`,
      'Get',
      '',
      `${pascal}Query`,
      `HttpList.type(${dto})`,
      'list',
      `HttpList<${dto}>`,
    );
  }
  if (has('one')) {
    route(`One ${noun}.`, 'Get', idPath, `${pascal}IdDto`, dto, 'one', dto);
  }
  if (has('create')) {
    route(`Adds ${withArticle(noun)}.`, 'Post', '', `New${pascal}Dto`, dto, 'create', dto);
  }
  if (has('update')) {
    route(
      `Changes ${withArticle(noun)}.`,
      'Patch',
      idPath,
      `${pascal}PatchDto`,
      dto,
      'update',
      dto,
    );
  }
  if (has('remove')) {
    route(
      `Removes ${withArticle(noun)}.`,
      'Delete',
      idPath,
      `${pascal}IdDto`,
      undefined,
      'remove',
      'void',
    );
  }
  methods.pop();
  const sorted = (names: Set<string>): string =>
    [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })).join(', ');
  input.draft.create(
    file,
    [
      `import { ${sorted(core)} } from '@leyyo/core';`,
      `import { ${sorted(http)} } from '@leyyo/common-http';`,
      fqnImport(input, file),
      `import { ${dto} } from '${input.workspace.specifier(file, dtoFile)}';`,
      '',
      ...inputs,
      `/** The HTTP API of the ${pluralOf(noun)}: \`${resourcePath}\`. */`,
      `@HttpApi('${resourcePath}')`,
      '@Fqn(FQN)',
      `export class ${cls} {`,
      ...methods,
      '}',
      '',
    ].join('\n'),
  );
  needs(input, '@leyyo/common-http');
  const exported = [
    ...(has('one', 'update', 'remove') ? [`${pascal}IdDto`] : []),
    ...(has('create', 'update') ? [`New${pascal}Dto`] : []),
    ...(has('update') ? [`${pascal}PatchDto`] : []),
    ...(has('list') ? [`${pascal}Query`] : []),
    cls,
  ];
  input.workspace.addExport(input.draft, file, exported.sort());
  addTest(
    input,
    file,
    cls,
    [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
    [['is a contract', [`assert.equal(stereotypes.of(${cls})?.kind, 'contract');`]]],
  );
}

/** The methods of a contract file: name and return type, e.g. `one` → `Promise<OrderDto>`. */
function methodsOf(content: string): (readonly [string, string])[] {
  return [...content.matchAll(METHOD)].map((m) => [m[1] ?? '', m[2] ?? ''] as const);
}

/**
 * Where the names a file uses come from: its imports (relative ones resolved to absolute
 * paths) and its own exported classes.
 */
function originsOf(file: string, content: string): Map<string, string> {
  const origins = new Map<string, string>();
  for (const [, names = '', from = ''] of content.matchAll(IMPORT)) {
    const source = from.startsWith('.') ? path.resolve(path.dirname(file), from) : from;
    for (const name of names.split(',').map((n) => n.replace(/^type\s+/, '').trim())) {
      if (name !== '') {
        origins.set(name, source);
      }
    }
  }
  for (const [, name = ''] of content.matchAll(/export class (\w+)/g)) {
    origins.set(name, file);
  }
  return origins;
}

/** The contract of a resource and its file. */
function contractOf(input: KindInput, words: readonly string[]): { cls: string; file: string } {
  const cls = `${pascalOf(words)}Api`;
  return { cls, file: findClass(input, cls) };
}

/** A contract: `leyyo generate contract Order --routes list,one --fields name:text`. */
const contract: Kind = {
  description:
    'An HTTP contract (@HttpApi) with its input DTOs: [--routes list,one,create,update,remove] [--fields name:text] [--path /orders] [--dir x]',
  /**
   *
   */
  run: (input) => {
    draftContract(input, baseWordsOf(input.name, 'api'));
  },
};

/** A controller of a contract, or one with its own path: `leyyo generate controller Order`. */
const controller: Kind = {
  description:
    'A controller (@Controller) that serves the contract <Name>Api, or has its own --path; --public opens its routes to everyone (@Public)',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'controller');
    const pascal = pascalOf(words);
    const cls = `${pascal}Controller`;
    const file = path.join(folderOf(input), `${kebabOf(words)}.controller.ts`);
    const ownPath = input.options['path'];
    const isPublic = input.options['public'] === 'true';
    const publicImport = isPublic ? [`import { Public } from '@leyyo/security';`] : [];
    const publicLine = isPublic ? ['@Public()'] : [];
    // The note of the command is gone once it ends; this line stays in the file until someone
    // decides (nvl-t513).
    const todoLine = isPublic
      ? []
      : ['// TODO(leyyo): say who may call these routes: @Public() or a security rule'];
    let content: string;
    if (ownPath !== undefined) {
      content = withFqn(input, file, [
        ...publicImport,
        `import { Controller } from '@leyyo/server';`,
        '',
        ...todoLine,
        `/** The endpoints of \`${ownPath}\`. */`,
        `@Controller({ path: '${ownPath}' })`,
        ...publicLine,
        `export class ${cls} {}`,
        '',
      ]).join('\n');
    } else {
      const api = contractOf(input, words);
      const source = input.draft.read(api.file) ?? '';
      const origins = originsOf(api.file, source);
      const typeImports = new Map<string, Set<string>>();
      const methods = methodsOf(source);
      const prefix = input.workspace.fqnPrefix(input.draft);
      for (const [, result] of methods) {
        for (const [name = ''] of result.matchAll(/\b[A-Z]\w*/g)) {
          const origin = origins.get(name);
          if (name !== 'Promise' && origin !== undefined) {
            const spec = path.isAbsolute(origin) ? input.workspace.specifier(file, origin) : origin;
            typeImports.set(spec, (typeImports.get(spec) ?? new Set()).add(name));
          }
        }
      }
      const imports = [...typeImports]
        .sort(([a], [b]) =>
          a.startsWith('.') === b.startsWith('.')
            ? a.localeCompare(b, 'en')
            : a.startsWith('.')
              ? 1
              : -1,
        )
        .map(([spec, names]) => `import type { ${[...names].sort().join(', ')} } from '${spec}';`);
      content = withFqn(input, file, [
        `import { DeveloperError } from '@leyyo/core';`,
        ...publicImport,
        `import { Controller } from '@leyyo/server';`,
        ...imports.filter((i) => !i.includes("from '.")),
        `import { ${api.cls} } from '${input.workspace.specifier(file, api.file)}';`,
        ...imports.filter((i) => i.includes("from '.")),
        '',
        ...todoLine,
        `/** Serves \`${api.cls}\`. */`,
        '@Controller()',
        ...publicLine,
        `export class ${cls} extends ${api.cls} {`,
        methods
          .map(([name, result]) =>
            [
              `  /** \`${name}\` of \`${api.cls}\`. */`,
              `  override ${name}(): ${result} {`,
              '    return Promise.reject(',
              `      new DeveloperError('${prefix}.${kebabOf(words)}.not-implemented', '${cls}.${name} is not written yet'),`,
              '    );',
              '  }',
            ].join('\n'),
          )
          .join('\n\n'),
        '}',
        '',
      ]).join('\n');
    }
    input.draft.create(file, content);
    needs(input, '@leyyo/server');
    if (isPublic) {
      needs(input, '@leyyo/security');
    } else {
      input.notes.push(
        `the routes of ${cls} are closed in production until something says who may call them: a security middleware for the app (pipeline.use(registry.get(Authenticate)), the usual default), one on the class, or @Public() for routes open to everyone (--public)`,
      );
    }
    input.workspace.addExport(input.draft, file, [cls]);
    if (!input.workspace.isPublished && !input.workspace.addEntryImport(input.draft, file)) {
      input.notes.push(
        `import ${path.relative(input.workspace.dir, file)} where the application starts; a controller whose module is not imported is never served`,
      );
    }
    addTest(
      input,
      file,
      cls,
      [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
      [['is a controller', [`assert.equal(stereotypes.of(${cls})?.kind, 'controller');`]]],
    );
  },
};

/** The first `@leyyo/http` that exports `remoteContract`, which a generated remote extends. */
const REMOTE_CONTRACT_SINCE = '2.0.66';

/**
 * A remote of a contract with its config section: `leyyo generate remote Order`. It extends
 * `remoteContract.of(<Name>Api)`, so its callers write the format inputs of the contract
 * (`Email`, `Uuid` of `@leyyo/rule-types`) as plain values; a brand of the project (`OrderId`)
 * is still asked for (the user, 2026-12-23). Its body stays empty: a route written again to decorate it goes
 * into a class between the two (`class OrderCalls extends OrderApi`, then
 * `remoteContract.of(OrderCalls)`), since TypeScript refuses a method over the mapped members of
 * `remoteContract.of(...)` (TS2425).
 */
const remote: Kind = {
  description:
    'A remote (@Remote) of the contract <Name>Api with its config section <Name>RemoteConfig: [--timeout 5000]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'remote');
    const pascal = pascalOf(words);
    const cls = `${pascal}Remote`;
    const file = path.join(folderOf(input), `${kebabOf(words)}.remote.ts`);
    const api = contractOf(input, words);
    const configName = `${pascal}RemoteConfig`;
    let configFile: string;
    try {
      configFile = findClass(input, configName);
    } catch {
      basicKinds['config']?.run({
        ...input,
        name: configName,
        options: { fields: 'baseUrl:text', url: 'baseUrl', doc: `Where ${cls} sends its calls.` },
      });
      configFile = findClass(input, configName);
    }
    const timeout = input.options['timeout'] ?? '5000';
    input.draft.create(
      file,
      withFqn(input, file, [
        `import { config } from '@leyyo/core';`,
        `import { Remote, remoteContract } from '@leyyo/http';`,
        `import { ${configName} } from '${input.workspace.specifier(file, configFile)}';`,
        `import { ${api.cls} } from '${input.workspace.specifier(file, api.file)}';`,
        '',
        `/** Calls \`${api.cls}\` of the ${sentenceOf(words).toLowerCase()} service. */`,
        `@Remote({ baseUrl: () => config.get(${configName}).baseUrl, timeoutMs: ${timeout} })`,
        `export class ${cls} extends remoteContract.of(${api.cls}) {}`,
        '',
      ]).join('\n'),
    );
    needsAtLeast(input, '@leyyo/http', REMOTE_CONTRACT_SINCE);
    input.workspace.addExport(input.draft, file, [cls]);
    addTest(
      input,
      file,
      cls,
      [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
      [['is a remote', [`assert.equal(stereotypes.of(${cls})?.kind, 'remote');`]]],
    );
  },
};

/** A resource: the contract with its DTOs, its controller and its remote at once. */
const resource: Kind = {
  description:
    'A resource: the contract <Name>Api with its DTOs, <Name>Controller and <Name>Remote at once (the flags of contract; --no-remote, --no-controller, --public)',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'api');
    const named = { ...input, name: pascalOf(words) };
    contract.run(named);
    if (input.options['no-controller'] !== 'true') {
      controller.run({ ...named, options: { ...input.options, path: undefined } });
    }
    if (input.options['no-remote'] !== 'true') {
      remote.run(named);
    }
  },
};

/** The kinds of HTTP: contracts, controllers, remotes and resources. */
export const httpKinds: Readonly<Record<string, Kind>> = { contract, controller, remote, resource };
