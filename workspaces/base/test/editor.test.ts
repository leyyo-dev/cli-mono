import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli, editorFiles, type Shell } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

/** Runs nothing; every question fails, as outside a git repository. */
const quiet: Shell = {
  capture: () => {
    throw new RangeError('not a git repository');
  },
  run: () => undefined,
};

/** The catalog of a stand-in for the installed `@leyyo/cli-schemas`. */
const CATALOG = {
  schemas: [
    {
      name: 'leyyo texts',
      file: 'texts.schema.json',
      format: 'json',
      fileMatch: ['**/src/assets/i18n/*.json'],
    },
    {
      name: 'leyyo settings',
      file: 'settings.schema.json',
      format: 'json',
      fileMatch: ['**/src/assets/settings/*.json'],
    },
    {
      name: 'leyyo cluster',
      file: 'cluster.schema.json',
      format: 'yaml',
      fileMatch: ['**/cluster.yaml'],
    },
  ],
};
const SCHEMAS = 'node_modules/@leyyo/cli-schemas';

/** A package with a `@Settings` class and, unless `hasSchemas` is false, the schemas installed. */
function project(files: Readonly<Record<string, string>> = {}, hasSchemas = true): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales', type: 'module' }),
    'src/price.settings.ts': [
      "import { Field, Settings } from '@leyyo/core';",
      "@Settings('com.acme.sales.PriceSettings')",
      'export class PriceSettings {',
      "  @Field('leyyo.core.Integer') roundTo = 2;",
      "  @Field('leyyo.core.PlainText') currency = 'EUR';",
      '}',
      '',
    ].join('\n'),
    ...(hasSchemas
      ? {
          [`${SCHEMAS}/package.json`]: JSON.stringify({ name: '@leyyo/cli-schemas' }),
          [`${SCHEMAS}/dist/assets/schemas/catalog.json`]: JSON.stringify(CATALOG),
          [`${SCHEMAS}/dist/assets/schemas/settings.schema.json`]: JSON.stringify({
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            type: 'object',
            additionalProperties: { type: 'object' },
          }),
        }
      : {}),
    ...files,
  }).path;
}

const read = (root: string, file: string): string => fs.readFileSync(path.join(root, file), 'utf8');
const json = (root: string, file: string): Record<string, unknown> =>
  JSON.parse(read(root, file)) as Record<string, unknown>;

describe('[17.1] leyyo editor', () => {
  test('[17.1.1] writes tasks, run configurations and schema mappings for both editors', () => {
    const root = project();
    const result = editorFiles.write(root);
    testMatch.same(result.notes, []);
    assert.ok(result.written.includes('.vscode/tasks.json'));
    assert.ok(result.written.includes('.idea/jsonSchemas.xml'));
    const tasks = json(root, '.vscode/tasks.json');
    testMatch.same(
      (tasks['tasks'] as { label: string; command: string }[]).map(
        (t) => `${t.label}: ${t.command}`,
      ),
      [
        'leyyo commit: leyyo commit "${input:leyyoMessage}"',
        'leyyo bump: leyyo bump',
        'leyyo publish: leyyo publish',
        'leyyo-all show: leyyo-all show',
        'leyyo-all pull: leyyo-all pull',
        'leyyo-all check: leyyo-all check',
        'leyyo-all publish: leyyo-all publish',
      ],
    );
    testMatch.like(tasks['inputs'], [{ id: 'leyyoMessage', type: 'promptString' }]);
    const settings = json(root, '.vscode/settings.json');
    testMatch.same(settings['json.schemas'], [
      {
        fileMatch: ['**/src/assets/i18n/*.json'],
        url: `./${SCHEMAS}/dist/assets/schemas/texts.schema.json`,
      },
      {
        fileMatch: ['**/src/assets/settings/*.json'],
        url: './node_modules/.cache/leyyo/settings.schema.json',
      },
    ]);
    testMatch.same(settings['yaml.schemas'], {
      [`./${SCHEMAS}/dist/assets/schemas/cluster.schema.json`]: ['**/cluster.yaml'],
    });
    // The project's own settings: the FQN of its class, each field typed by its default.
    testMatch.like(json(root, 'node_modules/.cache/leyyo/settings.schema.json'), {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      properties: {
        'com.acme.sales.PriceSettings': {
          type: 'object',
          properties: {
            roundTo: { type: 'number', description: 'leyyo.core.Integer' },
            currency: { type: 'string' },
          },
          additionalProperties: false,
        },
      },
    });
    const commit = read(root, '.idea/runConfigurations/leyyo_commit.xml');
    assert.ok(commit.includes('name="leyyo commit" type="ShConfigurationType"'));
    assert.ok(commit.includes('leyyo commit &quot;$message&quot;'));
    assert.equal(fs.readdirSync(path.join(root, '.idea/runConfigurations')).length, 7);
    const xml = read(root, '.idea/jsonSchemas.xml');
    assert.equal(xml.match(/<entry key="leyyo /g)?.length, 3);
    assert.ok(xml.includes('value="node_modules/.cache/leyyo/settings.schema.json"'));
  });

  test('[17.1.2] merges into the files of the developer and changes nothing the second time', () => {
    const root = project({
      '.vscode/tasks.json': JSON.stringify({
        version: '2.0.0',
        tasks: [
          { label: 'mine', type: 'shell', command: 'echo mine' },
          { label: 'leyyo bump', type: 'shell', command: 'old' },
        ],
      }),
      '.vscode/settings.json': JSON.stringify({
        'editor.tabSize': 2,
        'json.schemas': [{ fileMatch: ['x.json'], url: './x.schema.json' }],
      }),
      '.idea/jsonSchemas.xml': [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<project version="4">',
        '  <component name="JsonSchemaMappingsProjectConfiguration">',
        '    <state>',
        '      <map>',
        '        <entry key="mine">',
        '          <value><SchemaInfo><option name="name" value="mine" /></SchemaInfo></value>',
        '        </entry>',
        '      </map>',
        '    </state>',
        '  </component>',
        '</project>',
        '',
      ].join('\n'),
    });
    editorFiles.write(root);
    const tasks = json(root, '.vscode/tasks.json')['tasks'] as { label: string; command: string }[];
    assert.equal(tasks[0]?.label, 'mine');
    assert.equal(tasks.filter((t) => t.label === 'leyyo bump').length, 1);
    assert.equal(tasks.find((t) => t.label === 'leyyo bump')?.command, 'leyyo bump');
    const settings = json(root, '.vscode/settings.json');
    assert.equal(settings['editor.tabSize'], 2);
    const urls = (settings['json.schemas'] as { url: string }[]).map((s) => s.url);
    assert.equal(urls[0], './x.schema.json');
    assert.equal(urls.length, 3);
    const xml = read(root, '.idea/jsonSchemas.xml');
    assert.ok(xml.includes('<entry key="mine">'));
    testMatch.same(editorFiles.write(root), { written: [], notes: [] });
  });

  test('[17.1.3] a file with comments, no schemas installed and one editor asked', () => {
    const commented = '// mine\n{ "editor.tabSize": 2 }\n';
    const root = project({ '.vscode/settings.json': commented }, false);
    const result = editorFiles.write(root, { isVscode: true });
    assert.equal(fs.existsSync(path.join(root, '.idea')), false);
    assert.equal(read(root, '.vscode/settings.json'), commented);
    testMatch.same(result.written, ['.vscode/tasks.json']);
    assert.equal(result.notes.length, 1);
    assert.match(result.notes[0] ?? '', /@leyyo\/cli-schemas is not installed/);
  });

  test('[17.1.4] leyyo editor writes the editor whose folder exists', async () => {
    const root = project({ '.idea/.gitkeep': '' });
    await cli.one(['editor'], root, quiet);
    assert.equal(fs.existsSync(path.join(root, '.vscode')), false);
    assert.ok(fs.existsSync(path.join(root, '.idea/runConfigurations/leyyo_all_show.xml')));
  });

  test('[17.1.5] the plugin of @leyyo/cli-ts in the tsconfig and the TypeScript of the project in VS Code', () => {
    const base = [
      '// Shared by every workspace.',
      '{',
      '  "compilerOptions": {',
      '    // With nodenext, moduleResolution becomes nodenext as well.',
      '    "module": "nodenext"',
      '  }',
      '}',
      '',
    ].join('\n');
    const root = project({
      'tsconfig.base.json': base,
      'tsconfig.json': '{ "extends": "./tsconfig.base.json" }\n',
      'node_modules/@leyyo/cli-ts/package.json': JSON.stringify({ name: '@leyyo/cli-ts' }),
      '.vscode/settings.json': JSON.stringify({ 'typescript.tsdk': 'custom/lib' }),
    });
    const result = editorFiles.write(root, { isVscode: true });
    assert.equal(
      read(root, 'tsconfig.base.json'),
      base.replace(
        '"compilerOptions": {\n',
        '"compilerOptions": {\n    "plugins": [{ "name": "@leyyo/cli-ts" }],\n',
      ),
    );
    assert.equal(read(root, 'tsconfig.json'), '{ "extends": "./tsconfig.base.json" }\n');
    const settings = json(root, '.vscode/settings.json');
    assert.equal(settings['typescript.tsdk'], 'custom/lib');
    assert.equal(settings['typescript.enablePromptUseWorkspaceTsdk'], true);
    assert.equal(result.written.filter((f) => f === '.vscode/settings.json').length, 1);
    testMatch.same(editorFiles.write(root, { isVscode: true }), { written: [], notes: [] });
    // A tsconfig with plugins of its own is left to the developer.
    const other = project({
      'tsconfig.json': '{ "compilerOptions": {\n  "plugins": [] } }\n',
      'node_modules/@leyyo/cli-ts/package.json': JSON.stringify({ name: '@leyyo/cli-ts' }),
    });
    const notes = editorFiles.write(other, { isIdea: true }).notes;
    assert.ok(notes.some((n) => n.includes('tsconfig.json: add { "name": "@leyyo/cli-ts" }')));
    assert.equal(fs.existsSync(path.join(other, '.vscode')), false);
  });
});
