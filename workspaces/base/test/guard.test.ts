import fs from 'node:fs';
import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(2, '@leyyo/cli', () => import('@leyyo/cli'));

describe('[2.1] one copy per process', () => {
  test('[2.1.3] depends on no other workspace but the light manifest reader, which build uses alone', () => {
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
    testMatch.same(workspacesOf('../package.json'), ['@leyyo/cli-manifest']);
    testMatch.same(workspacesOf('../../build/package.json'), ['@leyyo/cli-manifest']);
  });
});
