import fs from 'node:fs';
import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(2, '@leyyo/cli-manifest', () => import('@leyyo/cli-manifest'));

describe('one copy per process', () => {
  test('[cli-t334] stays light: of the workspaces only the contract of a sync server, and nothing of the CLI engine', () => {
    const pkg = JSON.parse(
      fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as {
      readonly peerDependencies?: Record<string, string>;
      readonly dependencies?: Record<string, string>;
    };
    const names = Object.keys({ ...pkg.peerDependencies, ...pkg.dependencies }).sort();
    testMatch.same(names, ['@leyyo/cli-sync', '@leyyo/core', 'ts-morph']);
  });
});
