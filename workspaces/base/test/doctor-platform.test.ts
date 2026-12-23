import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { platformCatalog, platformCheck } from '@leyyo/platform';
import { testKit } from '@leyyo/test';
import { cli, doctor, newProject, type DoctorProblem, type Shell } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

/** Runs nothing; every question fails, as outside a git repository. */
const quiet: Shell = {
  capture: () => {
    throw new RangeError('not a git repository');
  },
  run: () => undefined,
};

/** An application of `leyyo new`, on a platform when one is given. */
function app(platform?: string): string {
  const parent = testKit.tempFolder({}).path;
  return newProject(parent, 'shop', {
    shell: quiet,
    isGitInit: false,
    ...(platform === undefined ? {} : { platform }),
  }).dir;
}

/** The findings of the platform check, with the variables of the run given. */
function found(root: string, env: Record<string, string> = {}): DoctorProblem[] {
  return doctor(root, { env }).problems.filter((p) => p.rule === 'leyyo.cli.platform');
}

/** Adds `@leyyo/platform` to the dependencies of the application. */
function depend(root: string): void {
  const file = path.join(root, 'package.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    dependencies: Record<string, string>;
  };
  json.dependencies['@leyyo/platform'] = '^0.1.0';
  fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}

const TRUSTED = 'CALLER_IP_TRUSTED_PROXIES';

describe('doctor on the platform of an application (server-34)', { timeout: 30_000 }, () => {
  test('[cli-t888] a fly.toml without the preset import is a warning; with the dependency --fix writes the import into the entry', () => {
    const root = app();
    testMatch.same(found(root), []);
    fs.writeFileSync(path.join(root, 'fly.toml'), 'app = "shop"\n');
    const [missing, reminder, ...rest] = found(root);
    testMatch.same(rest, []);
    testMatch.like(missing, { file: 'src/main.ts', isFixable: false, isWarning: true });
    assert.match(missing?.message ?? '', /Fly\.io is seen \(fly\.toml\)/);
    assert.match(missing?.message ?? '', /import '@leyyo\/platform\/fly';/);
    // The header comes from the preset of the catalog, not from a table of the CLI.
    assert.match(missing?.message ?? '', /CALLER_IP_CLIENT_HEADER=Fly-Client-IP/);
    assert.match(missing?.message ?? '', /leyyo add @leyyo\/platform/);
    testMatch.like(reminder, { file: 'fly.toml', isFixable: false, isWarning: true });
    // Without the dependency --fix leaves the entry as it is.
    const main = path.join(root, 'src', 'main.ts');
    const before = fs.readFileSync(main, 'utf8');
    doctor(root, { isFix: true, env: {} });
    assert.equal(fs.readFileSync(main, 'utf8'), before);
    depend(root);
    testMatch.like(found(root)[0], { isFixable: true });
    const { fixed } = doctor(root, { isFix: true, env: {} });
    testMatch.same(
      fixed.filter((p) => p.rule === 'leyyo.cli.platform').map((p) => p.file),
      ['src/main.ts'],
    );
    assert.match(fs.readFileSync(main, 'utf8'), /\nimport '@leyyo\/platform\/fly';\n/);
    // Only the reminder is left.
    testMatch.same(
      found(root).map((p) => p.file),
      ['fly.toml'],
    );
  });

  test('[cli-t889] every preset of the catalog is seen by its deployment file; an import anywhere in the sources counts, a type import does not', () => {
    const files: Readonly<Record<string, string>> = {
      fly: 'fly.toml',
      heroku: 'Procfile',
      railway: 'railway.json',
      render: 'render.yaml',
    };
    const presets = platformCatalog.filter((p) => p.preset !== undefined);
    // A platform that gets a preset in the catalog needs its deployment file named in the CLI.
    testMatch.same(presets.map((p) => p.id).sort(), Object.keys(files).sort());
    for (const entry of presets) {
      const root = app();
      const module = entry.preset?.module ?? '';
      fs.writeFileSync(path.join(root, files[entry.id] ?? ''), '');
      const [missing] = found(root);
      assert.ok(missing?.message.includes(`${entry.name} is seen`), entry.id);
      assert.ok(missing?.message.includes(`import '${module}';`), entry.id);
      fs.writeFileSync(path.join(root, 'src', 'deploy.ts'), `import type {} from '${module}';\n`);
      assert.equal(found(root).length, 2, entry.id);
      fs.writeFileSync(path.join(root, 'src', 'deploy.ts'), `import '${module}';\n`);
      // The reminder only.
      testMatch.same(
        found(root).map((p) => p.file),
        [files[entry.id]],
      );
    }
    // Other deployment files of the same platforms.
    for (const [file, name] of [
      ['heroku.yml', 'Heroku'],
      ['railway.toml', 'Railway'],
    ] as const) {
      const root = app();
      fs.writeFileSync(path.join(root, file), '');
      assert.ok(found(root)[0]?.message.includes(`${name} is seen (${file})`), file);
    }
  });

  test('[cli-t890] the variable of a platform in the environment of the run shows it, as the start of the application sees it', () => {
    const root = app();
    for (const entry of platformCatalog.filter((p) => p.preset !== undefined)) {
      const variable = entry.variable ?? '';
      const env = { [variable]: 'x' };
      // The same answer as the check behind leyyo.platform.preset.missing.
      testMatch.same(
        platformCheck.detect(env).map((p) => p.id),
        [entry.id],
      );
      const [missing, reminder] = found(root, env);
      assert.ok(missing?.message.includes(`${entry.name} is seen (${variable})`), entry.id);
      // No file showed it: the reminder is of the entry.
      testMatch.like(reminder, { file: 'src/main.ts', isWarning: true });
      testMatch.same(found(root, { [variable]: '' }), []);
    }
    // A platform of the catalog without a preset is nobody's warning.
    testMatch.same(found(root, { AWS_LAMBDA_FUNCTION_NAME: 'fn' }), []);
  });

  test('[cli-t891] an application of leyyo new --platform gets only the reminder of CALLER_IP_TRUSTED_PROXIES, until the deployment names it', () => {
    const root = app('fly');
    const [reminder, ...rest] = found(root);
    testMatch.same(rest, []);
    testMatch.like(reminder, { file: 'src/main.ts', isFixable: false, isWarning: true });
    assert.match(reminder?.message ?? '', /^Fly\.io: /);
    assert.match(reminder?.message ?? '', /CALLER_IP_TRUSTED_PROXIES/);
    assert.match(reminder?.message ?? '', /the caller's address of every call is the proxy's/);
    // Set where doctor runs.
    testMatch.same(found(root, { [TRUSTED]: '10.0.0.0/8' }), []);
    assert.equal(found(root, { [TRUSTED]: '' }).length, 1);
    // Named in the deployment file.
    fs.writeFileSync(path.join(root, 'fly.toml'), 'app = "shop"\n');
    testMatch.same(
      found(root).map((p) => p.file),
      ['fly.toml'],
    );
    fs.writeFileSync(
      path.join(root, 'fly.toml'),
      `app = "shop"\n\n[env]\n  ${TRUSTED} = "172.16.0.0/12"\n`,
    );
    testMatch.same(found(root), []);
  });

  test('[cli-t892] the warnings of the platform never fail leyyo doctor', async () => {
    const root = app();
    doctor(root, { isFix: true });
    fs.writeFileSync(path.join(root, 'fly.toml'), 'app = "shop"\n');
    const problems = doctor(root, { env: {} }).problems.filter((p) => p.isWarning !== true);
    testMatch.same(problems, []);
    assert.equal(found(root).length, 2);
    await cli.one(['doctor'], root, quiet);
  });
});
