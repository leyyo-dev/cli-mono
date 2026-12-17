import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { agentContext, cli } from '@leyyo/cli';
import { RegistryShell } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
});

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`);
};

/** Installs `name` at `version` into the root's node_modules, with a `dist/llms.md` or not. */
function install(root: string, name: string, version: string, hasDocs = true): void {
  const dir = path.join(root, 'node_modules', name);
  write(path.join(dir, 'package.json'), { name, version });
  if (hasDocs) {
    write(path.join(dir, 'dist/llms.md'), `# ${name}\n`);
  }
}

/** An application that names @leyyo/core and @leyyo/server; core ships docs, server does not. */
function makeApp(agents?: string): string {
  const root = testKit.tempFolder({}).path;
  write(path.join(root, 'package.json'), {
    name: 'acme-api',
    private: true,
    keywords: ['x-bare-app'],
    dependencies: { '@leyyo/core': '^5.0.0', '@leyyo/server': '^5.0.0' },
  });
  install(root, '@leyyo/core', '5.0.1');
  install(root, '@leyyo/server', '5.0.2', false);
  install(root, '@leyyo/types', '5.0.3');
  if (agents !== undefined) {
    write(path.join(root, 'AGENTS.md'), agents);
  }
  return root;
}

const read = (root: string): string => fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');

describe('agentContext', () => {
  test('[cli-t794] lists the llms.md of the named and installed packages between the markers', () => {
    const root = makeApp(
      '# acme\n\n<!-- leyyo:llms:start -->\nold\n<!-- leyyo:llms:end -->\n\n## After\n',
    );
    testMatch.same(
      agentContext.docs(root).map((d) => `${d.name} ${d.version} ${d.file}`),
      ['@leyyo/core 5.0.1 node_modules/@leyyo/core/dist/llms.md'],
    );
    const result = agentContext.refresh(root);
    assert.equal(result?.isChanged, true);
    const text = read(root);
    assert.ok(text.startsWith('# acme\n\n<!-- leyyo:llms:start -->\n'));
    assert.ok(text.includes('- `@leyyo/core` 5.0.1: `node_modules/@leyyo/core/dist/llms.md`'));
    assert.ok(text.endsWith('<!-- leyyo:llms:end -->\n\n## After\n'));
    assert.ok(!text.includes('old'));
    assert.ok(!text.includes('@leyyo/server'));
    assert.ok(!text.includes('@leyyo/types'));
    assert.equal(agentContext.refresh(root)?.isChanged, false);
  });

  test('[cli-t795] appends the list when the markers are missing; no AGENTS.md, no file', () => {
    const root = makeApp('# acme\n');
    agentContext.refresh(root);
    assert.match(
      read(root),
      /^# acme\n\n<!-- leyyo:llms:start -->\n[\s\S]*<!-- leyyo:llms:end -->\n$/,
    );
    const bare = makeApp();
    assert.equal(agentContext.refresh(bare), undefined);
    assert.equal(fs.existsSync(path.join(bare, 'AGENTS.md')), false);
    assert.ok(agentContext.withList('', []).includes('No `@leyyo/*` package'));
  });

  test('[cli-t796] leyyo add and leyyo update refresh the list; a dry run does not', async () => {
    const root = makeApp('# acme\n');
    const shell = new RegistryShell({ '@leyyo/sql': '5.1.0' }, () => {
      install(root, '@leyyo/sql', '5.1.0');
    });
    await cli.one(['add', '@leyyo/sql'], root, shell);
    assert.ok(read(root).includes('- `@leyyo/sql` 5.1.0: `node_modules/@leyyo/sql/dist/llms.md`'));
    fs.rmSync(path.join(root, 'node_modules/@leyyo/sql'), { recursive: true });
    await cli.one(['update', '--dry-run'], root, shell);
    assert.ok(read(root).includes('@leyyo/sql'));
    await cli.one(['update', '--no-install'], root, shell);
    assert.ok(!read(root).includes('@leyyo/sql'));
    assert.ok(read(root).includes('@leyyo/core'));
  });
});
