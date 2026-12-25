import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { cli, nodeShell } from '@leyyo/cli';
import { FakeShell, makeCluster } from './fixture.ts';

/** Runs `work` as if on Windows. */
const onWindows = async (work: () => Promise<void>): Promise<void> => {
  const own = Object.getOwnPropertyDescriptor(process, 'platform') ?? {};
  Object.defineProperty(process, 'platform', { ...own, value: 'win32' });
  try {
    await work();
  } finally {
    Object.defineProperty(process, 'platform', own);
  }
};

describe('Windows outside WSL 2', () => {
  test('[cli-t1015] dev, publish and every npm command say so before they do anything', async () => {
    const { pwd } = makeCluster({ 'core-mono': [{ name: 'core', version: '4.1.30' }] });
    const unsupported = testMatch.error({ code: 'leyyo.cli.platform.unsupported' });
    await onWindows(async () => {
      const shell = new FakeShell();
      await assert.rejects(cli.one(['dev'], pwd('core-mono'), shell), unsupported);
      await assert.rejects(cli.one(['publish', '-m', 'x'], pwd('core-mono'), shell), unsupported);
      await assert.rejects(cli.all(['publish'], pwd('core-mono'), shell), unsupported);
      testMatch.same(shell.runs, []);
      assert.throws(() => nodeShell.capture('npm', ['--version'], pwd('core-mono')), unsupported);
      assert.throws(() => {
        nodeShell.run('npx', ['--version'], pwd('core-mono'));
      }, unsupported);
      // git is a program on Windows.
      assert.match(nodeShell.capture('git', ['--version'], pwd('core-mono')), /^git version/);
    });
    assert.match(nodeShell.capture('npm', ['--version'], pwd('core-mono')), /^\d+\./);
  });
});
