import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger, packageGuard, type DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { run } from '@leyyo/cli-runner';
import { makeCluster } from '../../base/test/fixture.ts';

afterEach(() => {
  logger.$testReset();
});

describe('[1.1] run', () => {
  it('[1.1.1] help lists the commands of leyyo and leyyo-all', async () => {
    const lines = logger.$testCapture();
    expect(await run('one', ['help'], '/')).toBe(0);
    expect(await run('all', ['--help'], '/')).toBe(0);
    const messages = lines.map((l) => l.message);
    expect(messages[0]).toBe('leyyo <command>');
    expect(messages).toContain('leyyo-all <command>');
    expect(messages).toContain('bump');
    expect(lines.find((l) => l.message === 'publish')?.fields).toHaveProperty('description');
  });

  it('[1.1.2] a command runs in the project of the folder; a failure answers 1', async () => {
    const { pwd } = makeCluster({ 'core-mono': [{ name: 'core', version: '4.1.0' }] });
    const lines = logger.$testCapture();
    expect(await run('one', ['stage', 'first', 'release'], pwd('core-mono'))).toBe(0);
    expect(lines.at(-1)).toMatchObject({ message: 'staged', fields: { message: 'first release' } });
    expect(await run('all', ['nope'], pwd('core-mono'))).toBe(1);
    expect(lines.at(-1)).toMatchObject({ level: 'error', message: 'command failed' });
    expect(await run('one', ['unstage'], '/')).toBe(1);
  });
});

describe('[2.1] one copy per process', () => {
  it('[2.1.1] importing the package again throws a duplicate-package error with its name', async () => {
    expect(packageGuard.has('@leyyo/cli-runner')).toBe(true);
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    packageGuard.$testReset('@leyyo/cli');
    const error = await testTool.rejectionOf(import('@leyyo/cli-runner'));
    expect((error as DeveloperError).code).toBe('leyyo.core.package.duplicate');
    expect((error as DeveloperError).params['packageName']).toBe('@leyyo/cli-runner');
  });
});
