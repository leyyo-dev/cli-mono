import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { packageGuard, type DeveloperError } from '@leyyo/core';
import '@leyyo/cli-manifest';

describe('[2.1] one copy per process', () => {
  it('[2.1.1] the key is set on globalThis under the shared symbol', () => {
    expect(
      (globalThis as Record<symbol, unknown>)[Symbol.for('@leyyo/cli-manifest/registry')],
    ).toBe(true);
    expect(packageGuard.has('@leyyo/cli-manifest')).toBe(true);
  });

  it('[2.1.2] importing the package again throws a duplicate-package error with its name', async () => {
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    const error = await import('@leyyo/cli-manifest').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as DeveloperError).code).toBe('leyyo.core.package.duplicate');
    expect((error as DeveloperError).params['packageName']).toBe('@leyyo/cli-manifest');
  });

  it('[2.1.3] stays light: no other workspace and nothing of the CLI engine', () => {
    const pkg = JSON.parse(
      fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as {
      readonly peerDependencies?: Record<string, string>;
      readonly dependencies?: Record<string, string>;
    };
    const names = Object.keys({ ...pkg.peerDependencies, ...pkg.dependencies }).sort();
    expect(names).toEqual(['@leyyo/core', 'ts-morph']);
  });
});
