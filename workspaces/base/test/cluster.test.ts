import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import type { DeveloperError } from '@leyyo/core';
import { logger, ValidationError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cli, Cluster, compareVersions, parseClusterFile } from '@leyyo/cli';
import { FakeShell, makeCluster } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
});

/** core ← http, server; http ← app; and a legacy folder that is skipped. */
const standard = () =>
  makeCluster(
    {
      'core-mono': [{ name: 'core', version: '4.1.30' }],
      'http-mono': [{ name: 'http', version: '4.1.3', peers: { '@leyyo/core': '^4.1.29' } }],
      'server-mono': [{ name: 'server', version: '4.1.13', peers: { '@leyyo/core': '^4.1.20' } }],
      'app-mono': [
        {
          name: 'app-bulk',
          version: '4.1.5',
          peers: { '@leyyo/core': '^4.1.20', '@leyyo/http': '^4.1.2' },
        },
      ],
      'zz-old': [{ name: 'old', version: '1.0.0' }],
    },
    undefined,
    { isReleased: true },
  );

/** Sets the version of a workspace by hand, e.g. a major that leaves the ranges of its users. */
const setVersion = (pwd: string, workspace: string, version: string): void => {
  const file = path.join(pwd, 'workspaces', workspace, 'package.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify({ ...json, version }));
};

describe('cluster', () => {
  test('[cli-t71] cluster.yaml has defaults; an unknown default registry is refused', () => {
    const file = parseClusterFile('folders: [leyyo]');
    testMatch.like(file, { name: 'cluster', root: '.', folders: ['leyyo'], prefixes: [] });
    assert.equal(file.registry.default, 'verdaccio');
    assert.equal(
      (
        testTool.errorOf(() =>
          parseClusterFile('registry: { default: npm, available: {} }'),
        ) as DeveloperError
      ).code,
      'leyyo.cli.cluster.unknown-registry',
    );
    assert.ok(
      testTool.errorOf(() => parseClusterFile('folders: { a: 1 }')) instanceof ValidationError,
    );
  });

  test('[cli-t72] finds cluster.yaml upwards, skips prefixes and orders users after used', () => {
    const { pwd } = standard();
    const cluster = Cluster.find(path.join(pwd('app-mono'), 'workspaces'), new FakeShell());
    const names = cluster.projects.map((p) => p.name);
    assert.ok(!names.includes('@leyyo/zz-old'));
    assert.ok(names.indexOf('@leyyo/core-mono') < names.indexOf('@leyyo/http-mono'));
    assert.ok(names.indexOf('@leyyo/http-mono') < names.indexOf('@leyyo/app-mono'));
    const app = cluster.projectOf(pwd('app-mono'));
    testMatch.same(app.ancestors.map((p) => p.name).sort(), [
      '@leyyo/core-mono',
      '@leyyo/http-mono',
    ]);
    assert.equal(cluster.projectOf(pwd('core-mono')).descendants.length, 3);
    assert.equal(app.version, '4.1.5');
    assert.equal(cluster.registryUrl(), 'http://localhost:4873');
    assert.equal(
      (testTool.errorOf(() => cluster.projectOf('/nowhere')) as DeveloperError).code,
      'leyyo.cli.project.not-found',
    );
    assert.equal(
      (testTool.errorOf(() => Cluster.find('/')) as DeveloperError).code,
      'leyyo.cli.cluster.not-found',
    );
    assert.equal(
      (testTool.errorOf(() => cluster.registryUrl('npm')) as DeveloperError).code,
      'leyyo.cli.cluster.unknown-registry',
    );
  });

  test('[cli-t73] versions are ordered by their numbers, a pre-release before its version', () => {
    const sorted = ['4.1.10', '4.1.9', '4.2.0-beta.1', '4.2.0'].sort(compareVersions);
    testMatch.same(sorted, ['4.1.9', '4.1.10', '4.2.0-beta.1', '4.2.0']);
  });

  test('[cli-t74] pre-releases follow semver: beta.2 before rc.1, beta.10 after beta.9', () => {
    const sorted = ['4.2.0-rc.1', '4.2.0-beta.10', '4.2.0', '4.2.0-beta.2', '4.2.0-beta.9'].sort(
      compareVersions,
    );
    testMatch.same(sorted, [
      '4.2.0-beta.2',
      '4.2.0-beta.9',
      '4.2.0-beta.10',
      '4.2.0-rc.1',
      '4.2.0',
    ]);
  });
});

describe('state', () => {
  test('[cli-t75] a dirty or staged project is changed; the ones using it are affected', () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 2;
    shell.ahead['http-mono'] = 2;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('server-mono')).stage('fix the router');
    cluster.readState();
    const by = (name: string) => cluster.projectOf(pwd(name));
    testMatch.like(by('http-mono'), {
      isChanged: true,
      git: { dirty: 2, ahead: 2, behind: 0 },
    });
    testMatch.like(by('server-mono'), { isChanged: true });
    assert.equal(by('server-mono').staged, 'fix the router');
    assert.equal(by('app-mono').isAffected, true);
    testMatch.same(
      by('app-mono').affectedBy.map((p) => p.name),
      ['@leyyo/http-mono'],
    );
    testMatch.like(by('core-mono'), { isChanged: false, isAffected: false });
    by('server-mono').stage(undefined);
    assert.equal(by('server-mono').staged, undefined);
  });
});

describe('publish', () => {
  test('[cli-t76] changed projects publish in order, users whose ranges they leave follow', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['core-mono'] = 1;
    setVersion(pwd('core-mono'), 'core', '5.0.0');
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('core-mono')).stage('call language');
    const summary = await cluster.publish();
    testMatch.same(
      summary.published.map((p) => p.project),
      ['@leyyo/core-mono', '@leyyo/http-mono', '@leyyo/app-mono', '@leyyo/server-mono'],
    );
    assert.equal(summary.published[0]?.version, '5.0.0');
    testMatch.same(
      shell.runs.filter((c) => c.startsWith('core-mono: ')),
      [
        'core-mono: npm install',
        'core-mono: npm run check',
        // The files the publish wrote, never git add -A; the version was raised by hand.
        'core-mono: git add -- workspaces/core/package.json',
        // The section of the new version, from the commit message.
        'core-mono: git add -- workspaces/core/CHANGELOG.md',
        'core-mono: git commit -m call language',
        'core-mono: git push',
        'core-mono: npm test',
        'core-mono: npm run build',
        'core-mono: npm publish ./workspaces/core --registry http://localhost:4873',
      ],
    );
    assert.ok(shell.runs.includes('http-mono: git commit -m use @leyyo/core@5.0.0'));
    const http = JSON.parse(
      fs.readFileSync(path.join(pwd('http-mono'), 'workspaces/http/package.json'), 'utf8'),
    ) as { version: string; peerDependencies: Record<string, string> };
    assert.equal(http.peerDependencies['@leyyo/core'], '^5.0.0');
    assert.equal(http.version, '4.1.4');
    assert.equal(cluster.projectOf(pwd('core-mono')).staged, undefined);
    assert.ok(
      fs
        .readFileSync(path.join(pwd('core-mono'), 'workspaces/core/CHANGELOG.md'), 'utf8')
        .includes('## 5.0.0 ('),
    );
  });

  test('[cli-t77] an unstaged change stops the publish', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 1;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    await assert.rejects(
      cluster.publish(),
      testMatch.error({ code: 'leyyo.cli.publish.not-staged' }),
    );
    testMatch.same(
      shell.runs.filter((r) => r.includes('git commit')),
      [],
    );
    cluster.projectOf(pwd('http-mono')).stage('retry delay');
    const summary = await cluster.publish({ registry: 'verdaccio' });
    // http gets a build number, which stays in the range of app: app does not publish.
    testMatch.same(
      summary.published.map((p) => p.project),
      ['@leyyo/http-mono'],
    );
    assert.equal(summary.published[0]?.version, '4.1.4');
    testMatch.same(summary.current, ['@leyyo/app-mono']);
    testMatch.same(
      shell.runs.filter((r) => r.startsWith('app-mono: ')),
      [],
    );
  });

  test('[cli-t78] a failure skips the projects that use it; only limits the targets', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['core-mono'] = 1;
    setVersion(pwd('core-mono'), 'core', '5.0.0');
    shell.failing.add('http-mono');
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('core-mono')).stage('call language');
    const summary = await cluster.publish();
    testMatch.same(
      summary.failed.map((f) => f.project),
      ['@leyyo/http-mono'],
    );
    testMatch.same(summary.skipped, ['@leyyo/app-mono']);
    testMatch.same(
      summary.published.map((p) => p.project),
      ['@leyyo/core-mono', '@leyyo/server-mono'],
    );
    shell.dirty = { 'server-mono': 1, 'http-mono': 1 };
    shell.failing.clear();
    cluster.projectOf(pwd('server-mono')).stage('new routes');
    cluster.projectOf(pwd('http-mono')).stage('retry delay');
    const only = await cluster.publish({ only: ['@leyyo/server-mono'] });
    testMatch.same(
      only.published.map((p) => p.project),
      ['@leyyo/server-mono'],
    );
  });

  test('[cli-t79] there is no --force: a changed project without its own message never publishes', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 1;
    await assert.rejects(
      cli.all(['publish', '--force', '--registry', 'verdaccio'], pwd('core-mono'), shell),
      testMatch.error({
        code: 'leyyo.cli.publish.not-staged',
        params: { projects: ['@leyyo/http-mono'] },
      }),
    );
    testMatch.same(
      shell.runs.filter((r) => r.includes('git commit') || r.includes('publish')),
      [],
    );
    assert.ok(!JSON.stringify(cli.help('all')).includes('force'));
  });

  test('[cli-t622] leyyo-all publish --dry-run lists what would publish and runs nothing that writes (03b-01)', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['core-mono'] = 1;
    setVersion(pwd('core-mono'), 'core', '5.0.0');
    Cluster.find(pwd('core-mono'), shell).projectOf(pwd('core-mono')).stage('call language');
    const lines = logger.$testCapture();
    for (const flag of ['--dry-run', '--dry-run=true']) {
      await cli.all(['publish', flag], pwd('core-mono'), shell);
      testMatch.like(lines.at(-1), {
        message: 'would publish',
        fields: {
          wouldPublish: [
            '@leyyo/core-mono@5.0.0',
            '@leyyo/http-mono@4.1.3',
            '@leyyo/app-mono@4.1.5',
            '@leyyo/server-mono@4.1.13',
          ],
        },
      });
    }
    // Nothing installed, checked, staged, committed, pushed or published; no range rewritten.
    testMatch.same(shell.runs, []);
    const http = JSON.parse(
      fs.readFileSync(path.join(pwd('http-mono'), 'workspaces/http/package.json'), 'utf8'),
    ) as { peerDependencies: Record<string, string> };
    assert.equal(http.peerDependencies['@leyyo/core'], '^4.1.29');
    assert.equal(
      Cluster.find(pwd('core-mono'), shell).projectOf(pwd('core-mono')).staged,
      'call language',
    );
  });

  test('[cli-t80] a build number stays in every range: only the changed project publishes', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['core-mono'] = 1;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('core-mono')).stage('call language');
    const summary = await cluster.publish();
    testMatch.same(summary.published, [{ project: '@leyyo/core-mono', version: '4.1.31' }]);
    testMatch.same(summary.current, ['@leyyo/http-mono', '@leyyo/app-mono', '@leyyo/server-mono']);
    const http = JSON.parse(
      fs.readFileSync(path.join(pwd('http-mono'), 'workspaces/http/package.json'), 'utf8'),
    ) as { peerDependencies: Record<string, string> };
    assert.equal(http.peerDependencies['@leyyo/core'], '^4.1.29');
  });
  test('[cli-t81] a project committed but not in the registry publishes; its users follow', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    // leyyo commit raised core to a major and committed it: clean, nothing staged, pushed.
    setVersion(pwd('core-mono'), 'core', '5.0.0');
    shell.run('git', ['commit', '-m', 'call language'], pwd('core-mono'));
    const cluster = Cluster.find(pwd('core-mono'), shell);
    const summary = await cluster.publish();
    testMatch.same(
      summary.published.map((p) => p.project),
      ['@leyyo/core-mono', '@leyyo/http-mono', '@leyyo/app-mono', '@leyyo/server-mono'],
    );
    assert.ok(
      shell.runs.includes(
        'core-mono: npm publish ./workspaces/core --registry http://localhost:4873',
      ),
    );
    testMatch.same(
      cluster.projectOf(pwd('http-mono')).affectedBy.map((p) => p.name),
      ['@leyyo/core-mono'],
    );
    // Published now: nothing is pending any more.
    const again = await cluster.publish();
    testMatch.like(again, { published: [], current: [], upToDate: [] });
  });

  test('[cli-t82] commits not pushed make a project pending too', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.ahead['server-mono'] = 1;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    const summary = await cluster.publish();
    // The registry has its version already: it is pushed, but nothing is published.
    assert.ok(shell.runs.includes('server-mono: git push'));
    testMatch.same(summary.published, []);
    testMatch.same(summary.upToDate, ['@leyyo/server-mono']);
  });

  test('[cli-t83] a project whose publish puts nothing into the registry is not reported published', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 1;
    // Only files outside the packages changed in the eyes of commit: the version stays.
    shell.published['@leyyo/http@4.1.4'] = '4.1.4';
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('http-mono')).stage('docs');
    const lines = logger.$testCapture();
    const summary = await cluster.publish();
    testMatch.same(summary.published, []);
    testMatch.same(summary.upToDate, ['@leyyo/http-mono']);
    testMatch.same(
      shell.runs.filter((r) => r.includes('npm publish')),
      [],
    );
    assert.ok(
      lines.map((l) => l.message).includes('nothing published, the registry has every version'),
    );
  });

  test('[cli-t84] a registry that does not answer stops the publish before anything runs', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.isRegistryDown = true;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    await assert.rejects(cluster.publish(), testMatch.error({ name: 'CliCommandError' }));
    testMatch.same(shell.runs, []);
  });
});

describe('commands', () => {
  test('[cli-t85] leyyo stages, shows and reads versions of the project of the folder', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    const lines = logger.$testCapture();
    await cli.one(['stage', 'new', 'routes'], pwd('server-mono'), shell);
    await cli.one([], pwd('server-mono'), shell);
    testMatch.like(lines.at(-1), {
      message: 'status',
      fields: { project: '@leyyo/server-mono', staged: 'new routes', usedBy: [] },
    });
    await cli.one(['unstage'], pwd('server-mono'), shell);
    shell.published['@leyyo/server'] = '4.1.12';
    await cli.one(['version'], pwd('server-mono'), shell);
    testMatch.like(lines.at(-1)?.fields, {
      package: '@leyyo/server',
      local: '4.1.13',
      published: '4.1.12',
    });
    await cli.one(['version', '--registry=verdaccio'], pwd('core-mono'), shell);
    assert.equal(lines.at(-1)?.fields?.['published'], undefined);
    await cli.one(['clear-dist'], pwd('server-mono'), shell);
    await cli.one(['clear-nm'], pwd('server-mono'), shell);
    assert.equal(
      shell.runs.at(-1),
      'server-mono: npx rimraf --glob node_modules workspaces/*/node_modules',
    );
    await assert.rejects(
      cli.one(['stage'], pwd('server-mono'), shell),
      testMatch.error({
        code: 'leyyo.cli.stage.no-message',
      }),
    );
  });

  test('[cli-t86] leyyo-all shows, runs a command everywhere and publishes', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    const lines = logger.$testCapture();
    await cli.all([], pwd('core-mono'), shell);
    assert.equal(lines.filter((l) => l.message === 'project').length, 4);
    await cli.all(['graph'], pwd('core-mono'), shell);
    testMatch.like(lines.at(-1)?.fields, { project: '@leyyo/server-mono' });
    shell.failing.add('http-mono');
    await assert.rejects(
      cli.all(['check'], pwd('core-mono'), shell),
      testMatch.error({
        name: 'CliCommandError',
        params: { command: 'npm run check', project: '@leyyo/http-mono' },
      }),
    );
    shell.failing.clear();
    for (const command of ['pull', 'install', 'lint', 'format', 'test', 'clear-dist', 'clear-nm']) {
      await cli.all([command], pwd('core-mono'), shell);
    }
    assert.ok(shell.runs.includes('app-mono: git pull'));
    shell.dirty['app-mono'] = 1;
    await cli.one(['stage', 'bulk calls'], pwd('app-mono'), shell);
    await cli.all(['publish', '@leyyo/app-mono'], pwd('core-mono'), shell);
    assert.equal(
      shell.runs.at(-1),
      'app-mono: npm publish ./workspaces/app-bulk --registry http://localhost:4873',
    );
    await assert.rejects(
      cli.all(['nope'], pwd('core-mono'), shell),
      testMatch.error({
        code: 'leyyo.cli.unknown-command',
      }),
    );
    assert.ok(Object.keys(cli.help('all')).includes('publish'));
    testMatch.same(
      Object.keys(cli.help('one')),
      testMatch.someOf(['stage', 'bump', 'commit', 'banner']),
    );
  });

  test('[cli-t87] leyyo-all fails when a project fails: every command, doctor and publish', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.failingEvery.add('server-mono');
    for (const command of ['check', 'test', 'lint', 'pull', 'install', 'doctor']) {
      await assert.rejects(
        cli.all([command], pwd('core-mono'), shell),
        testMatch.error({
          name: 'CliCommandError',
          params: { project: '@leyyo/server-mono' },
        }),
        command,
      );
    }
    shell.failingEvery.clear();
    shell.dirty['core-mono'] = 1;
    setVersion(pwd('core-mono'), 'core', '5.0.0');
    shell.failing.add('http-mono');
    await cli.one(['stage', 'call language'], pwd('core-mono'), shell);
    await assert.rejects(
      cli.all(['publish'], pwd('core-mono'), shell),
      testMatch.error({
        name: 'CliCommandError',
        params: { command: 'publish', project: '@leyyo/http-mono, @leyyo/app-mono' },
      }),
    );
  });
});
