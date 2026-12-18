import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { cli, dependencyInfo, updateDependencies } from '@leyyo/cli';
import { RegistryShell } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
});

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};

/**
 * A monorepo with a workspace `base` (`@acme/base`, linked in node_modules) that names
 * `@leyyo/core` and `@leyyo/server`; `@leyyo/core` is installed twice (hoisted and nested).
 */
function makeRepo(): string {
  const root = testKit.tempFolder({}).path;
  write(path.join(root, 'package.json'), {
    name: 'acme-mono',
    private: true,
    workspaces: ['workspaces/base'],
    devDependencies: { prettier: '^3.0.0' },
  });
  write(path.join(root, 'workspaces/base/package.json'), {
    name: '@acme/base',
    version: '1.0.0',
    peerDependencies: { '@leyyo/core': '^4.1.33', '@leyyo/server': '^4.1.21' },
    devDependencies: { '@leyyo/core': '^4.1.33', '@leyyo/types': '*' },
  });
  const modules = path.join(root, 'node_modules');
  write(path.join(modules, '@leyyo/core/package.json'), { name: '@leyyo/core', version: '4.1.33' });
  write(path.join(modules, '@leyyo/server/package.json'), {
    name: '@leyyo/server',
    version: '4.1.21',
  });
  write(path.join(modules, '@leyyo/server/node_modules/@leyyo/core/package.json'), {
    name: '@leyyo/core',
    version: '4.1.20',
  });
  write(path.join(modules, 'prettier/package.json'), { name: 'prettier', version: '3.0.0' });
  fs.mkdirSync(path.join(modules, '@acme'), { recursive: true });
  fs.symlinkSync(path.join(root, 'workspaces/base'), path.join(modules, '@acme/base'));
  return root;
}

const LATEST = { '@leyyo/core': '5.0.1', '@leyyo/server': '4.1.21' };

describe('dependencies', () => {
  test('[cli-t122] info: ranges, copies, the registry version, old ranges and second copies', () => {
    const root = makeRepo();
    const infos = dependencyInfo(new RegistryShell(LATEST), root);
    testMatch.same(
      infos.map((i) => i.name),
      ['@leyyo/core', '@leyyo/server', '@leyyo/types'],
    );
    const [core, server, types] = infos;
    testMatch.same(core?.uses, [
      { file: 'workspaces/base/package.json', kind: 'peerDependencies', range: '^4.1.33' },
      { file: 'workspaces/base/package.json', kind: 'devDependencies', range: '^4.1.33' },
    ]);
    testMatch.same(core?.copies.map((c) => c.version).sort(), ['4.1.20', '4.1.33']);
    assert.equal(core?.latest, '5.0.1');
    assert.equal(core.isOutdated, true);
    assert.equal(core.isDuplicate, true);
    assert.equal(server?.isOutdated, false);
    assert.equal(server.isDuplicate, false);
    // Not in the registry and named only as a link: nothing to raise.
    assert.equal(types?.latest, undefined);
    assert.equal(types?.isOutdated, false);
  });

  test('[cli-t123] info: the scope and the registry are passed on; own packages are not asked', () => {
    const root = makeRepo();
    const shell = new RegistryShell({ '@acme/base': '9.9.9' });
    const infos = dependencyInfo(shell, root, { scope: '@acme', registry: 'http://r' });
    testMatch.same(
      infos.map((i) => [i.name, i.isOwn]),
      [['@acme/base', true]],
    );
    testMatch.same(shell.asked, []);
    dependencyInfo(shell, root, { registry: 'http://r' });
    testMatch.same(shell.asked[0], [
      'view',
      '@leyyo/core',
      'version',
      '--loglevel',
      'error',
      '--registry',
      'http://r',
    ]);
  });

  test('[cli-t124] update raises old ranges, keeps links, writes and installs', () => {
    const root = makeRepo();
    const shell = new RegistryShell(LATEST);
    const file = path.join(root, 'workspaces/base/package.json');
    const before = fs.readFileSync(file, 'utf8');
    const planned = updateDependencies(shell, root, { isDryRun: true });
    testMatch.same(
      planned.map((c) => `${c.kind} ${c.name} ${c.range} → ${c.next}`),
      [
        'peerDependencies @leyyo/core ^4.1.33 → ^5.0.1',
        'devDependencies @leyyo/core ^4.1.33 → ^5.0.1',
      ],
    );
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    testMatch.same(shell.commands, []);
    updateDependencies(shell, root);
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      Record<string, string>
    >;
    testMatch.same(json['peerDependencies'], {
      '@leyyo/core': '^5.0.1',
      '@leyyo/server': '^4.1.21',
    });
    testMatch.same(json['devDependencies'], { '@leyyo/core': '^5.0.1', '@leyyo/types': '*' });
    testMatch.same(shell.commands, ['npm install']);
    testMatch.same(updateDependencies(shell, root), []);
    testMatch.same(shell.commands, ['npm install']);
  });

  test('[cli-t125] leyyo info and leyyo update run as commands', async () => {
    const root = makeRepo();
    const shell = new RegistryShell(LATEST);
    await cli.one(['info'], root, shell);
    await cli.one(['update', '--no-install'], root, shell);
    testMatch.same(shell.commands, []);
    assert.ok(
      fs
        .readFileSync(path.join(root, 'workspaces/base/package.json'), 'utf8')
        .includes('"@leyyo/core": "^5.0.1"'),
    );
    await assert.rejects(cli.one(['info', '--registry', 'nope'], root, shell), { message: /nope/ });
  });

  test('[cli-t126] a newer version inside a range is not outdated: nothing to raise', () => {
    const root = makeRepo();
    const shell = new RegistryShell({ '@leyyo/core': '4.1.44', '@leyyo/server': '4.1.21' });
    assert.equal(
      dependencyInfo(shell, root).find((i) => i.name === '@leyyo/core')?.isOutdated,
      false,
    );
    testMatch.same(updateDependencies(shell, root, { isDryRun: true }), []);
  });

  test('[cli-t816] update raises the packages together and holds back one whose peers would not fit', () => {
    /** A registry whose versions name their peers. */
    class PeerShell extends RegistryShell {
      constructor(
        latest: Readonly<Record<string, string>>,
        private readonly _peers: Readonly<Record<string, Readonly<Record<string, string>>>>,
      ) {
        super(latest);
      }

      override capture(command: string, args: readonly string[]): string {
        if (args[2] === 'peerDependencies') {
          this.asked.push([...args]);
          return JSON.stringify(this._peers[args[1] ?? ''] ?? {});
        }
        return super.capture(command, args);
      }
    }
    const latest = { '@leyyo/core': '5.0.1', '@leyyo/server': '5.0.0' };
    const fitting = makeRepo();
    const together = updateDependencies(
      new PeerShell(latest, { '@leyyo/server@5.0.0': { '@leyyo/core': '^5.0.0' } }),
      fitting,
      { isInstall: false },
    );
    testMatch.same(
      together.map((c) => `${c.kind} ${c.name} → ${c.next} ${String(c.misfits)}`),
      [
        'peerDependencies @leyyo/core → ^5.0.1 undefined',
        'devDependencies @leyyo/core → ^5.0.1 undefined',
        'peerDependencies @leyyo/server → ^5.0.0 undefined',
      ],
    );
    const ahead = makeRepo();
    const file = path.join(ahead, 'workspaces/base/package.json');
    const held = updateDependencies(
      new PeerShell(latest, { '@leyyo/server@5.0.0': { '@leyyo/core': '^6.0.0' } }),
      ahead,
      { isInstall: false },
    );
    testMatch.same(
      held.filter((c) => c.misfits !== undefined).map((c) => [c.name, c.misfits]),
      [['@leyyo/server', ['@leyyo/core ^6.0.0, the project gets 5.0.1']]],
    );
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      Record<string, string>
    >;
    testMatch.same(json['peerDependencies'], {
      '@leyyo/core': '^5.0.1',
      '@leyyo/server': '^4.1.21',
    });
  });
});
