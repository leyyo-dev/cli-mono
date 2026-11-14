import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { guardSuite } from '@leyyo/test/vitest';

guardSuite(2, '@leyyo/cli-manifest', () => import('@leyyo/cli-manifest'));

describe('[2.1] one copy per process', () => {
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
