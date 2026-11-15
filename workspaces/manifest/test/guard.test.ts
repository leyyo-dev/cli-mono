import fs from 'node:fs';
import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(2, '@leyyo/cli-manifest', () => import('@leyyo/cli-manifest'));

describe('[2.1] one copy per process', () => {
  test('[2.1.3] stays light: no other workspace and nothing of the CLI engine', () => {
    const pkg = JSON.parse(
      fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as {
      readonly peerDependencies?: Record<string, string>;
      readonly dependencies?: Record<string, string>;
    };
    const names = Object.keys({ ...pkg.peerDependencies, ...pkg.dependencies }).sort();
    testMatch.same(names, ['@leyyo/core', 'ts-morph']);
  });
});
