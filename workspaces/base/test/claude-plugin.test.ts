import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { leyyoMcp } from '@leyyo/cli';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PLUGIN = path.join(ROOT, 'plugins/leyyo');
const LAUNCHER = path.join(PLUGIN, 'bin/leyyo-mcp.mjs');
const read = (file: string): string => fs.readFileSync(file, 'utf8');

/** The rows of the "Not NestJS" table of a document. */
const table = (text: string): string[] => text.split('\n').filter((line) => line.startsWith('|'));

describe('the plugin for Claude Code (plugins/leyyo)', () => {
  test('[cli-t998] its skills name only tools of leyyo mcp and say of NestJS what AGENTS.md of a new application says; the marketplace points to it', () => {
    const skills = fs.readdirSync(path.join(PLUGIN, 'skills')).sort();
    testMatch.same(skills, ['leyyo', 'nest-to-leyyo']);
    const tools = new Set(leyyoMcp.tools.map((t) => t.name));
    for (const skill of skills) {
      const text = read(path.join(PLUGIN, 'skills', skill, 'SKILL.md'));
      assert.ok(text.startsWith(`---\nname: ${skill}\ndescription: `), skill);
      const unknown = (text.match(/\bleyyo_[a-z]+\b/g) ?? []).filter((name) => !tools.has(name));
      testMatch.same(unknown, []);
    }
    const agents = read(path.join(ROOT, 'workspaces/base/src/assets/templates/app/AGENTS.md.tpl'));
    const rows = table(read(path.join(PLUGIN, 'skills/leyyo/SKILL.md')));
    assert.ok(rows.length > 2);
    testMatch.same(rows, table(agents));
    const market = JSON.parse(read(path.join(ROOT, '.claude-plugin/marketplace.json'))) as {
      plugins: { name: string; source: string }[];
    };
    const [plugin] = market.plugins;
    assert.ok(plugin !== undefined);
    assert.equal(path.resolve(ROOT, plugin.source), PLUGIN);
    const manifest = JSON.parse(read(path.join(PLUGIN, '.claude-plugin/plugin.json'))) as {
      name: string;
    };
    assert.equal(manifest.name, plugin.name);
  });

  test('[cli-t999] its server is the runner installed in the project CLAUDE_PROJECT_DIR names, from any working directory; without one it says what to install', async () => {
    const project = testKit.tempFolder({}).path;
    const env = { ...process.env, CLAUDE_PROJECT_DIR: path.join(project, 'services/orders') };
    fs.mkdirSync(env.CLAUDE_PROJECT_DIR, { recursive: true });
    const missing = spawnSync(process.execPath, [LAUNCHER], {
      cwd: os.tmpdir(),
      env,
      encoding: 'utf8',
    });
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout, '');
    assert.match(missing.stderr, /npm install --save-dev @leyyo\/cli-runner/);

    // A runner in the root of the monorepo: it tells how it was started.
    const bin = path.join(project, 'node_modules/@leyyo/cli-runner/bin/leyyo.js');
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(path.join(bin, '../../package.json'), '{"type":"module"}');
    fs.writeFileSync(
      bin,
      'console.log(JSON.stringify([process.argv.slice(2), process.cwd()]));process.stdin.resume();',
    );
    const child = spawn(process.execPath, [LAUNCHER], { cwd: os.tmpdir(), env });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    // The server ends with its input, as an MCP client stops it.
    child.stdin.end();
    await new Promise((resolve) => child.once('close', resolve));
    testMatch.same(JSON.parse(out), [['mcp'], fs.realpathSync(env.CLAUDE_PROJECT_DIR)]);
  });
});
