import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { defineHost, getFqn, logger, registry, setFqn, stereotypes, tasks } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import {
  CATALOG_OUT,
  CATALOG_TASK,
  catalogTask,
  leyyoMcp,
  runtimeCatalog,
  type CatalogCore,
  type CatalogHostCore,
  type McpContext,
  type RuntimeDecorator,
  type RuntimeStereotype,
  type Shell,
} from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

// What a transport package defines when the application loads it: a host, a method decorator, an alias of it and a decorator that cannot stand beside it.
const gateDef = defineHost<{ readonly path: string }>({
  fqn: 'test.catalog.Gate',
  context: 'http',
});
const Gate = gateDef.factory((route: string) => gateDef.decorate({ path: route }));
const openDef = registry.define<{ readonly method: string }>({
  fqn: 'test.catalog.Open',
  targets: ['method'],
  tags: ['route'],
  requiresClass: [gateDef],
});
// Made at run time by a helper: the sources of a package never write it as a definition.
const [getDef] = ['Get'].map((name) =>
  openDef.alias({ fqn: `test.catalog.${name}`, defaults: { method: name.toUpperCase() } }),
);
const closedDef = registry.define({ fqn: 'test.catalog.Closed', targets: ['method'] });
closedDef.conflicts(openDef);

@Gate('/north')
class NorthGate {}
setFqn(NorthGate, 'test.catalog.NorthGate');

const core: CatalogCore = { registry, stereotypes, getFqn };
const hostCore: CatalogHostCore = { ...core, tasks };

/** The environment the task reads its file from (`process.env` in the application). */
const shared: NodeJS.ProcessEnv = { LEYYO_TASK: CATALOG_TASK, [CATALOG_OUT]: 'unset' };

/** A shell that runs the task in this process, as the application would after its lock. */
class TaskShell implements Shell {
  readonly runs: string[] = [];
  readonly envs: NodeJS.ProcessEnv[] = [];

  capture(
    command: string,
    args: readonly string[],
    cwd: string,
    _timeoutMs?: number,
    env?: NodeJS.ProcessEnv,
  ): string {
    if (command !== 'npm') {
      // No git: the root is the folder with the package.json.
      throw new RangeError(`${command} is not here`);
    }
    this.runs.push(`${path.basename(cwd)}: ${[command, ...args].join(' ')}`);
    this.envs.push(env ?? {});
    if (env !== undefined) {
      shared[CATALOG_OUT] = env[CATALOG_OUT];
      void tasks.find(CATALOG_TASK)?.run([], new AbortController().signal);
    }
    return '';
  }

  run(command: string, args: readonly string[], cwd: string): void {
    this.runs.push(`${path.basename(cwd)}: ${[command, ...args].join(' ')}`);
  }
}

/** An application `api` with a start script, built or not. */
function makeApp(isBuilt = true): string {
  return testKit.tempFolder({
    'package.json': JSON.stringify({
      name: '@acme/api',
      keywords: ['x-bare-app'],
      scripts: { build: 'tsc', start: 'node dist/main.js' },
    }),
    ...(isBuilt ? { 'dist/main.js': '' } : {}),
  }).path;
}

describe('the catalog of the running application (cli-417)', () => {
  test('[cli-t836] collects the decorators, aliases and conflicts of the registry and what carries each stereotype', () => {
    const catalog = catalogTask.collect(core);
    const own = catalog.decorators.filter((d) => d.fqn.startsWith('test.catalog.'));
    testMatch.same(
      own.map((d) => d.fqn),
      ['test.catalog.Closed', 'test.catalog.Gate', 'test.catalog.Get', 'test.catalog.Open'],
    );
    const byFqn = (fqn: string): RuntimeDecorator | undefined => own.find((d) => d.fqn === fqn);
    testMatch.like(byFqn('test.catalog.Gate'), {
      category: 'host',
      targets: ['class'],
      stereotype: 'host',
    });
    testMatch.like(byFqn('test.catalog.Get'), {
      aliasOf: 'test.catalog.Open',
      targets: ['method'],
      tags: ['route'],
      requiresClass: ['test.catalog.Gate'],
    });
    testMatch.same(byFqn('test.catalog.Closed')?.conflicts, ['test.catalog.Open']);
    assert.equal(getDef?.fqn, 'test.catalog.Get');
    const hosts = catalog.stereotypes.find((s) => s.kind === 'host');
    assert.equal(hosts?.description, stereotypes.info('host').description);
    testMatch.same(
      hosts.targets.filter((t) => t.name.startsWith('test.catalog.')),
      [{ name: 'test.catalog.NorthGate' }],
    );
    // A core that does not list its FQNs gives a catalog without them; one that does, sorted.
    assert.equal(catalog.fqns, undefined);
    testMatch.same(catalogTask.collect({ ...core, knownFqns: () => ['b.Two', 'a.One'] }).fqns, [
      'a.One',
      'b.Two',
    ]);
  });

  test('[cli-t837] the start script runs as the task cli.catalog; a part is narrowed by a text; a missing build and missing FQNs fail clearly', async () => {
    const load = (): Promise<CatalogHostCore> => Promise.resolve(hostCore);
    assert.equal(await catalogTask.install({}, ['node', 'main.js'], '.', load), false);
    assert.equal(await catalogTask.install(shared, ['node', '/x/npm-cli.js'], '.', load), false);
    assert.equal(await catalogTask.install(shared, ['node', 'dist/main.js'], '.', load), true);
    const root = makeApp();
    const shell = new TaskShell();
    const catalog = runtimeCatalog.read(shell, root);
    testMatch.same(
      shell.runs.map((r) => r.replace(/^[^:]+: /, '')),
      ['npm run start'],
    );
    const [env] = shell.envs;
    assert.equal(env?.['LEYYO_TASK'], CATALOG_TASK);
    assert.match(env['NODE_OPTIONS'] ?? '', /--import=file:\/\/\S+\/explain-hook\.(ts|js)$/);
    // The folder of the answer is removed.
    assert.equal(fs.existsSync(path.dirname(env[CATALOG_OUT] ?? '')), false);
    testMatch.same(
      (runtimeCatalog.part(catalog, 'decorators', 'CATALOG.G') as RuntimeDecorator[]).map(
        (d) => d.fqn,
      ),
      ['test.catalog.Gate', 'test.catalog.Get'],
    );
    testMatch.same(
      (runtimeCatalog.part(catalog, 'stereotypes', 'northgate') as RuntimeStereotype[]).map((s) => [
        s.kind,
        s.targets.map((t) => t.name),
      ]),
      [['host', ['test.catalog.NorthGate']]],
    );
    testMatch.same(runtimeCatalog.part({ ...catalog, fqns: ['a.One', 'b.Two'] }, 'fqns', 'two'), [
      'b.Two',
    ]);
    assert.equal(
      testTool.codeOf(() => runtimeCatalog.part(catalog, 'fqns')),
      'leyyo.cli.catalog.no-fqns',
    );
    assert.equal(
      testTool.codeOf(() => runtimeCatalog.read(new TaskShell(), makeApp(false))),
      'leyyo.cli.catalog.not-built',
    );
    const built = new TaskShell();
    runtimeCatalog.read(built, makeApp(false), { isBuild: true });
    testMatch.same(
      built.runs.map((r) => r.replace(/^[^:]+: /, '')),
      ['npm run build', 'npm run start'],
    );
  });

  test('[cli-t838] leyyo mcp answers a part of the catalog with leyyo_catalog and refuses an unknown part', async () => {
    await catalogTask.install(shared, ['node', 'dist/main.js'], '.', () =>
      Promise.resolve(hostCore),
    );
    const root = makeApp();
    const ctx: McpContext = {
      pwd: root,
      root,
      shell: new TaskShell(),
      registries: {},
      version: '1.2.3',
    };
    const answered = leyyoMcp.call(ctx, 'leyyo_catalog', {
      part: 'decorators',
      contains: 'test.catalog.Closed',
    });
    assert.notEqual(answered.isError, true);
    const [content] = answered.content;
    testMatch.like(JSON.parse(content?.type === 'text' ? content.text : 'null'), [
      { fqn: 'test.catalog.Closed', conflicts: ['test.catalog.Open'] },
    ]);
    const refused = leyyoMcp.call(ctx, 'leyyo_catalog', { part: 'routes' });
    assert.equal(refused.isError, true);
    const [reason] = refused.content;
    assert.match(reason?.type === 'text' ? reason.text : '', /No catalog part routes/);
  });
});
