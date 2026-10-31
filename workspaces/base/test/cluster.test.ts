import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { logger, ValidationError } from '@leyyo/core';
import { cli, Cluster, compareVersions, parseClusterFile } from '@leyyo/cli';
import { FakeShell, makeCluster } from './fixture.ts';

afterEach(() => {
  logger.$testReset();
});

/** core ← http, server; http ← app; and a legacy folder that is skipped. */
const standard = () =>
  makeCluster({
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
  });

const errorOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
};

describe('[1.1] cluster', () => {
  it('[1.1.1] cluster.yaml has defaults; an unknown default registry is refused', () => {
    const file = parseClusterFile('folders: [leyyo]');
    expect(file).toMatchObject({ name: 'cluster', root: '.', folders: ['leyyo'], prefixes: [] });
    expect(file.registry.default).toBe('verdaccio');
    expect(
      (
        errorOf(() =>
          parseClusterFile('registry: { default: npm, available: {} }'),
        ) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.cluster.unknown-registry');
    expect(errorOf(() => parseClusterFile('folders: { a: 1 }'))).toBeInstanceOf(ValidationError);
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
    expect((errorOf(() => cluster.projectOf('/nowhere')) as DeveloperError).code).toBe(
      'leyyo.cli.project.not-found',
    );
    expect((errorOf(() => Cluster.find('/')) as DeveloperError).code).toBe(
      'leyyo.cli.cluster.not-found',
    );
    expect((errorOf(() => cluster.registryUrl('npm')) as DeveloperError).code).toBe(
      'leyyo.cli.cluster.unknown-registry',
    );
  });

  it('[1.1.3] versions are ordered by their numbers, a pre-release before its version', () => {
    const sorted = ['4.1.10', '4.1.9', '4.2.0-beta.1', '4.2.0'].sort(compareVersions);
    expect(sorted).toEqual(['4.1.9', '4.1.10', '4.2.0-beta.1', '4.2.0']);
  });
});

describe('[1.2] state', () => {
  it('[1.2.1] a dirty or staged project is changed; the ones using it are affected', () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 2;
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
  it('[1.3.1] changed projects publish in order, users get the new ranges', () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['core-mono'] = 1;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    cluster.projectOf(pwd('core-mono')).stage('call language');
    const summary = cluster.publish();
    expect(summary.published.map((p) => p.project)).toEqual([
      '@leyyo/core-mono',
      '@leyyo/http-mono',
      '@leyyo/app-mono',
      '@leyyo/server-mono',
    ]);
    expect(summary.published[0]?.version).toBe('4.1.31');
    const core = shell.calls.filter(
      (c) => c.startsWith('core-mono: ') && !c.includes('git status') && !c.includes('rev-list'),
    );
    expect(core).toEqual([
      'core-mono: npm install',
      'core-mono: npm run version:bump',
      'core-mono: npm run check',
      'core-mono: git add -A',
      'core-mono: git commit -m call language',
      'core-mono: git push',
      'core-mono: npm run publish:verdaccio',
    ]);
    expect(shell.calls).toContain('http-mono: git commit -m use @leyyo/core-mono@4.1.31');
    const http = JSON.parse(
      fs.readFileSync(path.join(pwd('http-mono'), 'workspaces/http/package.json'), 'utf8'),
    ) as { peerDependencies: Record<string, string> };
    expect(http.peerDependencies['@leyyo/core']).toBe('^4.1.31');
    expect(cluster.projectOf(pwd('core-mono')).staged).toBeUndefined();
  });

  it('[1.3.2] an unstaged change stops the publish unless forced', () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['http-mono'] = 1;
    const cluster = Cluster.find(pwd('core-mono'), shell);
    expect((errorOf(() => cluster.publish()) as DeveloperError).code).toBe(
      'leyyo.cli.publish.not-staged',
    );
    const summary = cluster.publish({ force: true, registry: 'verdaccio' });
    expect(summary.published.map((p) => p.project)).toEqual([
      '@leyyo/http-mono',
      '@leyyo/app-mono',
    ]);
  });

  it('[1.3.3] a failure skips the projects that use it; only limits the targets', () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    shell.dirty['core-mono'] = 1;
    shell.failing.add('http-mono');
    const cluster = Cluster.find(pwd('core-mono'), shell);
    const summary = cluster.publish({ force: true });
    expect(summary.failed.map((f) => f.project)).toEqual(['@leyyo/http-mono']);
    expect(summary.skipped).toEqual(['@leyyo/app-mono']);
    expect(summary.published.map((p) => p.project)).toEqual([
      '@leyyo/core-mono',
      '@leyyo/server-mono',
    ]);
    shell.dirty = { 'server-mono': 1, 'http-mono': 1 };
    shell.failing.clear();
    const only = cluster.publish({ force: true, only: ['@leyyo/server-mono'] });
    expect(only.published.map((p) => p.project)).toEqual(['@leyyo/server-mono']);
  });
});

describe('[1.4] commands', () => {
  it('[1.4.1] leyyo stages, shows and publishes the project of the folder', () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    const lines = logger.$testCapture();
    cli.one(['stage', 'new', 'routes'], pwd('server-mono'), shell);
    cli.one([], pwd('server-mono'), shell);
    expect(lines.at(-1)).toMatchObject({
      message: 'status',
      fields: { project: '@leyyo/server-mono', staged: 'new routes', usedBy: [] },
    });
    cli.one(['unstage'], pwd('server-mono'), shell);
    shell.published['@leyyo/server'] = '4.1.12';
    cli.one(['version'], pwd('server-mono'), shell);
    expect(lines.at(-1)?.fields).toMatchObject({
      package: '@leyyo/server',
      local: '4.1.13',
      published: '4.1.12',
    });
    cli.one(['version', '--registry=verdaccio'], pwd('core-mono'), shell);
    expect(lines.at(-1)?.fields).toMatchObject({ package: '@leyyo/core' });
    expect(lines.at(-1)?.fields?.['published']).toBeUndefined();
    shell.dirty['server-mono'] = 1;
    cli.one(['publish', '--force', '--registry', 'verdaccio'], pwd('server-mono'), shell);
    expect(shell.calls).toContain('server-mono: npm run publish:verdaccio');
    cli.one(['clear-dist'], pwd('server-mono'), shell);
    cli.one(['clear-nm'], pwd('server-mono'), shell);
    expect(shell.calls.at(-1)).toBe(
      'server-mono: npx rimraf --glob node_modules workspaces/*/node_modules',
    );
    expect(
      (
        errorOf(() => {
          cli.one(['stage'], pwd('server-mono'), shell);
        }) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.stage.no-message');
  });

  it('[1.4.2] leyyo-all shows, runs a command everywhere and publishes', () => {
    const { pwd } = standard();
    const shell = new FakeShell();
    const lines = logger.$testCapture();
    cli.all([], pwd('core-mono'), shell);
    expect(lines.filter((l) => l.message === 'project')).toHaveLength(4);
    cli.all(['graph'], pwd('core-mono'), shell);
    expect(lines.at(-1)?.fields).toMatchObject({ project: '@leyyo/server-mono' });
    shell.failing.add('http-mono');
    cli.all(['check'], pwd('core-mono'), shell);
    expect(lines.at(-1)).toMatchObject({
      message: 'failed in some projects',
      fields: { projects: ['@leyyo/http-mono'] },
    });
    for (const command of ['pull', 'install', 'lint', 'format', 'test', 'clear-dist', 'clear-nm']) {
      cli.all([command], pwd('core-mono'), shell);
    }
    expect(shell.calls).toContain('app-mono: git pull');
    shell.dirty['app-mono'] = 1;
    cli.all(['publish', '--force', '@leyyo/app-mono'], pwd('core-mono'), shell);
    expect(shell.calls).toContain('app-mono: npm run publish:verdaccio');
    expect(
      (
        errorOf(() => {
          cli.all(['nope'], pwd('core-mono'), shell);
        }) as DeveloperError
      ).code,
    ).toBe('leyyo.cli.unknown-command');
    expect(Object.keys(cli.help('all'))).toContain('publish');
    expect(Object.keys(cli.help('one'))).toContain('stage');
  });
});
