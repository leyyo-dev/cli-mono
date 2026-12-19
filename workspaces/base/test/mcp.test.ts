import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { logger } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { generate, leyyoMcp, type McpContext, type Shell } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

const shell: Shell = {
  capture: () => '[]',
  run: () => undefined,
};

/** A package that names @leyyo/core, installed with a `dist/llms.md` of two sections. */
function makeProject(): string {
  const dir = testKit.tempFolder({
    'package.json': JSON.stringify({
      name: '@acme/sales',
      version: '1.0.0',
      keywords: ['x-be-component'],
      dependencies: { '@leyyo/core': '^5.0.0' },
    }),
    'src/index.ts': "import './guard.ts';\n",
    'node_modules/@leyyo/core/package.json': JSON.stringify({
      name: '@leyyo/core',
      version: '5.0.1',
    }),
    'node_modules/@leyyo/core/dist/llms.md': [
      '# @leyyo/core 5.0.1',
      '',
      '## Guide',
      '',
      '### Overriding a library class',
      '',
      'A library marks what an application may write again with `@Overridable()`.',
      '',
      '```ts',
      '# not a heading inside code',
      '```',
      '',
      '### Config',
      '',
      'A config section reads the environment.',
    ].join('\n'),
  }).path;
  generate(dir, 'fqn', 'velo.sales');
  return dir;
}

const contextOf = (dir: string): McpContext => ({
  pwd: dir,
  root: dir,
  shell,
  registries: {},
  version: '1.2.3',
});

/** Connects a client to the server of `dir` in memory. */
async function connect(dir: string): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await leyyoMcp.serve(contextOf(dir), serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  return client;
}

/** The JSON a tool answered. */
function jsonOf(result: unknown): unknown {
  const content = (result as { content: readonly { type: string; text: string }[] }).content;
  return JSON.parse(content[0]?.text ?? 'null');
}

describe('leyyo mcp', () => {
  test('[cli-t810] lists its tools with their schemas; only generate writes', async () => {
    const client = await connect(makeProject());
    const { tools } = await client.listTools();
    testMatch.same(
      tools.map((t) => [t.name, t.annotations?.readOnlyHint]),
      [
        ['leyyo_docs', true],
        ['leyyo_list', true],
        ['leyyo_manifest', true],
        ['leyyo_search', true],
        ['leyyo_doctor', true],
        ['leyyo_fill', true],
        ['leyyo_explain', true],
        ['leyyo_catalog', true],
        ['leyyo_todos', true],
        ['leyyo_generate', false],
      ],
    );
    assert.deepEqual(tools.find((t) => t.name === 'leyyo_generate')?.inputSchema.required, [
      'kind',
      'name',
    ]);
    assert.equal(client.getServerVersion()?.version, '1.2.3');
    await client.close();
  });

  test('[cli-t811] answers the sections of the installed docs that hold every word, with their headings', async () => {
    const client = await connect(makeProject());
    const result = await client.callTool({
      name: 'leyyo_docs',
      arguments: { words: ['overridable'] },
    });
    testMatch.same(jsonOf(result), [
      {
        package: '@leyyo/core',
        version: '5.0.1',
        heading: '@leyyo/core 5.0.1 > Guide > Overriding a library class',
        text: 'A library marks what an application may write again with `@Overridable()`.\n\n```ts\n# not a heading inside code\n```',
      },
    ]);
    const none = await client.callTool({
      name: 'leyyo_docs',
      arguments: { words: 'overridable environment' },
    });
    testMatch.same(jsonOf(none), []);
    await client.close();
  });

  test('[cli-t812] lists, generates and reads the manifest through the tools; a dry run writes nothing', async () => {
    const dir = makeProject();
    const client = await connect(dir);
    const dry = await client.callTool({
      name: 'leyyo_generate',
      arguments: { kind: 'error', name: 'order-locked', isDryRun: true },
    });
    const files = (jsonOf(dry) as { files: { file: string }[] }).files.map((f) => f.file);
    assert.ok(
      files.some((f) => f.endsWith('order-locked.error.ts')),
      files.join(', '),
    );
    assert.equal(fs.existsSync(files.find((f) => f.endsWith('.error.ts')) ?? ''), false);
    const written = await client.callTool({
      name: 'leyyo_generate',
      arguments: { kind: 'error', name: 'order-locked' },
    });
    assert.notEqual(written.isError, true, JSON.stringify(written));
    for (const file of files) {
      assert.ok(fs.existsSync(file), file);
    }
    const errors = jsonOf(
      await client.callTool({ name: 'leyyo_list', arguments: { word: 'errors' } }),
    );
    assert.ok(
      JSON.stringify(errors).includes('velo.sales.OrderLockedError'),
      JSON.stringify(errors),
    );
    const manifests = jsonOf(await client.callTool({ name: 'leyyo_manifest', arguments: {} }));
    assert.equal((manifests as { package: { name: string } }[])[0]?.package.name, '@acme/sales');
    await client.close();
  });

  test('[cli-t813] answers a wrong call as a failed call with the hint and the fix', async () => {
    const client = await connect(makeProject());
    const wrong = await client.callTool({ name: 'leyyo_list', arguments: { word: 'nothing' } });
    assert.equal(wrong.isError, true);
    const text = (wrong.content as { text: string }[])[0]?.text ?? '';
    assert.ok(text.startsWith('The argument word must be one of errors'), text);
    assert.ok(text.includes('\nfix: Call the tool again'), text);
    const missing = await client.callTool({ name: 'leyyo_docs', arguments: {} });
    assert.equal(missing.isError, true);
    const unknown = leyyoMcp.call(contextOf(makeProject()), 'leyyo_nothing', {});
    assert.equal(unknown.isError, true);
    const unknownRegistry = await client.callTool({
      name: 'leyyo_search',
      arguments: { words: ['redis'], registry: 'nowhere' },
    });
    assert.equal(unknownRegistry.isError, true);
    await client.close();
  });

  test('[cli-t814] answers what fill would write without writing, and the to-dos of the last run', async () => {
    const dir = makeProject();
    const file = path.join(dir, 'src/order.dto.ts');
    const source =
      "import { Dto, Field } from '@leyyo/core';\n@Dto()\nexport class OrderDto {\n  @Field() total!: number;\n}\n";
    fs.writeFileSync(file, source);
    const client = await connect(dir);
    const fill = jsonOf(await client.callTool({ name: 'leyyo_fill', arguments: {} })) as {
      result: { changes: { name: string; after: string }[] };
    }[];
    assert.ok(JSON.stringify(fill[0]?.result.changes).includes('total'), JSON.stringify(fill));
    assert.equal(fs.readFileSync(file, 'utf8'), source);
    testMatch.same(jsonOf(await client.callTool({ name: 'leyyo_todos', arguments: {} })), []);
    fs.writeFileSync(path.join(dir, '.TODO.md'), '# leyyo.core.no-type-record\n');
    testMatch.same(jsonOf(await client.callTool({ name: 'leyyo_todos', arguments: {} })), [
      { file: '.TODO.md', text: '# leyyo.core.no-type-record\n' },
    ]);
    await client.close();
  });
});
