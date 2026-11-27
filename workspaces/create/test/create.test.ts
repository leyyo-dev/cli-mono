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

/** Whether the `^` range covers `version`: the same major and not below the floor. */
const coversCaret = (range: string, version: string): boolean => {
  const floor = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  const actual = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (floor === null || actual === null || floor[1] !== actual[1]) {
    return false;
  }
  const [, , minor = '', patch = ''] = floor;
  const [, , actualMinor = '', actualPatch = ''] = actual;
  return Number(minor) !== Number(actualMinor)
    ? Number(minor) < Number(actualMinor)
    : Number(patch) <= Number(actualPatch);
};

describe('npm create @leyyo', () => {
  test('[cli-t269] creates the application, or with --mono the monorepo, with leyyo new', async () => {
    const dir = vitestKit.tempFolder({}).path;
    const code = await create(['sales', '--no-git', '--core', '^4.1.44'], dir);
    assert.equal(code, 0);
    assert.equal(fs.existsSync(path.join(dir, 'sales', 'src', 'main.ts')), true);
    const mono = await create(
      ['sales', '--mono', '--no-git', '--no-banner', '--core', '^4.1.44'],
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
      assert.equal(
        coversCaret(range ?? '', readPackage(target).version),
        true,
        `${name} ${String(range)}`,
      );
      assert.equal(pkg.peerDependencies?.[name], undefined);
      assert.equal(pkg.devDependencies?.[name], undefined);
    }
  });
});
