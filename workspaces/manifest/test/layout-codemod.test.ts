import fs from 'node:fs';
import path from 'node:path';
import { testKit } from '@leyyo/test';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { moveLayout } from '@leyyo/cli-manifest';

const PACKAGE = JSON.stringify({
  name: '@acme/legacy-ftp',
  peerDependencies: { '@leyyo/core': '^2.0.0' },
});
const read = (dir: string, file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');

describe('codemod layout', () => {
  test('[cli-t1090] moves the files, points the imports to them and writes the namespace file', () => {
    const dir = testKit.tempFolder({
      'package.json': PACKAGE,
      'src/guard.ts': "import { packageGuard } from '@leyyo/core';\npackageGuard.register('x');\n",
      'src/index.ts': "import './guard.ts';\nexport * from './config/ftp.config.ts';\n",
      'src/config/ftp.config.ts': `import { Config } from '@leyyo/core';
export const FTP_CONFIG = 'acme.legacy.ftp.FtpConfig';
@Config('acme.legacy.ftp.FtpConfig')
export class FtpConfig {}
throw new DeveloperError('acme.legacy.ftp.no-host');
const other = 'leyyo.core.PlainText';
`,
      'test/guard.test.ts':
        "await import('../src/guard.ts');\nawait import('../src/guard.ts?again');\n",
    }).path;
    const dry = moveLayout(dir);
    assert.ok(dry.changes.length > 0);
    testMatch.same(dry.files, []);
    assert.ok(fs.existsSync(path.join(dir, 'src/guard.ts')));

    moveLayout(dir, { isWrite: true });
    assert.ok(!fs.existsSync(path.join(dir, 'src/guard.ts')));
    assert.ok(read(dir, 'src/leyyo/guard.ts').includes("register('x')"));
    assert.ok(read(dir, 'src/index.ts').startsWith("import './leyyo/guard.ts';"));
    assert.ok(read(dir, 'test/guard.test.ts').includes("import('../src/leyyo/guard.ts')"));
    assert.ok(read(dir, 'test/guard.test.ts').includes("import('../src/leyyo/guard.ts?again')"));
    assert.ok(read(dir, 'src/leyyo/namespace.ts').includes("defineNamespace('acme.legacy.ftp')"));
    const config = read(dir, 'src/config/ftp.config.ts');
    assert.ok(config.includes("import { FQN } from '../leyyo/namespace.ts';"));
    assert.ok(config.includes("FTP_CONFIG = FQN.of('FtpConfig')"));
    assert.ok(config.includes('@Config(FQN)'));
    // An error key and another package's name stay.
    assert.ok(config.includes("'acme.legacy.ftp.no-host'"));
    assert.ok(config.includes("'leyyo.core.PlainText'"));
    testMatch.same(moveLayout(dir).changes, []);
  });

  test('[cli-t1091] a package without names of its own gets the prefix of its package name', () => {
    const dir = testKit.tempFolder({
      'package.json': PACKAGE,
      'src/index.ts': "export const type = 'leyyo.core.PlainText';\n",
    }).path;
    testMatch.same(
      moveLayout(dir).changes.map((c) => c.after),
      ["defineNamespace('acme.legacy.ftp')"],
    );
  });

  test('[cli-t1095] the core keeps its names as texts: its modules load before its own FQN', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@leyyo/core' }),
      'src/namespace.ts':
        "import { defineNamespace } from './registry/fqn.ts';\nexport const FQN = defineNamespace('leyyo.core');\n",
      'src/email.ts': "defineLiteral(EmailItems, 'leyyo.core.Email');\n",
    }).path;
    moveLayout(dir, { isWrite: true });
    assert.ok(read(dir, 'src/leyyo/namespace.ts').includes("from '../registry/fqn.ts'"));
    assert.ok(read(dir, 'src/email.ts').includes("'leyyo.core.Email'"));
  });

  test('[cli-t1092] a package without the core is left as it is', () => {
    const dir = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/legacy-types' }),
      'src/index.ts': 'export type A = string;\n',
    }).path;
    testMatch.same(moveLayout(dir).changes, []);
  });
});
