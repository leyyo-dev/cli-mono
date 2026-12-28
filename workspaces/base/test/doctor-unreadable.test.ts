import fs from 'node:fs';
import path from 'node:path';
import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { DeveloperError, logger } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli, dependencyInfo, doctor, newProject, type Shell } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

/** Runs nothing; every question fails, as outside a git repository and without a registry. */
const quiet: Shell = {
  capture: () => {
    throw new RangeError('not a git repository');
  },
  run: () => undefined,
};

describe('unreadable files', () => {
  test('[cli-t983] a broken file of a dependency is a warning of doctor with its package, line and fix, every other check runs, and list, gen, fill, info and generate go on; a broken package.json of the project is an error that names it', async () => {
    const parent = testKit.tempFolder({}).path;
    const root = newProject(parent, 'shop', { shell: quiet, isGitInit: false }).dir;
    const file = path.join(root, 'package.json');
    const own = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    own['dependencies'] = {
      ...(own['dependencies'] as Record<string, string>),
      '@acme/cut': '^1.0.0',
      '@leyyo/torn': '^1.0.0',
    };
    fs.writeFileSync(file, JSON.stringify(own, null, 2));
    const before = doctor(root, { env: {} }).problems;
    const cut = path.join(root, 'node_modules/@acme/cut');
    fs.mkdirSync(path.join(cut, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(cut, 'package.json'), '{ "name": "@acme/cut", "version": "1.0.0" }');
    fs.writeFileSync(path.join(cut, 'dist/leyyo.manifest.json'), '{\n  "version": 1,\n  "pack');
    const torn = path.join(root, 'node_modules/@leyyo/torn');
    fs.mkdirSync(torn, { recursive: true });
    fs.writeFileSync(path.join(torn, 'package.json'), '{\n  "name": "@leyyo/torn",\n}');
    const after = doctor(root, { env: {} }).problems;
    const told = after.filter((p) => p.rule === 'leyyo.cli.unreadable');
    testMatch.same(
      told.map((p) => [p.file, p.isWarning, p.isFixable]),
      [
        ['node_modules/@acme/cut/dist/leyyo.manifest.json:3', true, false],
        ['node_modules/@leyyo/torn/package.json:3', true, false],
      ],
    );
    assert.match(
      told[0]?.message ?? '',
      /^leyyo\.manifest\.json of @acme\/cut cannot be read at line 3, .*delete its folder in node_modules and run npm install$/,
    );
    // Nothing else changed: the other checks ran as before.
    testMatch.same(
      after.filter((p) => p.rule !== 'leyyo.cli.unreadable'),
      before,
    );
    for (const args of [
      ['list', 'errors', '--deps'],
      ['extract'],
      ['fill', '--dry-run'],
      ['info'],
      ['generate', 'dto', 'Order', '--dry-run'],
    ]) {
      await cli.one(args, root, quiet);
    }
    fs.writeFileSync(file, '{\n  "name": "shop",\n}');
    const isNamed = (e: unknown): boolean =>
      e instanceof DeveloperError && e.message.includes('package.json:3:1 is not valid JSON');
    assert.throws(() => dependencyInfo(quiet, root), isNamed);
    await assert.rejects(cli.one(['list', 'errors'], root, quiet), isNamed);
    testMatch.like(
      doctor(root, { env: {} }).problems.find((p) => p.rule === 'mon'),
      { file: 'package.json:3', isFixable: false },
    );
  });
});
