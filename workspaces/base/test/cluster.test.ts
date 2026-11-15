import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { logger, ValidationError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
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

describe('[1.1] cluster', () => {
  it('[1.1.1] cluster.yaml has defaults; an unknown default registry is refused', () => {
    const file = parseClusterFile('folders: [leyyo]');
    expect(file).toMatchObject({ name: 'cluster', root: '.', folders: ['leyyo'], prefixes: [] });
    expect(file.registry.default).toBe('verdaccio');
    expect(
      (
        testTool.errorOf(() =>
          parseClusterFile('registry: { default: npm, available: {} }'),
        ) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.cluster.unknown-registry');
    expect(testTool.errorOf(() => parseClusterFile('folders: { a: 1 }'))).toBeInstanceOf(
      ValidationError,
    );
  });

  it('[1.1.2] finds cluster.yaml upwards, skips prefixes and orders users after used', () => {
    const { pwd } = standard();
    const cluster = Cluster.find(path.join(pwd('app-mono'), 'workspaces'), new FakeShell());
    const names = cluster.projects.map((p) => p.name);
    expect(names).not.toContain('@leyyo/zz-old');
    expect(names.indexOf('@leyyo/core-mono')).toBeLessThan(names.indexOf('@leyyo/http-mono'));
    expect(names.indexOf('@leyyo/http-mono')).toBeLessThan(names.indexOf('@leyyo/app-mono'));
    const app = cluster.projectOf(pwd('app-mono'));
    expect(app.ancestors.map((p) => p.name).sort()).toEqual([
      '@leyyo/core-mono',
      '@leyyo/http-mono',
    ]);
    expect(cluster.projectOf(pwd('core-mono')).descendants).toHaveLength(3);
    expect(app.version).toBe('4.1.5');
    expect(cluster.registryUrl()).toBe('http://localhost:4873');
    expect((testTool.errorOf(() => cluster.projectOf('/nowhere')) as DeveloperError).code).toBe(
      'leyyo.cli.project.not-found',
    );
    expect((testTool.errorOf(() => Cluster.find('/')) as DeveloperError).code).toBe(
      'leyyo.cli.cluster.not-found',
    );
    expect((testTool.errorOf(() => cluster.registryUrl('npm')) as DeveloperError).code).toBe(
      'leyyo.cli.cluster.unknown-registry',
    );
  });

  it('[1.1.3] versions are ordered by their numbers, a pre-release before its version', () => {
    const sorted = ['4.1.10', '4.1.9', '4.2.0-beta.1', '4.2.0'].sort(compareVersions);
    expect(sorted).toEqual(['4.1.9', '4.1.10', '4.2.0-beta.1', '4.2.0']);
  });

  it('[1.1.4] pre-releases follow semver: beta.2 before rc.1, beta.10 after beta.9', () => {
    const sorted = ['4.2.0-rc.1', '4.2.0-beta.10', '4.2.0', '4.2.0-beta.2', '4.2.0-beta.9'].sort(
      compareVersions,
    );
    expect(sorted).toEqual([
      '4.2.0-beta.2',
      '4.2.0-beta.9',
      '4.2.0-beta.10',
      '4.2.0-rc.1',
      '4.2.0',
    ]);
  });
});

describe('[1.2] state', () => {
  it('[1.2.1] a dirty or staged project is changed; the ones using it are affected', () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 2;
    shell.ahead['http-mono'] = 2;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('server-mono')).stage('fix the router');
    cluster.readState();
    const by = (name: string) => cluster.projectOf(pwd(name));
    expect(by('http-mono')).toMatchObject({
      isChanged: true,
      git: { dirty: 2, ahead: 2, behind: 0 },
    });
    expect(by('server-mono')).toMatchObject({ isChanged: true });
    expect(by('server-mono').staged).toBe('fix the router');
    expect(by('app-mono').isAffected).toBe(true);
    expect(by('app-mono').affectedBy.map((p) => p.name)).toEqual(['@leyyo/http-mono']);
    expect(by('core-mono')).toMatchObject({ isChanged: false, isAffected: false });
    by('server-mono').stage(undefined);
    expect(by('server-mono').staged).toBeUndefined();
  });
});

describe('[1.3] publish', () => {
  it('[1.3.1] changed projects publish in order, users whose ranges they leave follow', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['core-mono'] = 1;
    setVersion(pwd('core-mono'), 'core', '5.0.0');
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('core-mono')).stage('call language');
    const summary = await cluster.publish();
    expect(summary.published.map((p) => p.project)).toEqual([
      '@leyyo/core-mono',
      '@leyyo/http-mono',
      '@leyyo/app-mono',
      '@leyyo/server-mono',
    ]);
    expect(summary.published[0]?.version).toBe('5.0.0');
    expect(shell.runs.filter((c) => c.startsWith('core-mono: '))).toEqual([
      'core-mono: npm install',
      'core-mono: npm run check',
      // The files the publish wrote, never git add -A; the version was raised by hand.
      'core-mono: git add -- workspaces/core/package.json',
      'core-mono: git commit -m call language',
      'core-mono: git push',
      'core-mono: npm test',
      'core-mono: npm run build',
      'core-mono: npm publish ./workspaces/core --registry http://localhost:4873',
    ]);
    expect(shell.runs).toContain('http-mono: git commit -m use @leyyo/core@5.0.0');
    const http = JSON.parse(
      fs.readFileSync(path.join(pwd('http-mono'), 'workspaces/http/package.json'), 'utf8'),
    ) as { version: string; peerDependencies: Record<string, string> };
    expect(http.peerDependencies['@leyyo/core']).toBe('^5.0.0');
    expect(http.version).toBe('4.1.4');
    expect(cluster.projectOf(pwd('core-mono')).staged).toBeUndefined();
  });

  it('[1.3.2] an unstaged change stops the publish', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 1;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    await expect(cluster.publish()).rejects.toMatchObject({ code: 'leyyo.cli.publish.not-staged' });
    expect(shell.runs.filter((r) => r.includes('git commit'))).toEqual([]);
    cluster.projectOf(pwd('http-mono')).stage('retry delay');
    const summary = await cluster.publish({ registry: 'verdaccio' });
    // http gets a build number, which stays in the range of app: app does not publish.
    expect(summary.published.map((p) => p.project)).toEqual(['@leyyo/http-mono']);
    expect(summary.published[0]?.version).toBe('4.1.4');
    expect(summary.current).toEqual(['@leyyo/app-mono']);
    expect(shell.runs.filter((r) => r.startsWith('app-mono: '))).toEqual([]);
  });

  it('[1.3.3] a failure skips the projects that use it; only limits the targets', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['core-mono'] = 1;
    setVersion(pwd('core-mono'), 'core', '5.0.0');
    shell.failing.add('http-mono');
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('core-mono')).stage('call language');
    const summary = await cluster.publish();
    expect(summary.failed.map((f) => f.project)).toEqual(['@leyyo/http-mono']);
    expect(summary.skipped).toEqual(['@leyyo/app-mono']);
    expect(summary.published.map((p) => p.project)).toEqual([
      '@leyyo/core-mono',
      '@leyyo/server-mono',
    ]);
    shell.dirty = { 'server-mono': 1, 'http-mono': 1 };
    shell.failing.clear();
    cluster.projectOf(pwd('server-mono')).stage('new routes');
    cluster.projectOf(pwd('http-mono')).stage('retry delay');
    const only = await cluster.publish({ only: ['@leyyo/server-mono'] });
    expect(only.published.map((p) => p.project)).toEqual(['@leyyo/server-mono']);
  });

  it('[1.3.4] there is no --force: a changed project without its own message never publishes', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 1;
    await expect(
      cli.all(['publish', '--force', '--registry', 'verdaccio'], pwd('core-mono'), shell),
    ).rejects.toMatchObject({
      code: 'leyyo.cli.publish.not-staged',
      params: { projects: ['@leyyo/http-mono'] },
    });
    expect(shell.runs.filter((r) => r.includes('git commit') || r.includes('publish'))).toEqual([]);
    expect(JSON.stringify(cli.help('all'))).not.toContain('force');
  });

  it('[1.3.5] a build number stays in every range: only the changed project publishes', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['core-mono'] = 1;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('core-mono')).stage('call language');
    const summary = await cluster.publish();
    expect(summary.published).toEqual([{ project: '@leyyo/core-mono', version: '4.1.31' }]);
    expect(summary.current).toEqual(['@leyyo/http-mono', '@leyyo/app-mono', '@leyyo/server-mono']);
    const http = JSON.parse(
      fs.readFileSync(path.join(pwd('http-mono'), 'workspaces/http/package.json'), 'utf8'),
    ) as { peerDependencies: Record<string, string> };
    expect(http.peerDependencies['@leyyo/core']).toBe('^4.1.29');
  });
  it('[1.3.6] a project committed but not in the registry publishes; its users follow', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    // leyyo commit raised core to a major and committed it: clean, nothing staged, pushed.
    setVersion(pwd('core-mono'), 'core', '5.0.0');
    shell.run('git', ['commit', '-m', 'call language'], pwd('core-mono'));
    const cluster = Cluster.find(pwd('core-mono'), shell);
    const summary = await cluster.publish();
    expect(summary.published.map((p) => p.project)).toEqual([
      '@leyyo/core-mono',
      '@leyyo/http-mono',
      '@leyyo/app-mono',
      '@leyyo/server-mono',
    ]);
    expect(shell.runs).toContain(
      'core-mono: npm publish ./workspaces/core --registry http://localhost:4873',
    );
    expect(cluster.projectOf(pwd('http-mono')).affectedBy.map((p) => p.name)).toEqual([
      '@leyyo/core-mono',
    ]);
    // Published now: nothing is pending any more.
    const again = await cluster.publish();
    expect(again).toMatchObject({ published: [], current: [], upToDate: [] });
  });

  it('[1.3.7] commits not pushed make a project pending too', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.ahead['server-mono'] = 1;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    const summary = await cluster.publish();
    // The registry has its version already: it is pushed, but nothing is published.
    expect(shell.runs).toContain('server-mono: git push');
    expect(summary.published).toEqual([]);
    expect(summary.upToDate).toEqual(['@leyyo/server-mono']);
  });

  it('[1.3.8] a project whose publish puts nothing into the registry is not reported published', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 1;
    // Only files outside the packages changed in the eyes of commit: the version stays.
    shell.published['@leyyo/http@4.1.4'] = '4.1.4';
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('http-mono')).stage('docs');
    const lines = logger.$testCapture();
    const summary = await cluster.publish();
    expect(summary.published).toEqual([]);
    expect(summary.upToDate).toEqual(['@leyyo/http-mono']);
    expect(shell.runs.filter((r) => r.includes('npm publish'))).toEqual([]);
    expect(lines.map((l) => l.message)).toContain(
      'nothing published, the registry has every version',
    );
  });

  it('[1.3.9] a registry that does not answer stops the publish before anything runs', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.isRegistryDown = true;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    await expect(cluster.publish()).rejects.toMatchObject({ name: 'CliCommandError' });
    expect(shell.runs).toEqual([]);
  });
});

describe('[1.4] commands', () => {
  it('[1.4.1] leyyo stages, shows and reads versions of the project of the folder', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    const lines = logger.$testCapture();
    await cli.one(['stage', 'new', 'routes'], pwd('server-mono'), shell);
    await cli.one([], pwd('server-mono'), shell);
    expect(lines.at(-1)).toMatchObject({
      message: 'status',
      fields: { project: '@leyyo/server-mono', staged: 'new routes', usedBy: [] },
    });
    await cli.one(['unstage'], pwd('server-mono'), shell);
    shell.published['@leyyo/server'] = '4.1.12';
    await cli.one(['version'], pwd('server-mono'), shell);
    expect(lines.at(-1)?.fields).toMatchObject({
      package: '@leyyo/server',
      local: '4.1.13',
      published: '4.1.12',
    });
    await cli.one(['version', '--registry=verdaccio'], pwd('core-mono'), shell);
    expect(lines.at(-1)?.fields?.['published']).toBeUndefined();
    await cli.one(['clear-dist'], pwd('server-mono'), shell);
    await cli.one(['clear-nm'], pwd('server-mono'), shell);
    expect(shell.runs.at(-1)).toBe(
      'server-mono: npx rimraf --glob node_modules workspaces/*/node_modules',
    );
    await expect(cli.one(['stage'], pwd('server-mono'), shell)).rejects.toMatchObject({
      code: 'leyyo.cli.stage.no-message',
    });
  });

  it('[1.4.2] leyyo-all shows, runs a command everywhere and publishes', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    const lines = logger.$testCapture();
    await cli.all([], pwd('core-mono'), shell);
    expect(lines.filter((l) => l.message === 'project')).toHaveLength(4);
    await cli.all(['graph'], pwd('core-mono'), shell);
    expect(lines.at(-1)?.fields).toMatchObject({ project: '@leyyo/server-mono' });
    shell.failing.add('http-mono');
    await expect(cli.all(['check'], pwd('core-mono'), shell)).rejects.toMatchObject({
      name: 'CliCommandError',
      params: { command: 'npm run check', project: '@leyyo/http-mono' },
    });
    shell.failing.clear();
    for (const command of ['pull', 'install', 'lint', 'format', 'test', 'clear-dist', 'clear-nm']) {
      await cli.all([command], pwd('core-mono'), shell);
    }
    expect(shell.runs).toContain('app-mono: git pull');
    shell.dirty['app-mono'] = 1;
    await cli.one(['stage', 'bulk calls'], pwd('app-mono'), shell);
    await cli.all(['publish', '@leyyo/app-mono'], pwd('core-mono'), shell);
    expect(shell.runs.at(-1)).toBe(
      'app-mono: npm publish ./workspaces/app-bulk --registry http://localhost:4873',
    );
    await expect(cli.all(['nope'], pwd('core-mono'), shell)).rejects.toMatchObject({
      code: 'leyyo.cli.unknown-command',
    });
    expect(Object.keys(cli.help('all'))).toContain('publish');
    expect(Object.keys(cli.help('one'))).toEqual(
      expect.arrayContaining(['stage', 'bump', 'commit', 'banner']),
    );
  });

  it('[1.4.3] leyyo-all fails when a project fails: every command, doctor and publish', async () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.failingEvery.add('server-mono');
    for (const command of ['check', 'test', 'lint', 'pull', 'install', 'doctor']) {
      await expect(cli.all([command], pwd('core-mono'), shell), command).rejects.toMatchObject({
        name: 'CliCommandError',
        params: { project: '@leyyo/server-mono' },
      });
    }
    shell.failingEvery.clear();
    shell.dirty['core-mono'] = 1;
    setVersion(pwd('core-mono'), 'core', '5.0.0');
    shell.failing.add('http-mono');
    await cli.one(['stage', 'call language'], pwd('core-mono'), shell);
    await expect(cli.all(['publish'], pwd('core-mono'), shell)).rejects.toMatchObject({
      name: 'CliCommandError',
      params: { command: 'publish', project: '@leyyo/http-mono, @leyyo/app-mono' },
    });
  });
});
