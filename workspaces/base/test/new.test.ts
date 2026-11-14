import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { cli, newProject, type Shell } from '@leyyo/cli';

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
  it('[5.1.1] writes the root and the base workspace with every placeholder filled', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-new-'));
    const shell = new RecordingShell();
    const result = newProject(parent, 'sales-report', { shell, isBanner: false });
    expect(result.dir).toBe(path.join(parent, 'sales-report-mono'));
    expect(result.files).toEqual(
      expect.arrayContaining([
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
      expect(content, file).not.toMatch(/__[A-Z]+__/);
    }
    const read = (file: string): string => fs.readFileSync(path.join(result.dir, file), 'utf8');
    const root = JSON.parse(read('package.json')) as Record<string, unknown>;
    expect(root['name']).toBe('@leyyo/sales-report-mono');
    expect(root['author']).toEqual({ name: 'Ada Lovelace' });
    const base = JSON.parse(read('workspaces/base/package.json')) as Record<string, unknown>;
    expect(base['name']).toBe('@leyyo/sales-report');
    expect(base['peerDependencies']).toEqual({ '@leyyo/core': '^4.1.50' });
    expect(read('tsconfig.base.json')).toContain(
      '"customConditions": ["@leyyo/sales-report-mono"]',
    );
    expect(read('CONTRIBUTING.md')).toContain('leyyo g fqn leyyo.sales-report -w base');
    // The to-do list is private (tdo.3): written, never committed.
    expect(result.files).toContain('docs/private/todo.md');
    expect(result.files).not.toContain('docs/todo.md');
    expect(read('.gitignore')).toContain('docs/private/');
    expect(fs.statSync(path.join(result.dir, '.githooks/pre-commit')).mode & 0o111).not.toBe(0);
    expect(shell.runs).toEqual(['git init -b main', 'git config core.hooksPath .githooks']);
    expect(result.next[0]).toBe('cd sales-report-mono');
  });

  it('[5.1.2] options, banners and a name with -mono', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-new-'));
    const result = newProject(parent, 'billing-mono', {
      shell: new RecordingShell(),
      scope: '@acme',
      github: 'acme-dev',
      description: 'Billing of Acme',
      fqn: 'com.acme.billing',
      core: '^4.1.44',
      isGitInit: false,
    });
    expect(path.basename(result.dir)).toBe('billing-mono');
    const read = (file: string): string => fs.readFileSync(path.join(result.dir, file), 'utf8');
    expect(read('package.json')).toContain(
      '"url": "git+https://github.com/acme-dev/billing-mono.git"',
    );
    expect(read('workspaces/base/README.md')).toContain('<!-- banner:start -->');
    expect(read('workspaces/base/README.md')).toContain('Billing of Acme');
    expect(read('workspaces/base/src/guard.ts')).toContain("packageGuard.register('@acme/billing'");
    expect(read('CONTRIBUTING.md')).toContain('prefix `com.acme.billing`');
  });

  it('[5.1.3] a wrong name or an existing folder fails', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-new-'));
    expect(keyOf(() => newProject(parent, 'Sales'))).toBe('leyyo.cli.new.invalid-name');
    expect(keyOf(() => newProject(parent, undefined))).toBe('leyyo.cli.new.invalid-name');
    fs.mkdirSync(path.join(parent, 'taken-mono'));
    expect(keyOf(() => newProject(parent, 'taken'))).toBe('leyyo.cli.new.exists');
    await cli.one(
      ['new', 'orders', '--no-git', '--no-banner', '--core', '^4.1.44'],
      parent,
      new RecordingShell(),
    );
    expect(fs.existsSync(path.join(parent, 'orders-mono', 'workspaces', 'base'))).toBe(true);
  });

  it('[5.1.4] quotes of a description or an author stay valid JSON; a bad scope, organization or FQN fails', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-new-'));
    const result = newProject(parent, 'quotes', {
      shell: new RecordingShell(),
      description: 'Say "hi" \\ bye',
      author: 'O"Brien',
      isGitInit: false,
      isBanner: false,
    });
    const json = (file: string): Record<string, unknown> =>
      JSON.parse(fs.readFileSync(path.join(result.dir, file), 'utf8')) as Record<string, unknown>;
    expect(json('package.json')['description']).toBe('Say "hi" \\ bye');
    expect(json('workspaces/base/package.json')['author']).toMatchObject({ name: 'O"Brien' });
    const options = { shell: new RecordingShell(), isGitInit: false, isBanner: false };
    expect(keyOf(() => newProject(parent, 'a', { ...options, scope: "@acme'; evil()" }))).toBe(
      'leyyo.cli.new.invalid-option',
    );
    expect(keyOf(() => newProject(parent, 'b', { ...options, scope: 'acme' }))).toBe(
      'leyyo.cli.new.invalid-option',
    );
    expect(keyOf(() => newProject(parent, 'c', { ...options, github: 'acme/../x' }))).toBe(
      'leyyo.cli.new.invalid-option',
    );
    expect(keyOf(() => newProject(parent, 'd', { ...options, fqn: 'Not Valid' }))).toBe(
      'leyyo.cli.new.invalid-option',
    );
  });

  it('[5.1.5] the temp folders of a test file are its own and go when it ends', () => {
    expect(path.basename(os.tmpdir())).toMatch(/^leyyo-test-/);
  });
});
