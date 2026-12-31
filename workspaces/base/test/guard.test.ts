import fs from 'node:fs';
import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(2, '@leyyo/cli', () => import('@leyyo/cli'));

describe('one copy per process', () => {
  test('[cli-t195] depends on the light manifest reader, the contract of a sync server and build, which depends on the manifest reader alone', () => {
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
    testMatch.same(workspacesOf('../package.json').sort(), [
      '@leyyo/build',
      '@leyyo/cli-manifest',
      '@leyyo/cli-sync',
    ]);
    testMatch.same(workspacesOf('../../build/package.json'), ['@leyyo/cli-manifest']);
    // A server installs the contract, so it brings nothing of the CLI.
    testMatch.same(workspacesOf('../../sync/package.json'), []);
  });
});
