import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { packageGuard, type DeveloperError } from '@leyyo/core';
import '@leyyo/cli';

describe('[2.1] one copy per process', () => {
  it('[2.1.1] the key is set on globalThis under the shared symbol', () => {
    expect((globalThis as Record<symbol, unknown>)[Symbol.for('@leyyo/cli/registry')]).toBe(true);
    expect(packageGuard.has('@leyyo/cli')).toBe(true);
  });

  it('[2.1.2] importing the package again throws a duplicate-package error with its name', async () => {
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    const error = await import('@leyyo/cli').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as DeveloperError).code).toBe('leyyo.core.package.duplicate');
    expect((error as DeveloperError).params['packageName']).toBe('@leyyo/cli');
  });

  it('[2.1.3] depends on no other workspace but the light manifest reader, which build uses alone', () => {
    const json = (file: string): Record<string, Record<string, string> | undefined> =>
      JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8')) as Record<
        string,
        Record<string, string> | undefined
      >;
    const root = json('../../../package.json') as unknown as { readonly workspaces: string[] };
    const names = new Set(
      root.workspaces.map((w) => String(json(`../../../${w}/package.json`)['name'] as unknown)),
    );
    const workspacesOf = (file: string): string[] => {
      const pkg = json(file);
      return Object.keys({ ...pkg['peerDependencies'], ...pkg['dependencies'] }).filter((n) =>
        names.has(n),
      );
    };
    expect(workspacesOf('../package.json')).toEqual(['@leyyo/cli-manifest']);
    expect(workspacesOf('../../build/package.json')).toEqual(['@leyyo/cli-manifest']);
  });
});
