import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import ts from 'typescript';
import { testKit } from '@leyyo/test';
import { defaultFqnPrefix, generate } from '@leyyo/cli';
import {
  editorEntries,
  LEYYO_DIAGNOSTIC_CODE,
  pluginOf,
  type FqnEngine,
  type PluginOptions,
} from '@leyyo/cli-ts';

/** The engine of "add FQN" on `@leyyo/cli`, as the plugin loads it. */
const engine: FqnEngine = {
  defaultPrefix: (name) => defaultFqnPrefix(name),
  fqnFiles: (dir, prefix) => generate(dir, 'fqn', prefix, { isDryRun: true }).files,
};

const PACKAGE = JSON.stringify({ name: '@velo/orders', type: 'module' });
const FQN_FILE =
  "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.orders');\n";

/** A language service over the TypeScript files of `root`, with the plugin on top. */
interface Service {
  readonly root: string;
  readonly ls: ts.LanguageService;
  readonly logs: string[];
  /** The absolute path of a file of the project. */
  file(name: string): string;
  /** The offset of the first `|` in the file as written (the marker is not in the file). */
  at(name: string, text: string): number;
}

function serviceOf(
  files: Readonly<Record<string, string>>,
  options: PluginOptions = { engine: () => engine },
): Service {
  const root = testKit.tempFolder({ 'package.json': PACKAGE, ...files }).path;
  const names = Object.keys(files)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(root, f));
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => names,
    getScriptVersion: () => '1',
    getScriptSnapshot: (f) =>
      fs.existsSync(f) ? ts.ScriptSnapshot.fromString(fs.readFileSync(f, 'utf8')) : undefined,
    getCurrentDirectory: () => root,
    getCompilationSettings: () => ({
      module: ts.ModuleKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      allowImportingTsExtensions: true,
      noEmit: true,
      types: [],
    }),
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => fs.existsSync(f),
    readFile: (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined),
    readDirectory: (...args) => ts.sys.readDirectory(...args),
    directoryExists: (...args) => ts.sys.directoryExists(...args),
    getDirectories: (...args) => ts.sys.getDirectories(...args),
  };
  const logs: string[] = [];
  const ls = pluginOf(
    ts,
    {
      languageService: ts.createLanguageService(host),
      project: {
        getCurrentDirectory: () => root,
        projectService: { logger: { info: (m: string) => logs.push(m) } },
      },
    },
    options,
  );
  return {
    root,
    ls,
    logs,
    file: (name) => path.join(root, name),
    at: (name, text) => (files[name] ?? '').indexOf(text),
  };
}

/** The diagnostics of the plugin in a file: `rule: message`. */
function leyyoDiagnostics(service: Service, name: string): ts.Diagnostic[] {
  return service.ls
    .getSemanticDiagnostics(service.file(name))
    .filter((d) => d.code === LEYYO_DIAGNOSTIC_CODE);
}

const textOf = (d: ts.Diagnostic): string => ts.flattenDiagnosticMessageText(d.messageText, '\n');

/** Applies the text changes of a fix to the text of one file. */
function apply(text: string, changes: readonly ts.TextChange[]): string {
  return [...changes]
    .sort((a, b) => b.span.start - a.span.start)
    .reduce(
      (t, c) => t.slice(0, c.span.start) + c.newText + t.slice(c.span.start + c.span.length),
      text,
    );
}

describe('FQNs', () => {
  test('[cli-t364] FQN.of completes the name it is given to', () => {
    const config = [
      "import { Config } from '@leyyo/core';",
      "import { FQN } from '../namespace.ts';",
      "@Config(FQN.of('Ord'), { prefix: 'ORDERS' })",
      'export class OrdersConfig {}',
      '',
    ].join('\n');
    const status = [
      "import { defineEnum } from '@leyyo/core';",
      "import { FQN } from './namespace.ts';",
      "export enum OrderStatus { Placed = 'placed' }",
      "defineEnum(OrderStatus, FQN.of(''));",
      "export const reportUnit = defineUnit(FQN.of(''), { entries: {} });",
      '',
    ].join('\n');
    const service = serviceOf({
      'src/namespace.ts': FQN_FILE,
      'src/config/orders.config.ts': config,
      'src/order-status.ts': status,
    });
    const atConfig = service.at('src/config/orders.config.ts', "Ord'") + 3;
    const first = service.ls.getCompletionsAtPosition(
      service.file('src/config/orders.config.ts'),
      atConfig,
      undefined,
    );
    assert.equal(first?.entries[0]?.name, 'OrdersConfig');
    assert.deepEqual(first.entries[0].replacementSpan, { start: atConfig - 3, length: 3 });
    const atEnum = service.at('src/order-status.ts', "''") + 1;
    const enumNames = service.ls
      .getCompletionsAtPosition(service.file('src/order-status.ts'), atEnum, undefined)
      ?.entries.map((e) => e.name);
    assert.equal(enumNames?.[0], 'OrderStatus');
    const atUnit = status.lastIndexOf("''") + 1;
    const unitNames = service.ls
      .getCompletionsAtPosition(service.file('src/order-status.ts'), atUnit, undefined)
      ?.entries.map((e) => e.name);
    assert.equal(unitNames?.[0], 'ReportUnit');
    // Outside an FQN nothing is added.
    const plain = service.ls.getCompletionsAtPosition(
      service.file('src/order-status.ts'),
      atEnum - 20,
      undefined,
    );
    assert.equal(plain?.entries.some((e) => e.sortText === '0') ?? false, false);
  });

  test("[cli-t815] FQN.of('…') of a token completes the type it is a key of, then the constant", () => {
    const tokens = [
      "import { token } from '@leyyo/core';",
      "import { FQN } from './namespace.ts';",
      'export interface PriceList { priceOf(id: string): number }',
      "export const PRICE_LIST = token<PriceList>(FQN.of(''));",
      '',
    ].join('\n');
    const service = serviceOf({ 'src/namespace.ts': FQN_FILE, 'src/price-list.ts': tokens });
    const at = service.at('src/price-list.ts', "''") + 1;
    const names = service.ls
      .getCompletionsAtPosition(service.file('src/price-list.ts'), at, undefined)
      ?.entries.filter((e) => e.sortText === '0')
      .map((e) => e.name);
    assert.deepEqual(names, ['PriceList', 'PRICE_LIST']);
  });

  test("[cli-t365] @Fqn('…') completes the prefix of defineNamespace and the class name", () => {
    const dto = [
      "import { Dto, Fqn } from '@leyyo/core';",
      "@Fqn('velo')",
      '@Dto()',
      'export class OrderDto {}',
      '',
    ].join('\n');
    const service = serviceOf({ 'src/namespace.ts': FQN_FILE, 'src/order.dto.ts': dto });
    const at = service.at('src/order.dto.ts', "velo'") + 4;
    const completions = service.ls.getCompletionsAtPosition(
      service.file('src/order.dto.ts'),
      at,
      undefined,
    );
    assert.equal(completions?.entries[0]?.name, 'velo.orders.OrderDto');
    assert.deepEqual(completions.entries[0].replacementSpan, { start: at - 4, length: 4 });
  });

  test('[cli-t366] an FQN of a class decorator ending with another name, with the fix', () => {
    const error = [
      "import { ConflictError, ErrorDef } from '@leyyo/core';",
      "import { FQN } from '../namespace.ts';",
      "@ErrorDef(FQN.of('OutOfStock'), { message: 'Out of stock' })",
      'export class OutOfStockError extends ConflictError {}',
      "@Fqn('velo.orders.Line')",
      'export class LineDto {}',
      '// A use, not a definition: never checked.',
      "export const fail = (): string => FQN.of('Other');",
      '',
    ].join('\n');
    const service = serviceOf({
      'src/namespace.ts': FQN_FILE,
      'src/errors/out-of-stock.error.ts': error,
    });
    const file = service.file('src/errors/out-of-stock.error.ts');
    const found = leyyoDiagnostics(service, 'src/errors/out-of-stock.error.ts');
    assert.deepEqual(found.map(textOf), [
      "the FQN 'OutOfStock' does not end with the class name OutOfStockError (leyyo.fqn.name)",
      "the FQN 'velo.orders.Line' does not end with the class name LineDto (leyyo.fqn.name)",
    ]);
    assert.equal(found[0]?.category, ts.DiagnosticCategory.Warning);
    assert.equal(found[0].source, 'leyyo');
    const start = found[0].start ?? 0;
    const fixes = service.ls.getCodeFixesAtPosition(
      file,
      start,
      start + (found[0].length ?? 0),
      [LEYYO_DIAGNOSTIC_CODE],
      {},
      {},
    );
    assert.equal(fixes.length, 1);
    assert.equal(fixes[0]?.description, "Name the FQN after the class: FQN.of('OutOfStockError')");
    assert.ok(
      apply(error, fixes[0].changes[0]?.textChanges ?? []).includes(
        "@ErrorDef(FQN.of('OutOfStockError'), {",
      ),
    );
    // Another code at the place gets no fix of the plugin.
    assert.equal(service.ls.getCodeFixesAtPosition(file, start, start, [2345], {}, {}).length, 0);
    assert.ok(service.ls.getSupportedCodeFixes(file).includes(String(LEYYO_DIAGNOSTIC_CODE)));
  });

  test('[cli-t367] an FQN defined twice in the package', () => {
    const service = serviceOf({
      'src/namespace.ts': FQN_FILE,
      'src/bike.dto.ts': '@Fqn(FQN)\n@Dto()\nexport class BikeDto {}\n',
      'src/bike.ts': [
        "defineLiteral(BikeDtoItems, FQN.of('BikeDto'));",
        "export const IsBike = defineValidator({ fqn: 'velo.orders.IsBike', message: 'x' });",
        '',
      ].join('\n'),
      'src/rules.ts': [
        "export const IsBike2 = defineValidator({ fqn: FQN.of('IsBike'), message: 'x' });",
        '// Uses and wrapped definitions count once or not at all.',
        "check([{ fqn: 'velo.orders.BikeDto' }]);",
        "fail(FQN.of('IsBike'));",
        "builtin('velo.orders.Wheel', () => registry.define({ fqn: 'velo.orders.Wheel' }));",
        '',
      ].join('\n'),
      'src/bike.test.ts': "@Fqn('velo.orders.BikeDto')\nexport class BikeDto {}\n",
    });
    assert.deepEqual(leyyoDiagnostics(service, 'src/bike.dto.ts').map(textOf), [
      'the FQN velo.orders.BikeDto is defined twice in @velo/orders: also at src/bike.ts:1 (leyyo.fqn.twice)',
    ]);
    assert.deepEqual(leyyoDiagnostics(service, 'src/bike.ts').map(textOf), [
      'the FQN velo.orders.BikeDto is defined twice in @velo/orders: also at src/bike.dto.ts:1 (leyyo.fqn.twice)',
      'the FQN velo.orders.IsBike is defined twice in @velo/orders: also at src/rules.ts:1 (leyyo.fqn.twice)',
    ]);
    assert.equal(leyyoDiagnostics(service, 'src/rules.ts').length, 1);
    assert.equal(leyyoDiagnostics(service, 'src/bike.test.ts').length, 0);
  });

  test('[cli-t368] FQN without a namespace file, with the fix "add FQN" of leyyo generate fqn', () => {
    const dto =
      "import { FQN } from './namespace.ts';\n@Fqn(FQN)\n@Dto()\nexport class BikeDto {}\n";
    const service = serviceOf({ 'src/bike.dto.ts': dto });
    const file = service.file('src/bike.dto.ts');
    const [found] = leyyoDiagnostics(service, 'src/bike.dto.ts');
    assert.equal(
      textOf(found ?? ({} as ts.Diagnostic)),
      'FQN is used, but src/leyyo/namespace.ts has no defineNamespace(...): leyyo generate fqn velo.orders (leyyo.fqn.scope)',
    );
    const start = found?.start ?? 0;
    const [fix] = service.ls.getCodeFixesAtPosition(
      file,
      start,
      start,
      [LEYYO_DIAGNOSTIC_CODE],
      {},
      {},
    );
    assert.equal(fix?.fixName, 'leyyo-add-fqn');
    assert.equal(
      fix.description,
      "Add FQN: src/leyyo/namespace.ts with defineNamespace('velo.orders') (leyyo generate fqn)",
    );
    const [change] = fix.changes;
    assert.equal(change?.fileName, service.file('src/leyyo/namespace.ts'));
    assert.equal(change.isNewFile, true);
    assert.match(
      change.textChanges[0]?.newText ?? '',
      /export const FQN = defineNamespace\('velo\.orders'\);/,
    );
    // Nothing is written: the editor applies the change.
    assert.equal(fs.existsSync(service.file('src/leyyo/namespace.ts')), false);
    // The class imports the old place: the fix points it to the file it writes.
    const own = fix.changes.find((c) => c.fileName === file);
    assert.ok(
      apply(dto, own?.textChanges ?? []).startsWith("import { FQN } from './leyyo/namespace.ts';"),
    );
    // [cli-t761] Besides, defineNamespace() without a prefix, derived from the package name (cli-435).
    const fixes = service.ls.getCodeFixesAtPosition(
      file,
      start,
      start,
      [LEYYO_DIAGNOSTIC_CODE],
      {},
      {},
    );
    const derived = fixes.find((f) => f.fixName === 'leyyo-add-fqn-derived');
    assert.equal(
      derived?.description,
      'Add FQN: src/leyyo/namespace.ts with defineNamespace(), the prefix of the package name (velo.orders)',
    );
    assert.match(
      derived.changes[0]?.textChanges[0]?.newText ?? '',
      /export const FQN = defineNamespace\(\);/,
    );
    // TypeScript's own error on the import of ./namespace.ts gets the same fix.
    const importAt = dto.indexOf("'./namespace.ts'");
    const onImport = service.ls.getCodeFixesAtPosition(
      file,
      importAt,
      importAt + 10,
      [2307],
      {},
      {},
    );
    assert.ok(onImport.some((f) => f.fixName === 'leyyo-add-fqn'));
    // Without @leyyo/cli the finding stays, the fix goes.
    const bare = serviceOf({ 'src/bike.dto.ts': dto }, { engine: () => undefined });
    const [same] = leyyoDiagnostics(bare, 'src/bike.dto.ts');
    assert.match(textOf(same ?? ({} as ts.Diagnostic)), /leyyo generate fqn <prefix>/);
    assert.equal(
      bare.ls.getCodeFixesAtPosition(
        bare.file('src/bike.dto.ts'),
        start,
        start,
        [LEYYO_DIAGNOSTIC_CODE],
        {},
        {},
      ).length,
      0,
    );
    // A types-only package names its prefix in package.json and has no src/namespace.ts.
    const typesOnly = serviceOf({
      'package.json': JSON.stringify({ name: '@velo/orders-types', leyyo: { fqn: 'velo.orders' } }),
      'src/bike.dto.ts': dto,
    });
    assert.equal(leyyoDiagnostics(typesOnly, 'src/bike.dto.ts').length, 0);
  });
});

describe('editor entries of the areas', () => {
  /** An area package in `node_modules` whose package.json declares its editor entry. */
  const area = (name: string, entry: string, code: string): Record<string, string> => ({
    [`node_modules/${name}/package.json`]: JSON.stringify({
      name,
      type: 'module',
      leyyo: { cli: { entry: './cli.js' }, editor: { entry } },
    }),
    [`node_modules/${name}/${entry.replace('./', '')}`]: code,
  });

  test('[cli-t369] an area brings its completions, diagnostics and fixes; a failing one is logged', () => {
    const editor = `export const editor = {
  name: '@velo/area',
  completions: () => [{ name: 'velo.area.Wheel', detail: 'from the area' }],
  diagnostics: (c) => c.sourceFile.text.includes('wheel')
    ? [{ rule: 'velo.area.wheel', message: 'a wheel', severity: 'error', start: 0, length: 5 }]
    : [],
  fixes: (c, span, codes) => [{ name: 'velo-wheel', description: 'Wheel', changes: [
    { file: c.sourceFile.fileName, edits: [{ start: 0, length: 0, newText: '// ' }] }] }],
};
`;
    const service = serviceOf({
      'package.json': JSON.stringify({
        name: '@velo/orders',
        dependencies: {
          '@velo/area': '1.0.0',
          '@velo/broken': '1.0.0',
          '@velo/none': '1.0.0',
          '@velo/throws': '1.0.0',
        },
      }),
      'src/wheel.ts': 'const wheel = 1;\nexport { wheel };\n',
      ...area('@velo/area', './editor.js', editor),
      ...area('@velo/broken', './editor.js', 'export const editor = ;\n'),
      ...area('@velo/none', './editor.js', 'export const other = 1;\n'),
      ...area(
        '@velo/throws',
        './dist/editor.js',
        "export default { name: '@velo/throws', diagnostics: () => { throw new RangeError('no'); } };\n",
      ),
    });
    const file = service.file('src/wheel.ts');
    const [found, ...rest] = leyyoDiagnostics(service, 'src/wheel.ts');
    assert.equal(rest.length, 0);
    assert.equal(textOf(found ?? ({} as ts.Diagnostic)), 'a wheel (velo.area.wheel)');
    assert.equal(found?.category, ts.DiagnosticCategory.Error);
    const completions = service.ls.getCompletionsAtPosition(file, 3, undefined);
    assert.equal(completions?.entries[0]?.name, 'velo.area.Wheel');
    assert.equal(completions.entries[0].labelDetails?.description, 'from the area');
    const fixes = service.ls.getCodeFixesAtPosition(file, 0, 5, [LEYYO_DIAGNOSTIC_CODE], {}, {});
    assert.deepEqual(
      fixes.map((f) => f.fixName),
      ['velo-wheel'],
    );
    const logs = service.logs.join('\n');
    assert.match(logs, /loaded the editor entry of @velo\/area/);
    assert.match(logs, /@velo\/broken: the editor entry .* failed to load/);
    assert.match(logs, /@velo\/none: .* exports no editor entry/);
    assert.match(logs, /@velo\/throws failed on .*wheel\.ts: RangeError: no/);
  });

  test('[cli-t370] the entries of a workspace and of the root of its monorepo', () => {
    const root = testKit.tempFolder({
      'package.json': JSON.stringify({
        workspaces: ['workspaces/*'],
        devDependencies: { '@velo/tools': '1.0.0' },
      }),
      'workspaces/orders/package.json': JSON.stringify({
        name: '@velo/orders',
        dependencies: { '@velo/area': '1.0.0' },
      }),
      'node_modules/@velo/area/package.json': JSON.stringify({
        leyyo: { editor: { entry: './editor.js' } },
      }),
      'node_modules/@velo/tools/package.json': JSON.stringify({
        leyyo: { editor: { entry: 'lib/editor.js' } },
      }),
    }).path;
    const declared = editorEntries.declared(path.join(root, 'workspaces/orders'));
    assert.deepEqual(
      declared.map((d) => [d.pkg, path.relative(root, d.file)]),
      [
        ['@velo/area', 'node_modules/@velo/area/editor.js'],
        ['@velo/tools', 'node_modules/@velo/tools/lib/editor.js'],
      ],
    );
  });
});

/** A tsserver of the repository's TypeScript, talked to over its protocol. */
interface TsServer {
  request(command: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): void;
}

function tsserverOf(cwd: string): TsServer {
  const server = spawn(
    process.execPath,
    [
      // The workspaces of cli-mono resolve to their sources, as in the tests.
      '--conditions=@leyyo/cli-mono',
      fileURLToPath(import.meta.resolve('typescript/lib/tsserver.js')),
      '--allowLocalPluginLoads',
      '--disableAutomaticTypingAcquisition',
    ],
    { cwd, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  let seq = 0;
  let buffer = '';
  const waiting = new Map<number, (body: Record<string, unknown>) => void>();
  server.stdout.setEncoding('utf8');
  server.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const head = /Content-Length: (\d+)\r\n\r\n/.exec(buffer);
      if (head === null) {
        return;
      }
      const start = head.index + head[0].length;
      const bytes = Buffer.from(buffer.slice(start), 'utf8');
      const length = Number(head[1]);
      if (bytes.length < length) {
        return;
      }
      const message = JSON.parse(bytes.subarray(0, length).toString('utf8')) as Record<
        string,
        unknown
      >;
      buffer = bytes.subarray(length).toString('utf8');
      if (message['type'] === 'response') {
        waiting.get(Number(message['request_seq']))?.(message);
      }
    }
  });
  return {
    request: (command, args) =>
      new Promise((resolve) => {
        seq++;
        waiting.set(seq, resolve);
        server.stdin.write(
          `${JSON.stringify({ seq, type: 'request', command, arguments: args })}\n`,
        );
      }),
    close: () => server.kill(),
  };
}

describe('tsserver', () => {
  test('[cli-t371] loads the plugin with require from the tsconfig and answers through it', async () => {
    const error = [
      "import { FQN } from './namespace.ts';",
      "@ErrorDef({ fqn: FQN.of('OutOfStock') })",
      'export class OutOfStockError {}',
      "export const reportUnit = defineUnit(FQN.of(''), { entries: {} });",
      '',
    ].join('\n');
    const root = testKit.tempFolder({
      'package.json': PACKAGE,
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          module: 'nodenext',
          allowImportingTsExtensions: true,
          noEmit: true,
          types: [],
          plugins: [{ name: '@leyyo/cli-ts' }],
        },
        include: ['src'],
      }),
      'src/namespace.ts': FQN_FILE,
      'src/out-of-stock.error.ts': error,
      // The package as tsserver finds it: its main re-exports the plugin of the sources, so
      // require() gets what the export named 'module.exports' of src/index.ts is.
      'node_modules/@leyyo/cli-ts/package.json': JSON.stringify({
        name: '@leyyo/cli-ts',
        type: 'module',
        main: 'index.js',
      }),
      'node_modules/@leyyo/cli-ts/index.js': `export { 'module.exports' } from ${JSON.stringify(
        fileURLToPath(new URL('../src/index.ts', import.meta.url)),
      )};\n`,
    }).path;
    const file = path.join(root, 'src/out-of-stock.error.ts');
    const server = tsserverOf(root);
    try {
      await server.request('open', { file });
      const diagnostics = (await server.request('semanticDiagnosticsSync', { file }))['body'] as {
        code: number;
        text: string;
        start: { line: number; offset: number };
      }[];
      const own = diagnostics.filter((d) => d.code === LEYYO_DIAGNOSTIC_CODE);
      assert.deepEqual(
        own.map((d) => d.text),
        ["the FQN 'OutOfStock' does not end with the class name OutOfStockError (leyyo.fqn.name)"],
      );
      const at = own[0]?.start ?? { line: 0, offset: 0 };
      const fixes = (
        await server.request('getCodeFixes', {
          file,
          startLine: at.line,
          startOffset: at.offset,
          endLine: at.line,
          endOffset: at.offset + 12,
          errorCodes: [LEYYO_DIAGNOSTIC_CODE],
        })
      )['body'] as { fixName: string }[];
      assert.deepEqual(
        fixes.map((f) => f.fixName),
        ['leyyo-fqn-name'],
      );
      const offset = "export const reportUnit = defineUnit(FQN.of('".length + 1;
      const completions = (await server.request('completionInfo', { file, line: 4, offset }))[
        'body'
      ] as { entries: { name: string }[] } | undefined;
      assert.equal(completions?.entries[0]?.name, 'ReportUnit');
    } finally {
      server.close();
    }
  }, 60_000);
});

describe('a class named by its FQN in strings', () => {
  const extra = [
    "import { Field, Fqn } from '@leyyo/core';",
    "import { FQN } from './namespace.ts';",
    '@Fqn(FQN)',
    'export class Extra {',
    "  @Field('leyyo.core.PlainText') name!: string;",
    '}',
    '',
  ].join('\n');
  const reserve = [
    "import { Field, Fqn } from '@leyyo/core';",
    "import type { Extra } from './extra.ts';",
    "import { FQN } from './namespace.ts';",
    '@Fqn(FQN)',
    'export class Reserve {',
    "  @Field('velo.orders.Extra[]') extras!: Extra[];",
    "  @Field('List<velo.orders.Extra> | null') more!: Extra[] | null;",
    "  @Field('velo.orders.Extras') other!: unknown;",
    '}',
    "export const EXTRA = FQN.of('Extra');",
    "export const LABEL = 'velo.orders.ExtraDto';",
    '',
  ].join('\n');
  const files = {
    'src/namespace.ts': FQN_FILE,
    'src/extra.ts': extra,
    'src/reserve.ts': reserve,
  };
  /** `file: the text of each place`, sorted. */
  const placesOf = (
    service: Service,
    entries: readonly { fileName: string; textSpan: ts.TextSpan }[],
  ): string[] =>
    entries
      .map((e) => {
        const text = fs.readFileSync(e.fileName, 'utf8');
        const shown = text.slice(e.textSpan.start, e.textSpan.start + e.textSpan.length);
        return `${path.relative(service.root, e.fileName)}: ${shown}@${String(e.textSpan.start)}`;
      })
      .sort();

  test('[cli-t1059] the references of the class add the strings that name its FQN, as a whole name, and FQN.of of its name', () => {
    const service = serviceOf(files);
    const at = service.at('src/extra.ts', 'class Extra') + 'class '.length;
    // TypeScript answers the class and the alias of its import as two groups; the strings go to
    // the first, the class.
    const groups = service.ls.findReferences(service.file('src/extra.ts'), at) ?? [];
    const [group] = groups;
    assert.ok(group !== undefined);
    const strings = group.references.filter((r) => r.isInString === true);
    const first = service.at('src/reserve.ts', "'velo.orders.Extra[]'") + 1;
    const second = service.at('src/reserve.ts', 'velo.orders.Extra>');
    const of = service.at('src/reserve.ts', "FQN.of('Extra')") + "FQN.of('".length;
    assert.deepEqual(placesOf(service, strings), [
      `src/reserve.ts: Extra@${String(of)}`,
      `src/reserve.ts: velo.orders.Extra@${String(first)}`,
      `src/reserve.ts: velo.orders.Extra@${String(second)}`,
    ]);
    // The ones of TypeScript stay: the class, the import and the two field types.
    const all = groups.flatMap((g) => g.references);
    assert.equal(all.length - strings.length, 4);
    // The flat list of the same.
    const flat = service.ls.getReferencesAtPosition(service.file('src/extra.ts'), at) ?? [];
    assert.equal(flat.filter((r) => r.isInString === true).length, 3);
  });

  test('[cli-t1060] from the string: go to definition finds the class and its references are those of the class; another name is left to TypeScript', () => {
    const service = serviceOf(files);
    const inString =
      service.at('src/reserve.ts', "'velo.orders.Extra[]'") + 'velo.orders.'.length + 2;
    const target = service.at('src/extra.ts', 'class Extra') + 'class '.length;
    const found = service.ls.getDefinitionAndBoundSpan(service.file('src/reserve.ts'), inString);
    assert.ok(found !== undefined);
    assert.deepEqual(
      found.definitions?.map((d) => [path.relative(service.root, d.fileName), d.textSpan.start]),
      [['src/extra.ts', target]],
    );
    assert.equal(found.textSpan.start, service.at('src/reserve.ts', "'velo.orders.Extra[]'") + 1);
    assert.equal(found.textSpan.length, 'velo.orders.Extra'.length);
    const definitions = service.ls.getDefinitionAtPosition(
      service.file('src/reserve.ts'),
      inString,
    );
    assert.equal(definitions?.[0]?.textSpan.start, target);
    const [group] = service.ls.findReferences(service.file('src/reserve.ts'), inString) ?? [];
    assert.equal(group?.references.filter((r) => r.isInString === true).length, 3);
    // A name no class has, and a string of another name, are not the class.
    const other = service.at('src/reserve.ts', "'velo.orders.Extras'") + 3;
    assert.deepEqual(
      service.ls.getDefinitionAtPosition(service.file('src/reserve.ts'), other) ?? [],
      [],
    );
  });

  test('[cli-t1061] a rename of the class renames the class name in the strings of its FQN, from the class and from a string', () => {
    const service = serviceOf(files);
    const extraFile = service.file('src/extra.ts');
    const reserveFile = service.file('src/reserve.ts');
    const renamed = (locations: readonly ts.RenameLocation[] | undefined): string => {
      let text = reserve;
      for (const l of [...(locations ?? [])]
        .filter((i) => i.fileName === reserveFile)
        .sort((a, b) => b.textSpan.start - a.textSpan.start)) {
        text =
          text.slice(0, l.textSpan.start) +
          'Addon' +
          text.slice(l.textSpan.start + l.textSpan.length);
      }
      return text;
    };
    const at = service.at('src/extra.ts', 'class Extra') + 'class '.length;
    const fromClass = service.ls.findRenameLocations(extraFile, at, false, false, {});
    const text = renamed(fromClass);
    assert.match(text, /@Field\('velo\.orders\.Addon\[\]'\) extras!: Addon\[\];/);
    assert.match(text, /@Field\('List<velo\.orders\.Addon> \| null'\) more!: Addon\[\] \| null;/);
    assert.match(text, /FQN\.of\('Addon'\)/);
    // A longer name and another FQN stay.
    assert.match(text, /'velo\.orders\.Extras'/);
    assert.match(text, /'velo\.orders\.ExtraDto'/);
    assert.ok(fromClass?.some((l) => l.fileName === extraFile));

    const inString =
      service.at('src/reserve.ts', "'velo.orders.Extra[]'") + 'velo.orders.'.length + 2;
    const info = service.ls.getRenameInfo(reserveFile, inString, {});
    assert.ok(info.canRename);
    assert.deepEqual(info.triggerSpan, {
      start: service.at('src/reserve.ts', "'velo.orders.Extra[]'") + 1 + 'velo.orders.'.length,
      length: 'Extra'.length,
    });
    const fromString = service.ls.findRenameLocations(reserveFile, inString, false, false, {});
    assert.equal(renamed(fromString), text);
  });
});
