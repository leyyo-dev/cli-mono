import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { cli, defaultFqnPrefix, newProject, type Shell } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

/** A shell that answers `npm view` and `git config` and records the rest. */
class RecordingShell implements Shell {
  readonly runs: string[] = [];

  capture(command: string, args: readonly string[]): string {
    if (command === 'npm') {
      return '4.1.50';
    }
    if (args[0] === 'config') {
      return 'Ada Lovelace';
    }
    return '';
  }

  run(command: string, args: readonly string[]): void {
    this.runs.push([command, ...args].join(' '));
  }
}

const keyOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return (e as DeveloperError).params['$code'];
  }
  return undefined;
};

describe('[5.1] new', () => {
  test('[5.1.1] writes the root and the base workspace with every placeholder filled', () => {
    const parent = testKit.tempFolder({}).path;
    const shell = new RecordingShell();
    const result = newProject(parent, 'sales-report', { shell, isBanner: false });
    assert.equal(result.dir, path.join(parent, 'sales-report-mono'));
    testMatch.same(
      result.files,
      testMatch.someOf([
        '.gitignore',
        '.githooks/pre-commit',
        'package.json',
        'tsconfig.base.json',
        'workspaces/base/package.json',
        'workspaces/base/src/guard.ts',
        'workspaces/base/src/assets/.gitkeep',
        'workspaces/base/test/package.test.ts',
      ]),
    );
    for (const file of result.files) {
      const content = fs.readFileSync(path.join(result.dir, file), 'utf8');
      assert.doesNotMatch(content, /__[A-Z]+__/, file);
    }
    const read = (file: string): string => fs.readFileSync(path.join(result.dir, file), 'utf8');
    const root = JSON.parse(read('package.json')) as Record<string, unknown>;
    assert.equal(root['name'], '@leyyo/sales-report-mono');
    testMatch.same(root['author'], { name: 'Ada Lovelace' });
    const base = JSON.parse(read('workspaces/base/package.json')) as Record<string, unknown>;
    assert.equal(base['name'], '@leyyo/sales-report');
    testMatch.same(base['peerDependencies'], { '@leyyo/core': '^4.1.50' });
    assert.ok(
      read('tsconfig.base.json').includes('"customConditions": ["@leyyo/sales-report-mono"]'),
    );
    assert.ok(read('CONTRIBUTING.md').includes('leyyo g fqn leyyo.sales-report -w base'));
    // The to-do list is private (tdo.3): written, never committed.
    assert.ok(result.files.includes('docs/private/todo.md'));
    assert.ok(!result.files.includes('docs/todo.md'));
    assert.ok(read('.gitignore').includes('docs/private/'));
    assert.notEqual(fs.statSync(path.join(result.dir, '.githooks/pre-commit')).mode & 0o111, 0);
    testMatch.same(shell.runs, ['git init -b main', 'git config core.hooksPath .githooks']);
    assert.equal(result.next[0], 'cd sales-report-mono');
  });

  test('[5.1.2] options, banners and a name with -mono', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'billing-mono', {
      shell: new RecordingShell(),
      scope: '@acme',
      github: 'acme-dev',
      description: 'Billing of Acme',
      fqn: 'com.acme.billing',
      core: '^4.1.44',
      isGitInit: false,
    });
    assert.equal(path.basename(result.dir), 'billing-mono');
    const read = (file: string): string => fs.readFileSync(path.join(result.dir, file), 'utf8');
    assert.ok(
      read('package.json').includes('"url": "git+https://github.com/acme-dev/billing-mono.git"'),
    );
    assert.ok(read('workspaces/base/README.md').includes('<!-- banner:start -->'));
    assert.ok(read('workspaces/base/README.md').includes('Billing of Acme'));
    assert.ok(
      read('workspaces/base/src/guard.ts').includes("packageGuard.register('@acme/billing'"),
    );
    assert.ok(read('CONTRIBUTING.md').includes('prefix `com.acme.billing`'));
  });

  test('[5.1.3] a wrong name or an existing folder fails', async () => {
    const parent = testKit.tempFolder({}).path;
    assert.equal(
      keyOf(() => newProject(parent, 'Sales')),
      'leyyo.cli.new.invalid-name',
    );
    assert.equal(
      keyOf(() => newProject(parent, undefined)),
      'leyyo.cli.new.invalid-name',
    );
    fs.mkdirSync(path.join(parent, 'taken-mono'));
    assert.equal(
      keyOf(() => newProject(parent, 'taken')),
      'leyyo.cli.new.exists',
    );
    await cli.one(
      ['new', 'orders', '--no-git', '--no-banner', '--core', '^4.1.44'],
      parent,
      new RecordingShell(),
    );
    assert.equal(fs.existsSync(path.join(parent, 'orders-mono', 'workspaces', 'base')), true);
  });

  test('[5.1.4] quotes of a description or an author stay valid JSON; a bad scope, organization or FQN fails', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'quotes', {
      shell: new RecordingShell(),
      description: 'Say "hi" \\ bye',
      author: 'O"Brien',
      isGitInit: false,
      isBanner: false,
    });
    const json = (file: string): Record<string, unknown> =>
      JSON.parse(fs.readFileSync(path.join(result.dir, file), 'utf8')) as Record<string, unknown>;
    assert.equal(json('package.json')['description'], 'Say "hi" \\ bye');
    testMatch.like(json('workspaces/base/package.json')['author'], { name: 'O"Brien' });
    const options = { shell: new RecordingShell(), isGitInit: false, isBanner: false };
    assert.equal(
      keyOf(() => newProject(parent, 'a', { ...options, scope: "@acme'; evil()" })),
      'leyyo.cli.new.invalid-option',
    );
    assert.equal(
      keyOf(() => newProject(parent, 'b', { ...options, scope: 'acme' })),
      'leyyo.cli.new.invalid-option',
    );
    assert.equal(
      keyOf(() => newProject(parent, 'c', { ...options, github: 'acme/../x' })),
      'leyyo.cli.new.invalid-option',
    );
    assert.equal(
      keyOf(() => newProject(parent, 'd', { ...options, fqn: 'Not Valid' })),
      'leyyo.cli.new.invalid-option',
    );
  });

  test('[5.1.5] the temp folders of a test file are its own and go when it ends', () => {
    assert.match(path.basename(os.tmpdir()), /^leyyo-test-/);
  });

  test('[5.1.6] the FQN prefix of a package name, as leyyo new gives it', () => {
    assert.equal(defaultFqnPrefix('@velo/orders'), 'velo.orders');
    assert.equal(defaultFqnPrefix('@velo/bike-rental'), 'velo.bike-rental');
    assert.equal(defaultFqnPrefix('orders'), 'leyyo.orders');
  });
});
