import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { packageSearch, type Shell } from '@leyyo/cli';

/** A registry of two packages; `npm pack` writes their tarballs, `tar` is the real one. */
function registryShell(calls: string[][]): Shell {
  const work = testKit.tempFolder({}).path;
  const manifests: Readonly<Record<string, unknown>> = {
    '@leyyo/cache-redis': {
      version: 1,
      package: { name: '@leyyo/cache-redis', version: '2.0.3' },
      fqnPrefix: 'leyyo.cache.redis',
      entries: [
        {
          kind: 'driver',
          name: 'CacheRedis',
          fqn: 'leyyo.cache.redis.CacheRedis',
          doc: 'A cache on Redis.',
          file: 'src/redis.ts',
          line: 1,
          isExported: true,
        },
        { kind: 'config', name: 'Hidden', fqn: 'x.Hidden', file: 'a', line: 1, isExported: false },
      ],
      classes: {},
    },
    '@leyyo/rule-pipe': {
      version: 1,
      package: { name: '@leyyo/rule-pipe', version: '1.4.0' },
      fqnPrefix: 'leyyo.rule',
      entries: [
        {
          kind: 'pipe',
          name: 'Trim',
          fqn: 'leyyo.rule.Trim',
          file: 'a',
          line: 1,
          isExported: true,
        },
        { kind: 'pipe', name: 'ToRedisKey', file: 'a', line: 2, isExported: true },
      ],
      classes: {},
    },
  };
  return {
    capture: (command, args, cwd) => {
      calls.push([command, ...args]);
      if (command === 'tar') {
        return execFileSync('tar', [...args], { cwd })
          .toString()
          .trim();
      }
      if (args[0] === 'search') {
        return JSON.stringify([
          { name: '@leyyo/cache-redis', version: '2.0.3' },
          { name: '@leyyo/rule-pipe', version: '1.4.0' },
          { name: 'leyyo-unrelated', version: '1.0.0' },
          { name: '@leyyo/no-manifest', version: '0.1.0' },
          // Listed through an uplink but not served: its pack fails, the others still come.
          { name: '@leyyo/gone', version: '9.9.9' },
          // The registry's own copy names its version by its dist-tags; it wins over the uplink's.
          { name: '@leyyo/rule-pipe', version: '0.0.1', 'dist-tags': { latest: '1.4.0' } },
        ]);
      }
      if (args.includes('@leyyo/gone@latest')) {
        throw new Error('npm error code E404');
      }
      const destination = args[args.indexOf('--pack-destination') + 1] ?? '';
      const specs = args.slice(1).filter((a) => a.includes('@') && !a.startsWith('-'));
      return JSON.stringify(
        specs.map((spec) => {
          const at = spec.lastIndexOf('@');
          const name = spec.slice(0, at);
          const version =
            name === '@leyyo/rule-pipe'
              ? '1.4.0'
              : name === '@leyyo/cache-redis'
                ? '2.0.3'
                : '0.1.0';
          const dir = path.join(work, name.replace('/', '+'), 'package');
          fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
          fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version }));
          if (manifests[name] !== undefined) {
            fs.writeFileSync(
              path.join(dir, 'dist', 'leyyo.manifest.json'),
              JSON.stringify(manifests[name]),
            );
          }
          const filename = `${name.replace('@', '').replace('/', '-')}-${version}.tgz`;
          execFileSync('tar', [
            '-czf',
            path.join(destination, filename),
            '-C',
            path.dirname(dir),
            'package',
          ]);
          return { name, version, filename };
        }),
      );
    },
    run: () => undefined,
  };
}

describe('leyyo search', () => {
  test('[cli-t809] finds the exported objects of the published packages by words and kind, with their pages', () => {
    const calls: string[][] = [];
    const shell = registryShell(calls);
    const cacheDir = testKit.tempFolder({}).path;
    const hits = packageSearch.find(shell, cacheDir, ['redis'], { cacheDir });
    testMatch.same(
      hits.map((h) => [h.kind, h.name, h.package, h.page]),
      [
        [
          'driver',
          'CacheRedis',
          '@leyyo/cache-redis',
          'https://leyyo.dev/o-leyyo.cache.redis.CacheRedis/',
        ],
        ['pipe', 'ToRedisKey', '@leyyo/rule-pipe', undefined],
      ],
    );
    testMatch.same(
      packageSearch.find(shell, cacheDir, ['REDIS'], { cacheDir, kind: 'pipe' }).map((h) => h.name),
      ['ToRedisKey'],
    );
    testMatch.same(
      packageSearch.find(shell, cacheDir, ['trim'], { cacheDir }).map((h) => h.fqn),
      ['leyyo.rule.Trim'],
    );
    // One pack of the batch, which fails on the package the registry cannot serve, then one per
    // package; the later searches read the cache, also of the package the registry does not have.
    testMatch.same(
      calls.filter((c) => c[1] === 'pack').map((c) => c.filter((a) => a.startsWith('@leyyo/'))),
      [
        [
          '@leyyo/cache-redis@latest',
          '@leyyo/gone@latest',
          '@leyyo/no-manifest@latest',
          '@leyyo/rule-pipe@latest',
        ],
        ['@leyyo/cache-redis@latest'],
        ['@leyyo/gone@latest'],
        ['@leyyo/no-manifest@latest'],
        ['@leyyo/rule-pipe@latest'],
      ],
    );
    assert.ok(fs.existsSync(path.join(cacheDir, '@leyyo+no-manifest@0.1.0.json')));
    assert.ok(fs.existsSync(path.join(cacheDir, '@leyyo+gone@9.9.9.json')));
  });
});
