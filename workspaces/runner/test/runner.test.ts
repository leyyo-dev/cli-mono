import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger, packageGuard, type DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { run } from '@leyyo/cli-runner';
import { makeCluster } from '../../base/test/fixture.ts';

afterEach(() => {
  logger.$testReset();
});

describe('[1.1] run', () => {
  test('[1.1.1] help lists the commands of leyyo and leyyo-all', async () => {
    const lines = logger.$testCapture();
    assert.equal(await run('one', ['help'], '/'), 0);
    assert.equal(await run('all', ['--help'], '/'), 0);
    const messages = lines.map((l) => l.message);
    assert.equal(messages[0], 'leyyo <command>');
    assert.ok(messages.includes('leyyo-all <command>'));
    assert.ok(messages.includes('bump'));
    assert.ok('description' in (lines.find((l) => l.message === 'publish')?.fields ?? {}));
  });

  test('[1.1.2] a command runs in the project of the folder; a failure answers 1', async () => {
    const { pwd } = makeCluster({ 'core-mono': [{ name: 'core', version: '4.1.0' }] });
    const lines = logger.$testCapture();
    assert.equal(await run('one', ['stage', 'first', 'release'], pwd('core-mono')), 0);
    testMatch.like(lines.at(-1), { message: 'staged', fields: { message: 'first release' } });
    assert.equal(await run('all', ['nope'], pwd('core-mono')), 1);
    testMatch.like(lines.at(-1), { level: 'error', message: 'command failed' });
    assert.equal(await run('one', ['unstage'], '/'), 1);
  });
});

describe('[2.1] one copy per process', () => {
  test('[2.1.1] importing the package again throws a duplicate-package error with its name', async () => {
    assert.equal(packageGuard.has('@leyyo/cli-runner'), true);
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    packageGuard.$testReset('@leyyo/cli');
    const error = await testTool.rejectionOf(import('@leyyo/cli-runner'));
    assert.equal((error as DeveloperError).code, 'leyyo.core.package.duplicate');
    assert.equal((error as DeveloperError).params['packageName'], '@leyyo/cli-runner');
  });
});
