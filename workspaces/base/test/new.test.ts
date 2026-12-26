import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import {
  cli,
  defaultFqnPrefix,
  generate,
  newProject,
  runTask,
  start,
  type Shell,
} from '@leyyo/cli';
import { inlineDecorators } from './fixture.ts';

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
    // The versions asked at once: `node -e <script> <package>...`.
    if (command === process.execPath) {
      return JSON.stringify(Object.fromEntries(args.slice(2).map((p) => [p, '4.1.50'])));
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

describe('new', () => {
  test('[cli-t231] writes the root and the base workspace with every placeholder filled', () => {
    const parent = testKit.tempFolder({}).path;
    const shell = new RecordingShell();
    const result = newProject(parent, 'sales-report', { shell, isMono: true, isBanner: false });
    assert.equal(result.dir, path.join(parent, 'sales-report-mono'));
    testMatch.same(
      result.files,
      testMatch.someOf([
        '.gitignore',
        '.githooks/pre-commit',
        'package.json',
        'tsconfig.base.json',
        'workspaces/base/package.json',
        'workspaces/base/src/leyyo/guard.ts',
        'workspaces/base/src/leyyo/namespace.ts',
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
    assert.equal(root['name'], 'sales-report-mono');
    // No GitHub organization given: no repository fields.
    assert.equal(root['repository'], undefined);
    testMatch.same(root['author'], { name: 'Ada Lovelace' });
    const base = JSON.parse(read('workspaces/base/package.json')) as Record<string, unknown>;
    assert.equal(base['name'], 'sales-report');
    testMatch.same(base['peerDependencies'], { '@leyyo/core': '^4.1.50' });
    assert.ok(read('tsconfig.base.json').includes('"customConditions": ["sales-report-mono"]'));
    assert.ok(read('CONTRIBUTING.md').includes('prefix `salesreport` in `base`'));
    assert.equal(read('workspaces/base/src/index.ts'), "import './leyyo/guard.ts';\n");
    assert.ok(
      read('workspaces/base/src/leyyo/namespace.ts').includes("defineNamespace('salesreport')"),
    );
    // No to-do list of its own: leyyo keeps one for every project (leyyo tdo.1.1).
    assert.ok(!result.files.some((f) => f.startsWith('docs/')));
    assert.ok(!read('.gitignore').includes('docs/private/'));
    assert.notEqual(fs.statSync(path.join(result.dir, '.githooks/pre-commit')).mode & 0o111, 0);
    testMatch.same(shell.runs, [
      'git init -b main',
      'git config core.hooksPath .githooks',
      'npm install',
    ]);
    assert.equal(result.next[0], 'cd sales-report-mono');
  });

  test("[cli-t631] a monorepo is set up as today's: test ids, the module condition, own versions, no to-do list", () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'bike-rental', {
      shell: new RecordingShell(),
      isMono: true,
      isBanner: false,
      isGitInit: false,
    });
    const read = (file: string): string => fs.readFileSync(path.join(result.dir, file), 'utf8');
    assert.equal(fs.existsSync(path.join(result.dir, 'docs')), false);
    // Test titles carry `[<project>-tN]`, the project without dashes as `leyyo id` takes it.
    const eslint = read('eslint.config.ts');
    assert.ok(
      eslint.includes(
        "it: ['^\\\\[[a-z0-9]+-t\\\\d+\\\\] ', 'Start the title with its id, e.g. [bikerental-t12]']",
      ),
    );
    assert.ok(eslint.includes("describe: ['^[^[]', 'A describe title carries no id']"));
    assert.ok(
      eslint.includes(
        "'vitest/consistent-test-it': ['error', { fn: 'test', withinDescribe: 'test' }]",
      ),
    );
    assert.ok(eslint.includes("'vitest/expect-expect'"));
    assert.doesNotMatch(eslint, /\[1\.4\.2\]/);
    const title = /it: \['(.+?)', /.exec(eslint)?.[1]?.replaceAll('\\\\', '\\') ?? '';
    // The generated project's own id, built so the org's id check does not read it as a leyyo test.
    const firstTitle = `[bikerental-t1] loads`;
    assert.match(firstTitle, new RegExp(title));
    assert.doesNotMatch('[1.1.1] loads', new RegExp(title));
    assert.ok(read('workspaces/base/test/package.test.ts').includes(`test('${firstTitle}'`));
    // Vite's `module` condition points packages such as the AWS SDK at files Node cannot load.
    assert.ok(
      read('vitest.shared.ts').includes(
        "const server = defaultServerConditions.filter((c) => c !== 'module');",
      ),
    );
    assert.doesNotMatch(read('vitest.shared.ts'), /\[\.\.\.defaultServerConditions\]/);
    const contributing = read('CONTRIBUTING.md');
    assert.ok(contributing.includes('`workspaces/<folder>` and each has its\nown version'));
    assert.doesNotMatch(contributing, /share one\s+version/);
    assert.ok(contributing.includes('`leyyo id bikerental N --kind t`'));
  });

  test("[cli-t673] leyyo generate writes test titles the monorepo's ESLint config accepts, with ids that never repeat", () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'bike-rental', {
      shell: new RecordingShell(),
      isMono: true,
      isBanner: false,
      isGitInit: false,
    });
    const base = path.join(result.dir, 'workspaces/base');
    // The title rules of `vitest/valid-title`, read from the written config so they cannot drift.
    const eslint = fs.readFileSync(path.join(result.dir, 'eslint.config.ts'), 'utf8');
    const ruleOf = (fn: string): RegExp =>
      new RegExp(
        new RegExp(`${fn}: \\['(.+?)', `).exec(eslint)?.[1]?.replaceAll('\\\\', '\\') ?? '$^',
      );
    const [describeRule, testRule] = [ruleOf('describe'), ruleOf('test')];
    const titles = (text: string, fn: string): string[] =>
      [...text.matchAll(new RegExp(`\\b${fn}(?:\\.todo)?\\('((?:[^'\\\\]|\\\\.)*)'`, 'g'))].map(
        (m) => m[1] ?? '',
      );
    const first = generate(base, 'error', 'OrderLocked', { flags: { params: 'orderId' } });
    const flow = generate(base, 'test', 'order-flow', { flags: { cases: 'lists,adds' } });
    const written = [...first.files, ...flow.files]
      .filter((f) => f.file.endsWith('.test.ts'))
      .map((f) => f.content);
    const ids: string[] = [];
    for (const text of written) {
      const describes = titles(text, 'describe');
      assert.ok(describes.length > 0);
      for (const title of describes) {
        assert.match(title, describeRule);
      }
      for (const title of titles(text, 'test')) {
        assert.match(title, testRule);
        ids.push(/^\[([a-z0-9]+-t\d+)\]/.exec(title)?.[1] ?? '');
      }
    }
    assert.ok(ids.length >= 3);
    assert.notEqual(String(describeRule), '/$^/');
    // `leyyo new` wrote [bikerental-t1]; the generated tests go on from there, one id each.
    testMatch.same(
      ids,
      ids.map((_, i) => `bikerental-t${String(i + 2)}`),
    );
    // With a counter of the org, it is moved above the ids the repository holds, then taken from.
    const counter = path.join(parent, 'docs', 'ids.json');
    fs.mkdirSync(path.dirname(counter));
    fs.writeFileSync(counter, '{ "bikerental": 1 }\n');
    const dry = generate(base, 'test', 'dry-flow', { flags: { cases: 'a' }, isDryRun: true });
    assert.ok(dry.files[0]?.content.includes(`'[bikerental-t${String(ids.length + 2)}] a'`));
    testMatch.same(JSON.parse(fs.readFileSync(counter, 'utf8')), { bikerental: 1 });
    const next = generate(base, 'test', 'next-flow', { flags: { cases: 'a,b' } });
    const text = next.files[0]?.content ?? '';
    const from = ids.length + 2;
    testMatch.same(titles(text, 'test'), [
      `[bikerental-t${String(from)}] a`,
      `[bikerental-t${String(from + 1)}] b`,
    ]);
    testMatch.same(JSON.parse(fs.readFileSync(counter, 'utf8')), { bikerental: from + 1 });
  });

  test('[cli-t232] options, banners and a name with -mono', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'billing-mono', {
      shell: new RecordingShell(),
      isMono: true,
      scope: '@acme',
      github: 'acme-dev',
      description: 'Billing of Acme',
      fqn: 'velo.billing',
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
      read('workspaces/base/src/leyyo/guard.ts').includes("packageGuard.register('@acme/billing'"),
    );
    assert.ok(read('CONTRIBUTING.md').includes('prefix `velo.billing`'));
    assert.ok(
      read('workspaces/base/src/leyyo/namespace.ts').includes("defineNamespace('velo.billing')"),
    );
  });

  test('[cli-t233] a wrong name or an existing folder fails', async () => {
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
      keyOf(() => newProject(parent, 'taken', { isMono: true })),
      'leyyo.cli.new.exists',
    );
    fs.mkdirSync(path.join(parent, 'taken'));
    assert.equal(
      keyOf(() => newProject(parent, 'taken')),
      'leyyo.cli.new.exists',
    );
    await cli.one(
      ['new', 'orders', '--mono', '--no-git', '--no-banner', '--core', '^4.1.44'],
      parent,
      new RecordingShell(),
    );
    assert.equal(fs.existsSync(path.join(parent, 'orders-mono', 'workspaces', 'base')), true);
  });

  test('[cli-t748] an application ignores what leyyo doctor asks for: the runtime notes of IS_LOCAL too', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'bike-rental', {
      shell: new RecordingShell(),
      isBanner: false,
      isGitInit: false,
    });
    const lines = fs.readFileSync(path.join(result.dir, '.gitignore'), 'utf8').split('\n');
    // The entries of GITIGNORE in src/local/doctor.ts; Prettier skips .TODO.md through them.
    for (const entry of ['.claude/', '.TODO.md', '/_backup/', 'coverage/']) {
      assert.ok(lines.includes(entry), entry);
    }
  });

  test('[cli-t740] an application gets a .env that marks the machine local (text logs), kept when the folder has one', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'bike-shop', {
      shell: new RecordingShell(),
      isBanner: false,
      isGitInit: false,
    });
    assert.ok(result.files.includes('.env'));
    const env = fs.readFileSync(path.join(result.dir, '.env'), 'utf8');
    assert.match(env, /^IS_LOCAL=true$/m);
    assert.match(fs.readFileSync(path.join(result.dir, '.gitignore'), 'utf8'), /^\.env$/m);
    const here = path.join(testKit.tempFolder({}).path, 'bike-depot');
    fs.mkdirSync(here);
    fs.writeFileSync(path.join(here, '.env'), 'DATABASE_URL=mine\n');
    newProject(here, '.', { shell: new RecordingShell(), isBanner: false, isGitInit: false });
    assert.equal(fs.readFileSync(path.join(here, '.env'), 'utf8'), 'DATABASE_URL=mine\n');
  });

  test('[cli-t699] new . makes the project in the folder itself, next to its files, never over them', () => {
    const here = path.join(testKit.tempFolder({}).path, 'bikes-api');
    fs.mkdirSync(path.join(here, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(here, 'docs', 'llms.txt'), 'kept');
    fs.writeFileSync(path.join(here, '.npmrc'), 'registry=http://localhost:4873/');
    const shell = new RecordingShell();
    const result = newProject(here, '.', { shell });
    assert.equal(result.dir, here);
    const json = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')) as {
      name: string;
    };
    assert.equal(json.name, 'bikes-api');
    assert.equal(fs.readFileSync(path.join(here, 'docs', 'llms.txt'), 'utf8'), 'kept');
    assert.equal(
      fs.readFileSync(path.join(here, '.npmrc'), 'utf8'),
      'registry=http://localhost:4873/',
    );
    assert.equal(
      result.next.some((step) => step.startsWith('cd ')),
      false,
    );
    assert.ok(shell.runs.includes('git init -b main'));
    // A second time every file of the template is in the way: nothing is written over.
    assert.throws(
      () => newProject(here, '.', { shell }),
      (e: DeveloperError) =>
        e.params['$code'] === 'leyyo.cli.new.exists' &&
        (e.params['files'] as string[]).includes('package.json'),
    );
    // A folder whose name is no project name fails like a wrong name.
    const wrong = path.join(testKit.tempFolder({}).path, 'Bikes');
    fs.mkdirSync(wrong);
    assert.equal(
      keyOf(() => newProject(wrong, '.', { shell })),
      'leyyo.cli.new.invalid-name',
    );
  });

  test('[cli-t234] quotes of a description or an author stay valid JSON; a bad scope, organization or FQN fails', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'quotes', {
      shell: new RecordingShell(),
      isMono: true,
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
    const fixOf = (fn: () => unknown): unknown => {
      try {
        fn();
      } catch (e) {
        return (e as DeveloperError).params['fix'];
      }
      return undefined;
    };
    assert.match(
      String(fixOf(() => newProject(parent, 'b', { ...options, scope: 'acme' }))),
      /--scope=@acme/,
    );
    assert.match(
      String(fixOf(() => newProject(parent, 'c', { ...options, github: 'a/b' }))),
      /--github=acme-labs/,
    );
    assert.equal(
      keyOf(() => newProject(parent, 'd', { ...options, fqn: 'Not Valid' })),
      'leyyo.cli.new.invalid-option',
    );
  });

  test('[cli-t235] the temp folders of a test file are its own and go when it ends', () => {
    assert.match(path.basename(os.tmpdir()), /^leyyo-test-/);
  });

  test('[cli-t236] the FQN prefix of a package name, as leyyo new gives it', () => {
    // The namespace derived from the package name, as the core derives it (common-220).
    assert.equal(defaultFqnPrefix('@velo/orders'), 'velo.orders');
    assert.equal(defaultFqnPrefix('@velo/bike-rental'), 'velo.bikerental');
    assert.equal(defaultFqnPrefix('orders'), 'orders');
  });

  test('[cli-t1058] npm install runs after git init, as nest new installs; --no-install leaves it and keeps it among the next steps (nvl-1038)', async () => {
    const parent = testKit.tempFolder({}).path;
    const shell = new RecordingShell();
    await cli.one(['new', 'bike-api'], parent, shell);
    testMatch.same(shell.runs, [
      'git init -b main',
      'git config core.hooksPath .githooks',
      'npm install',
    ]);
    const bare = new RecordingShell();
    const result = newProject(parent, 'trail-api', { shell: bare, isInstall: false });
    testMatch.same(bare.runs, ['git init -b main', 'git config core.hooksPath .githooks']);
    testMatch.same(result.next, [
      'cd trail-api',
      'npm install',
      'npm run dev',
      'curl http://localhost:8040/hello',
    ]);
    const flagged = new RecordingShell();
    await cli.one(['new', 'road-api', '--no-install', '--no-git'], parent, flagged);
    testMatch.same(flagged.runs, []);
  });

  test('[cli-t427] an application by default: a server on GET /hello, its test, the agent files and a locked namespace', async () => {
    const parent = testKit.tempFolder({}).path;
    const shell = new RecordingShell();
    const result = newProject(parent, 'my-api', { shell });
    assert.equal(result.dir, path.join(parent, 'my-api'));
    testMatch.same(
      result.files,
      testMatch.someOf([
        'AGENTS.md',
        'CLAUDE.md',
        '.cursor/rules/leyyo.mdc',
        'package.json',
        'src/main.ts',
        'src/hello.controller.ts',
        'src/leyyo/attach.ts',
        'src/leyyo/gen/lazy.ts',
        'src/leyyo/namespace.ts',
        'test/hello.test.ts',
        'vitest.config.ts',
        'eslint.config.js',
      ]),
    );
    // Leyyo's own repository tooling stays out of an application.
    for (const file of ['src/guard.ts', 'knip.json', 'docs/todo.md']) {
      assert.ok(!result.files.includes(file), file);
    }
    for (const file of result.files) {
      const content = fs.readFileSync(path.join(result.dir, file), 'utf8');
      assert.doesNotMatch(content, /__[A-Z_]+__/, file);
    }
    const read = (file: string): string => fs.readFileSync(path.join(result.dir, file), 'utf8');
    const json = JSON.parse(read('package.json')) as Record<string, unknown>;
    assert.equal(json['name'], 'my-api');
    assert.equal(json['repository'], undefined);
    testMatch.same(json['leyyo'], { namespace: { prefix: 'myapi', derivedFrom: 'my-api' } });
    testMatch.like(json['scripts'], {
      dev: 'leyyo gen --watch --run "node --env-file-if-exists=.env --import tsx src/main.ts"',
      start: 'node --env-file-if-exists=.env dist/main.js',
      test: 'leyyo gen && vitest run',
      'test:watch': 'leyyo gen && vitest',
    });
    assert.ok((json['scripts'] as Record<string, string>)['build']?.startsWith('leyyo gen && '));
    testMatch.like(json['dependencies'], {
      '@leyyo/core': '^4.1.50',
      '@leyyo/server-node': '^4.1.50',
      // The files asked for at the root of the host (cli-529).
      '@leyyo/app-web': '^4.1.50',
    });
    assert.ok(read('src/leyyo/namespace.ts').includes('defineNamespace();'));
    assert.ok(read('src/main.ts').endsWith('\nattach.apply();\nawait lifecycle.start();\n'));
    assert.ok(read('src/main.ts').includes("import '@leyyo/app-web';"));
    assert.ok(read('src/hello.controller.ts').includes("@Get('/hello')"));
    assert.ok(read('CLAUDE.md').includes('@AGENTS.md'));
    assert.ok(read('.cursor/rules/leyyo.mdc').includes('AGENTS.md'));
    assert.ok(read('AGENTS.md').includes('dist/llms.md'));
    testMatch.same(shell.runs, [
      'git init -b main',
      'git config core.hooksPath .githooks',
      'npm install',
    ]);
    testMatch.same(result.next, ['cd my-api', 'npm run dev', 'curl http://localhost:8040/hello']);
    await cli.one(['new', 'other-api', '--no-git'], parent, new RecordingShell());
    assert.equal(fs.existsSync(path.join(parent, 'other-api', 'src', 'main.ts')), true);
  });

  test('[cli-t675] the ESLint config of an application and of a monorepo turns on leyyo/decorator-own-line, and the sources follow it', () => {
    const parent = testKit.tempFolder({}).path;
    const shell = new RecordingShell();
    const app = newProject(parent, 'my-api', { shell });
    const mono = newProject(parent, 'sales-report', { shell, isMono: true, isBanner: false });
    for (const [result, config] of [
      [app, 'eslint.config.js'],
      [mono, 'eslint.config.ts'],
    ] as const) {
      assert.ok(
        fs
          .readFileSync(path.join(result.dir, config), 'utf8')
          .includes("{ rules: { 'leyyo/decorator-own-line': 'error' } },"),
        config,
      );
      for (const file of result.files.filter((f) => f.endsWith('.ts'))) {
        testMatch.same(
          inlineDecorators(fs.readFileSync(path.join(result.dir, file), 'utf8')),
          [],
          file,
        );
      }
    }
  });

  test('[cli-t560] an application checks the files of leyyo gen in its commit hook and in npm run check; npm run fix writes them', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'my-api', { shell: new RecordingShell(), isGitInit: false });
    const hook = path.join(result.dir, '.githooks/pre-commit');
    assert.ok(result.files.includes('.githooks/pre-commit'));
    assert.notEqual(fs.statSync(hook).mode & 0o111, 0);
    const text = fs.readFileSync(hook, 'utf8');
    assert.ok(text.startsWith('#!/bin/sh\n'));
    assert.ok(text.includes('exec npx --no leyyo gen --check\n'));
    // Not the version guard of leyyo's own repositories.
    assert.doesNotMatch(text, /guard/);
    const scripts = (
      JSON.parse(fs.readFileSync(path.join(result.dir, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    // The CI runs npm run check: a stale lazy module fails it instead of being written by npm test.
    assert.ok(scripts['check']?.startsWith('leyyo gen --check && '));
    assert.ok(scripts['fix']?.startsWith('leyyo gen && '));
    assert.equal(scripts['prepare'], 'leyyo gen && git config core.hooksPath .githooks || exit 0');
  });

  test('[cli-t505] an application is typed by its keywords, so leyyo start and leyyo run take it', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'my-api', { shell: new RecordingShell(), isGitInit: false });
    const json = JSON.parse(
      fs.readFileSync(path.join(result.dir, 'package.json'), 'utf8'),
    ) as Record<string, unknown>;
    testMatch.same(json['keywords'], ['typescript', 'x-bare-app']);
    const shell = new RecordingShell();
    assert.equal(start(shell, result.dir), 'my-api');
    assert.equal(runTask(shell, result.dir, 'import', [], { isBuild: true }), 'my-api');
    testMatch.same(shell.runs, ['npm run dev', 'npm run build', 'npm run start']);
  });

  test('[cli-t506] npm start of an application runs the build output and builds only when there is none', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'my-api', { shell: new RecordingShell(), isGitInit: false });
    const scripts = (
      JSON.parse(fs.readFileSync(path.join(result.dir, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    assert.equal(scripts['start'], 'node --env-file-if-exists=.env dist/main.js');
    assert.doesNotMatch(scripts['start'] ?? '', /build/);
  });

  test('[cli-t1047] the prestart builds a fresh checkout, and nothing when dist/main.js is there', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'my-api', { shell: new RecordingShell(), isGitInit: false });
    const file = path.join(result.dir, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { scripts: Record<string, string> };
    // A build that only leaves a trace: the real one needs the packages installed.
    json.scripts['build'] =
      `node -e "const f=require('node:fs');f.mkdirSync('dist',{recursive:true});f.writeFileSync('dist/main.js','');f.appendFileSync('built','x')"`;
    fs.writeFileSync(file, JSON.stringify(json));
    const run = (): string => {
      execFileSync('npm', ['run', 'prestart'], { cwd: result.dir, stdio: 'pipe' });
      return fs.readFileSync(path.join(result.dir, 'built'), 'utf8');
    };
    assert.equal(run(), 'x');
    // leyyo run --build and leyyo start --prod built it already: never twice.
    assert.equal(run(), 'x');
  });

  test('[cli-t747] an application leaves its port to the server: no config class, nothing read by hand', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'my-api', { shell: new RecordingShell(), isGitInit: false });
    const read = (file: string): string => fs.readFileSync(path.join(result.dir, file), 'utf8');
    for (const file of ['src/main.ts', 'src/leyyo/attach.ts']) {
      assert.doesNotMatch(read(file), /process\.env|PRJ_|PrjConfig|\bport\b/, file);
    }
    assert.ok(read('src/leyyo/attach.ts').includes('this.add(NodeHttpProvider.create());'));
    assert.equal(fs.existsSync(path.join(result.dir, 'src', 'config')), false);
    assert.doesNotMatch(read('AGENTS.md'), /PRJ_|PrjConfig/);
  });

  test('[cli-t428] a scope, a GitHub organization and a written FQN prefix', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'my-api', {
      shell: new RecordingShell(),
      scope: '@acme',
      github: 'acme-dev',
      fqn: 'acme.orders',
      isGitInit: false,
    });
    const json = JSON.parse(
      fs.readFileSync(path.join(result.dir, 'package.json'), 'utf8'),
    ) as Record<string, unknown>;
    assert.equal(json['name'], '@acme/my-api');
    testMatch.like(json['repository'], { url: 'git+https://github.com/acme-dev/my-api.git' });
    // A written prefix always wins; nothing is locked.
    assert.equal(json['leyyo'], undefined);
    assert.ok(
      fs
        .readFileSync(path.join(result.dir, 'src/leyyo/namespace.ts'), 'utf8')
        .includes("defineNamespace('acme.orders');"),
    );
  });
});
