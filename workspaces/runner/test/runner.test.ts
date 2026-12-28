import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, packageGuard, type DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { run } from '@leyyo/cli-runner';
import pkg from '../package.json' with { type: 'json' };
import { makeCluster } from '../../base/test/fixture.ts';

afterEach(() => {
  logger.$testReset();
});

describe('run', () => {
  test('[cli-t357] help lists the commands of leyyo and leyyo-all', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      assert.equal(await run('one', ['help'], '/'), 0);
      assert.equal(await run('all', ['--help'], '/'), 0);
      const [help, all] = write.mock.calls.map(([text]) => String(text));
      assert.match(help ?? '', /^leyyo <command> \[flags\]\n\nCreate\n {2}new /);
      assert.match(all ?? '', /^leyyo-all <command> \[flags\]\n[^]*\n {2}publish +\S/);
    } finally {
      write.mockRestore();
    }
  });

  test('[cli-t358] a command runs in the project of the folder; a failure answers 1', async () => {
    const { pwd } = makeCluster({ 'core-mono': [{ name: 'core', version: '4.1.0' }] });
    const lines = logger.$testCapture();
    assert.equal(await run('one', ['stage', 'first', 'release'], pwd('core-mono')), 0);
    testMatch.like(lines.at(-1), { message: 'staged', fields: { message: 'first release' } });
    assert.equal(await run('all', ['nope'], pwd('core-mono')), 1);
    testMatch.like(lines.at(-1), { level: 'error', message: 'command failed' });
    assert.equal(await run('one', ['unstage'], '/'), 1);
  });

  test('[cli-t1137] --version alone prints the installed version, outside a project too; after a command it is refused as any unknown flag', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      assert.equal(await run('one', ['--version'], '/'), 0);
      assert.equal(await run('all', ['--version'], '/'), 0);
      testMatch.same(
        write.mock.calls.map(([text]) => text),
        [`${pkg.version}\n`, `${pkg.version}\n`],
      );
    } finally {
      write.mockRestore();
    }
    const { pwd } = makeCluster({ 'core-mono': [{ name: 'core', version: '4.1.0' }] });
    logger.$testCapture();
    assert.equal(await run('one', ['status', '--version'], pwd('core-mono')), 1);
  });
});

describe('one copy per process', () => {
  test('[cli-t359] importing the package again throws a duplicate-package error with its name', async () => {
    assert.equal(packageGuard.has('@leyyo/cli-runner'), true);
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    packageGuard.$testReset('@leyyo/cli');
    const error = await testTool.rejectionOf(import('@leyyo/cli-runner'));
    assert.equal((error as DeveloperError).code, 'leyyo.core.package.duplicate');
    assert.equal((error as DeveloperError).params['packageName'], '@leyyo/cli-runner');
  });
});
