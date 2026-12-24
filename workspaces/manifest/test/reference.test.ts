import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { packageReference } from '@leyyo/cli-manifest';

/** A package with the given files, `package.json` included unless given. */
function makePackage(files: Readonly<Record<string, string>>): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/store', version: '1.0.0' }),
    ...files,
  }).path;
}

const STORE = `import { DeveloperError } from '@leyyo/core';

export class MemoryStore {
  get capabilities() {
    return { hasTransactions: false, hasUniqueIndexes: true };
  }

  transaction(name: string): void {
    throw new DeveloperError('acme.store.no-transactions', \`The store \${name} has no transactions\`, {
      hint: 'This store runs no transactions.',
      fix: \`Check \${this.kind}.capabilities first.\\nOr use another store.\`,
    });
  }

  open(): void {
    throw new DeveloperError('acme.store.closed', \`At most \${String(this.limit)} open\`, { hint: \`Closed by \${label(this)}\`, fix: 'Open it.' });
  }

  close(): void {
    throw new DeveloperError('acme.store.closed', 'Second place', { hint: 'Ignored' });
  }

  private readonly limit = 3;

  private get kind(): string {
    return 'memory';
  }
}

function label(value: unknown): string {
  return String(value);
}
`;

describe('packageReference', () => {
  test('[cli-t479] reads the developer errors with their literal or simple-template message, hint and fix, and the capability flags of a driver', () => {
    const dir = makePackage({ 'src/store.ts': STORE });
    const errors = packageReference.developerErrors(dir);
    assert.deepEqual(
      errors.map((e) => [e.key, e.message, e.hint, e.fix, e.file]),
      [
        // A template with a call is not simple: its hint is left out; the first place wins.
        // String(x), the form lint asks for numbers, reads as <x>.
        ['acme.store.closed', 'At most <limit> open', undefined, 'Open it.', 'src/store.ts'],
        [
          'acme.store.no-transactions',
          'The store <name> has no transactions',
          'This store runs no transactions.',
          'Check <kind>.capabilities first.\nOr use another store.',
          'src/store.ts',
        ],
      ],
    );
    assert.deepEqual(packageReference.capabilities(dir), [
      { owner: 'MemoryStore', flags: { hasTransactions: false, hasUniqueIndexes: true } },
    ]);
  });

  test('[cli-t480] writes the exports of the source as signatures without bodies, classes with their public members only', () => {
    const dir = makePackage({
      'src/index.ts': `export { MemoryStore } from './store.ts';
export type { Options } from './types.ts';
export function connect<T>(url: string, options: Options = {}, ...rest: T[]): Promise<void> {
  return Promise.resolve();
}
export const DEFAULT_PORT = 8080;
export enum Mode { Fast = 'fast', Safe = 'safe' }
export type Level = 'low' | 'high';
import type { Options } from './types.ts';
`,
      'src/types.ts': `/** Options. */
export interface Options {
  /** The host. */
  readonly host?: string;
  retries?: number;
}
`,
      'src/store.ts': STORE,
    });
    const text = packageReference.signatures(dir);
    assert.ok(text.includes('class MemoryStore {\n  get capabilities(): '), text);
    assert.ok(text.includes('  transaction(name: string): void;'), text);
    assert.ok(text.includes('  open(): void;'), text);
    assert.ok(!text.includes('kind'), text);
    assert.ok(!text.includes('DeveloperError'), text);
    assert.ok(
      text.includes('interface Options {\n  readonly host?: string;\n  retries?: number;\n}'),
      text,
    );
    assert.ok(!text.includes('The host'), text);
    assert.ok(
      text.includes(
        'function connect<T>(url: string, options?: Options, ...rest: T[]): Promise<void>;',
      ),
      text,
    );
    assert.ok(text.includes('const DEFAULT_PORT: 8080;'), text);
    assert.ok(text.includes("enum Mode {\n  Fast = 'fast',\n  Safe = 'safe',\n}"), text);
    assert.ok(text.includes("type Level = 'low' | 'high';"), text);
  });

  test('[cli-t481] prefers the .d.ts of the build for each entry of exports, a subpath under its own specifier', () => {
    const dir = makePackage({
      'package.json': JSON.stringify({
        name: '@acme/store',
        exports: {
          '.': { types: './dist/index.d.ts', default: './dist/index.js' },
          './extra': { types: './dist/extra.d.ts', default: './dist/extra.js' },
          './package.json': './package.json',
        },
      }),
      'src/index.ts': 'export function fromSource(): void {}\n',
      'dist/index.d.ts': `export declare class Built {
    private _secret;
    protected guarded(): void;
    constructor(name: string);
    run(): Promise<number>;
}
`,
      'src/extra.ts': 'export const extra = 1;\n',
    });
    const text = packageReference.signatures(dir);
    assert.ok(
      text.startsWith(
        '// @acme/store\nclass Built {\n  constructor(name: string);\n  run(): Promise<number>;\n}',
      ),
      text,
    );
    assert.ok(!text.includes('fromSource'), text);
    assert.ok(!text.includes('_secret') && !text.includes('guarded'), text);
    assert.ok(text.includes('// @acme/store/extra\nconst extra: 1;'), text);
  });

  test('[cli-t482] caps the members of a declaration, the length of a line and the whole text', () => {
    const members = Array.from({ length: 5 }, (_v, index) => `  m${String(index)}: string;`);
    const dir = makePackage({
      'src/index.ts': [
        'export interface Wide {',
        ...members,
        '}',
        `export type Long = '${'x'.repeat(100)}';`,
        ...Array.from({ length: 30 }, (_v, index) => `export const c${String(index)} = 'value';`),
      ].join('\n'),
    });
    const text = packageReference.signatures(dir, {
      maxMembers: 2,
      maxLineChars: 40,
      maxTotalChars: 200,
    });
    assert.ok(
      text.includes('interface Wide {\n  m0: string;\n  m1: string;\n  // … 3 more members\n}'),
      text,
    );
    assert.ok(text.includes(`type Long = '${'x'.repeat(26)}…`), text);
    assert.ok(
      /\/\/ … \d+ more exports, see the \.d\.ts files of the package: c\d+/.test(text),
      text,
    );
    assert.ok(text.length < 400, text);
  });

  test('[cli-t992] the key of a developer error behind a constant, a parameter, a helper, LateSetupError, setupError and DeveloperError.from; one made at run time is told', () => {
    const dir = makePackage({
      'src/keys.ts': "export const FULL = 'acme.store.full';\n",
      'src/index.ts':
        "import { DeveloperError, LateSetupError, setupError } from '@leyyo/core';\n" +
        "import { FULL } from './keys.ts';\n" +
        'const MAX = 5;\n' +
        'export class Store {\n' +
        '  a(): void { throw new DeveloperError(FULL, `Holds ${this.sizeOf()} rows`); }\n' +
        "  b(): void { throw this._unsupported('no-ttl', 'has no time to live'); }\n" +
        "  c(): void { throw this._unsupported('no-scan', 'keeps no order'); }\n" +
        "  d(): void { throw new LateSetupError('acme.store.late', 'Too late'); }\n" +
        "  e(): void { throw setupError('acme.store.setup', this.isA ? 'One' : 'Two', {}); }\n" +
        "  f(e: unknown): void { throw DeveloperError.from(e, 'Bad ' + 'settings', { $code: 'acme.store.bad', fix: 'Fix it.' }); }\n" +
        "  g(): void { check('acme.store.checked', 'Checked', { fix: 'Fix it.' }); }\n" +
        "  h(): void { developerWarnings.warn('acme.store.warned', 'Warned', { fix: 'Fix it.' }); }\n" +
        '  i(): void { throw new DeveloperError(this.keyOf(), "At run time"); }\n' +
        "  j(): void { throw new DeveloperError('acme.store.checked', `At most ${MAX} rows`); }\n" +
        '  private _unsupported(code: string, why: string): DeveloperError {\n' +
        '    return new DeveloperError(`acme.store.${code}`, `The store ${why}`);\n' +
        '  }\n' +
        '}\n',
    });
    assert.deepEqual(
      packageReference.developerErrors(dir).map((e) => [e.key, e.message]),
      [
        ['acme.store.bad', 'Bad settings'],
        ['acme.store.checked', 'At most 5 rows'],
        ['acme.store.full', 'Holds <…> rows'],
        ['acme.store.late', 'Too late'],
        ['acme.store.no-scan', 'The store keeps no order'],
        ['acme.store.no-ttl', 'The store has no time to live'],
        ['acme.store.setup', 'One / Two'],
      ],
    );
    // A key of several places keeps the messages of the others, a constant by its value.
    assert.deepEqual(
      packageReference.developerErrors(dir).flatMap((e) => e.otherMessages ?? []),
      ['Checked'],
    );
    assert.deepEqual(packageReference.unreadDeveloperErrors(dir), [
      { text: 'this.keyOf()', file: 'src/index.ts', line: 13 },
    ]);
  });
});
