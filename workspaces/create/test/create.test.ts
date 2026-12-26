import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger } from '@leyyo/core';
import { vitestKit } from '@leyyo/test/vitest';
import { create } from '@leyyo/create';

afterEach(() => {
  logger.$testReset();
});

interface PackageJson {
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

const readPackage = (file: string): PackageJson =>
  JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, file), 'utf8')) as PackageJson;

describe('npm create @leyyo', () => {
  test('[cli-t269] creates the application, or with --mono the monorepo, with leyyo new', async () => {
    const dir = vitestKit.tempFolder({}).path;
    const code = await create(['sales', '--no-git', '--no-install', '--core', '^4.1.44'], dir);
    assert.equal(code, 0);
    assert.equal(fs.existsSync(path.join(dir, 'sales', 'src', 'main.ts')), true);
    const mono = await create(
      ['sales', '--mono', '--no-git', '--no-install', '--no-banner', '--core', '^4.1.44'],
      dir,
    );
    assert.equal(mono, 0);
    assert.equal(
      fs.existsSync(path.join(dir, 'sales-mono', 'workspaces', 'base', 'package.json')),
      true,
    );
  });

  test('[cli-t270] a wrong name fails with exit code 1', async () => {
    const dir = vitestKit.tempFolder({}).path;
    assert.equal(await create(['Not Valid'], dir), 1);
  });

  test('[cli-t508] installing create brings a current cli: a dependency, never only a peer', () => {
    const pairs = [
      ['../package.json', '@leyyo/cli', '../../base/package.json'],
      ['../../create-leyyo/package.json', '@leyyo/create', '../package.json'],
    ] as const;
    for (const [file, name, target] of pairs) {
      const pkg = readPackage(file);
      const range = pkg.dependencies?.[name];
      assert.equal(typeof range, 'string', `${file} has no dependency on ${name}`);
      // An exact pin, never a range (cli-700): leyyo commit moves it with every release of the
      // target and raises this package, and npx installs a new version again; with a range it
      // would reuse the CLI it cached for an older release.
      assert.equal(range, readPackage(target).version, `${name} ${String(range)}`);
      assert.equal(pkg.peerDependencies?.[name], undefined);
      assert.equal(pkg.devDependencies?.[name], undefined);
    }
  });
});
