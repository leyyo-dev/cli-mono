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

  it('[2.1.3] depends on no other workspace: the manifest reader is its own, build depends on it', () => {
    const json = (file: string): Record<string, Record<string, string> | undefined> =>
      JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8')) as Record<
        string,
        Record<string, string> | undefined
      >;
    const base = json('../package.json');
    const names = Object.keys({ ...base['peerDependencies'], ...base['dependencies'] });
    expect(names.filter((n) => n === '@leyyo/build' || n.startsWith('@leyyo/create'))).toEqual([]);
    expect(json('../../build/package.json')['peerDependencies']?.['@leyyo/cli']).toBeDefined();
  });
});
