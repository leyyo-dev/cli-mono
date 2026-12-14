import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { packageRuntime } from '../src/local/runtime.ts';

describe('the runtime of a package (key.1.8)', () => {
  test('[cli-t749] a package is Node.js only by a library it depends on or by its role', () => {
    assert.equal(packageRuntime.reasonOf({ dependencies: { ioredis: '^5.0.0' } }), 'ioredis');
    assert.equal(packageRuntime.reasonOf({ peerDependencies: { pino: '^9.0.0' } }), 'pino');
    assert.equal(packageRuntime.reasonOf({ name: '@leyyo/sql-sqlite' }), 'node:sqlite');
    assert.equal(
      packageRuntime.reasonOf({ name: '@leyyo/legacy-ftp' }),
      'legacy protocols over TCP',
    );
    assert.equal(packageRuntime.reasonOf({ name: '@leyyo/cli-runner' }), 'a command-line tool');
    assert.equal(packageRuntime.reasonOf({ name: '@leyyo/cache-testing' }), 'test tooling');
    assert.equal(packageRuntime.reasonOf({ name: '@leyyo/server-node' }), 'node:http');
    // A driver built on a Node.js-only leyyo package.
    const built = {
      name: '@leyyo/record-mssql',
      peerDependencies: { '@leyyo/sql-mssql': '^2.0.0' },
    };
    assert.equal(packageRuntime.reasonOf(built), undefined);
    assert.equal(
      packageRuntime.reasonOf(built, (name) => name === '@leyyo/sql-mssql'),
      '@leyyo/sql-mssql',
    );
    // An optional peer is a dialect or a tool the application picks: no tie (sql-knex on sql-mssql).
    assert.equal(
      packageRuntime.reasonOf(
        {
          name: '@leyyo/sql-knex',
          peerDependencies: { '@leyyo/sql-mssql': '^2.0.0', mssql: '^11.0.0' },
          peerDependenciesMeta: {
            '@leyyo/sql-mssql': { optional: true },
            mssql: { optional: true },
          },
        },
        () => true,
      ),
      undefined,
    );
    // A client package is no command-line tool; a portable driver has no Node.js library.
    assert.equal(packageRuntime.reasonOf({ name: '@leyyo/i18n-client' }), undefined);
    assert.equal(
      packageRuntime.reasonOf({ name: '@leyyo/sql-postgres', dependencies: { pg: '^8.0.0' } }),
      undefined,
    );
  });

  test('[cli-t750] the README line goes under the stability line, with the green keyword line', () => {
    const dir = testKit.tempFolder({}).path;
    const file = path.join(dir, 'README.md');
    fs.writeFileSync(
      file,
      '🟩 leyyo\n🟩 stable\n\n🟦 typescript\n\nStability: stable — follows semantic versioning from 1.0.\n\n# @leyyo/x\n',
    );
    assert.equal(packageRuntime.writeReadme(dir, 'ioredis'), true);
    assert.equal(
      fs.readFileSync(file, 'utf8'),
      '🟩 leyyo\n🟩 stable\n🟩 node-only\n\n🟦 typescript\n\nStability: stable — follows semantic versioning from 1.0.\n\nRuntime: Node.js only (ioredis).\n\n# @leyyo/x\n',
    );
    assert.equal(packageRuntime.writeReadme(dir, 'ioredis'), false);
    assert.equal(packageRuntime.writeReadme(dir, 'pino'), true);
    assert.deepEqual(packageRuntime.readmeOf(dir), ['Node.js only (pino).']);
  });
});
