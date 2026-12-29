import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { format } from 'prettier';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { runBuild } from '@leyyo/build';

/** Runs `leyyo-build lists` in a folder: its exit code and what it printed. */
function lists(cwd: string, ...args: string[]): { readonly code: number; readonly text: string } {
  let text = '';
  const out = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString();
      done();
    },
  });
  return { code: runBuild(['lists', ...args], cwd, out), text };
}

const SOURCES = {
  'package.json': JSON.stringify({
    name: '@acme/store',
    version: '1.0.0',
    peerDependencies: { '@leyyo/core': '^2.0.0' },
  }),
  'src/leyyo/namespace.ts':
    "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.store');\n",
  // What the package takes from the core: the status of a base class.
  'node_modules/@leyyo/core/package.json': JSON.stringify({
    name: '@leyyo/core',
    version: '2.0.0',
  }),
  'node_modules/@leyyo/core/dist/leyyo.manifest.json': JSON.stringify({
    package: { name: '@leyyo/core', version: '2.0.0' },
    entries: [
      {
        kind: 'error',
        name: 'NotFoundError',
        fqn: 'leyyo.core.NotFoundError',
        file: 'src/errors/not-found.error.ts',
        line: 1,
        isExported: true,
        parent: 'BaseError',
        status: 404,
      },
    ],
  }),
  'src/store-mode.ts': `import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

// leyyo-define:literal
const ITEMS = ['fast', 'safe'] as const;
export type StoreMode = (typeof ITEMS)[number];
export const StoreModeItems: readonly [StoreMode, ...StoreMode[]] = ITEMS;
defineLiteral(StoreModeItems, FQN.of('StoreMode'));
`,
  'src/errors.ts': `import { BaseError, ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

@ErrorDef(FQN, { message: 'No row {{id}}' })
export class RowMissingError extends NotFoundError {}

@ErrorDef(FQN, { message: 'Store {{name}} failed' })
export class StoreFailedError extends BaseError {}
`,
  'src/store.config.ts': `import { Config, Field, Secret } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

@Config(FQN.of('StoreConfig'), { prefix: 'STORE', onDemand: true })
export class StoreConfig {
  @Field('leyyo.core.PlainText')
  url!: string;

  @Field("acme.store.StoreMode | undefined")
  mode: string | undefined = 'fast';

  @Secret()
  @Field('leyyo.core.PlainText')
  token = 'dev-token';
}
`,
  'src/store.ts': `import { DeveloperError } from '@leyyo/core';

export function open(topic: string): void {
  throw new DeveloperError('acme.store.closed', \`The *store* of \${topic} is closed | gone\`, { fix: 'Open it.' });
}
`,
  'src/index.ts': `export * from './errors.ts';
export * from './store.config.ts';
export * from './store.ts';
export { StoreModeItems, type StoreMode } from './store-mode.ts';
`,
};

const README = `# Store

Before.

<!-- lists:start -->

A person wrote this first.

## Environment variables

| Key         | Type | Default    | Secret | Aliases |
| ----------- | ---- | ---------- | ------ | ------- |
| \`STORE_URL\` | text | (optional) |        |         |
| \`STORE_OLD\` | text | (optional) |        |         |

\`StoreConfig\` is for the whole process.

## Errors

The package defines no error classes.

## Notifications

A section of a person:

\`\`\`md
## Errors
\`\`\`

<!-- lists:end -->

After.
`;

describe('leyyo-build lists', () => {
  test('[cli-t993] writes the four lists between the markers as Prettier lays them out; a second run changes nothing; no default of a secret', async () => {
    const { path: dir } = testKit.tempFolder({ ...SOURCES, 'README.md': README });
    const first = lists(dir);
    assert.equal(first.code, 0, first.text);
    const text = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
    assert.equal(
      text.slice(text.indexOf('## Environment'), text.indexOf('\n## Notifications')),
      `## Environment variables

| Key           | Type                          | Default     | Secret | Aliases |
| ------------- | ----------------------------- | ----------- | ------ | ------- |
| \`STORE_URL\`   | text                          | (required)  |        |         |
| \`STORE_MODE\`  | \`fast\` \\| \`safe\` \\| undefined | \`fast\`      |        |         |
| \`STORE_TOKEN\` | text                          | (not shown) | secret |         |

\`StoreConfig\` is read only when something asks for it (on demand).

\`StoreConfig\` is for the whole process.

## Errors

The error classes the package defines.

| Error              | Status | Extends         | Message               |
| ------------------ | ------ | --------------- | --------------------- |
| \`RowMissingError\`  | 404    | \`NotFoundError\` | No row {{id}}         |
| \`StoreFailedError\` | 500    | \`BaseError\`     | Store {{name}} failed |

## Developer error codes

The codes of the \`DeveloperError\`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                | Message                                     |
| ------------------- | ------------------------------------------- |
| \`acme.store.closed\` | The \\*store\\* of \\<topic> is closed \\| gone |

## Literals

| Type        | List             | Values         |
| ----------- | ---------------- | -------------- |
| \`StoreMode\` | \`StoreModeItems\` | \`fast\`, \`safe\` |
`,
    );
    assert.ok(!text.includes('dev-token'));
    const options = { parser: 'markdown', printWidth: 100, singleQuote: true } as const;
    assert.equal(await format(text, options), text);

    assert.deepEqual(lists(dir), { code: 0, text: 'lists current: README.md\n' });
    assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), text);
  });

  test('[cli-t994] --check writes nothing, names the stale files with their rows and fails; a current one passes', () => {
    const { path: dir } = testKit.tempFolder({
      'a/README.md': README,
      ...Object.fromEntries(Object.entries(SOURCES).map(([f, text]) => [`a/${f}`, text])),
      'assets/logo.txt': 'no package',
    });
    const before = lists(dir, '--check', 'a', 'assets');
    assert.equal(before.code, 1);
    assert.equal(fs.readFileSync(path.join(dir, 'a/README.md'), 'utf8'), README);
    assert.match(before.text, /^lists stale: a\/README\.md\n/);
    assert.match(before.text, /\n {2}~ STORE_URL Default: \(optional\) -> \(required\)\n/);
    assert.match(before.text, /\n {2}\+ STORE_TOKEN\n/);
    assert.match(before.text, /\n {2}- `STORE_OLD` \| text \| \(optional\)/);
    assert.match(before.text, /\nlists skipped: assets has no package\.json\n/);
    assert.match(before.text, /\n1 stale: a\/README\.md; run leyyo-build lists without --check/);
    assert.ok(!before.text.includes('dev-token'));

    assert.equal(lists(dir, 'a').code, 0);
    assert.deepEqual(lists(dir, 'a', '--check'), { code: 0, text: 'lists current: a/README.md\n' });
    assert.equal(lists(dir, 'nowhere').code, 1);
  });

  test('[cli-t995] touches nothing outside the markers and keeps what a person wrote inside; without markers only --init adds them, broken ones are refused', () => {
    const { path: dir } = testKit.tempFolder({ ...SOURCES, 'README.md': README });
    const file = path.join(dir, 'README.md');
    const written = lists(dir);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(
      text.startsWith('# Store\n\nBefore.\n\n<!-- lists:start -->\n\nA person wrote this first.'),
    );
    assert.ok(text.endsWith('<!-- lists:end -->\n\nAfter.\n'));
    assert.ok(text.includes('## Notifications\n\nA section of a person:\n\n```md\n## Errors\n```'));
    assert.match(
      written.text,
      /kept, written by hand: Environment variables: `StoreConfig` is for the whole process\./,
    );

    fs.writeFileSync(file, '# Store\n');
    assert.deepEqual(lists(dir), {
      code: 0,
      text: 'lists skipped: README.md has no <!-- lists:start --> (--init adds it)\n',
    });
    assert.equal(fs.readFileSync(file, 'utf8'), '# Store\n');
    assert.equal(lists(dir, '--init').code, 0);
    assert.match(
      fs.readFileSync(file, 'utf8'),
      /^# Store\n\n<!-- lists:start -->\n\n## Environment/,
    );

    fs.writeFileSync(file, '# Store\n\n<!-- lists:start -->\n\nHand.\n');
    const broken = lists(dir);
    assert.equal(broken.code, 1);
    assert.match(broken.text, /^lists not written: README\.md has 1 .* and 0 /);
    assert.equal(fs.readFileSync(file, 'utf8'), '# Store\n\n<!-- lists:start -->\n\nHand.\n');
  });
});
