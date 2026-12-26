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

/** Adds a package (`@leyyo/platform` by default) to the dependencies of the application. */
function depend(root: string, name = '@leyyo/platform', range = '^0.1.1'): void {
  const file = path.join(root, 'package.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    dependencies: Record<string, string>;
  };
  json.dependencies[name] = range;
  fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}

/** Removes a package from the dependencies of the application. */
function undepend(root: string, name: string): void {
  const file = path.join(root, 'package.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    dependencies: Record<string, string | undefined>;
  };
  json.dependencies[name] = undefined;
  fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}

/** A source that adds the reader of a preset's header, as `leyyo new --platform` writes it. */
const READER = "import { CallerIp } from '@leyyo/caller-ip';\n";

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
    // The import is there: what is left is its reader (cli-t927) and the reminder.
    testMatch.same(
      found(root).map((p) => p.file),
      ['src/main.ts', 'fly.toml'],
    );
    fs.writeFileSync(path.join(root, 'src', 'caller-ip.ts'), READER);
    testMatch.same(
      found(root).map((p) => p.file),
      ['fly.toml'],
    );
  });

  test('[cli-t889] every preset of the catalog is seen by its deployment file; an import anywhere in the sources counts, a type import does not', () => {
    const presets = platformCatalog.filter((p) => p.preset !== undefined);
    // The files are the catalog's (deployFiles of the entry, cli-925); the first of each here.
    const files = Object.fromEntries(presets.map((p) => [p.id, p.deployFiles?.[0] ?? '']));
    testMatch.same(files, {
      fly: 'fly.toml',
      heroku: 'Procfile',
      railway: 'railway.json',
      render: 'render.yaml',
    });
    for (const entry of presets) {
      const root = app();
      const module = entry.preset?.module ?? '';
      fs.writeFileSync(path.join(root, files[entry.id] ?? ''), '');
      const [missing] = found(root);
      assert.ok(missing?.message.includes(`${entry.name} is seen`), entry.id);
      assert.ok(missing?.message.includes(`import '${module}';`), entry.id);
      fs.writeFileSync(path.join(root, 'src', 'deploy.ts'), `import type {} from '${module}';\n`);
      assert.equal(found(root).length, 2, entry.id);
      fs.writeFileSync(path.join(root, 'src', 'deploy.ts'), `import '${module}';\n${READER}`);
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

  test('[cli-t927] a preset imported while no source imports @leyyo/caller-ip is the warning of leyyo.platform.preset.unread, with what to do; never fixed', () => {
    const root = app();
    depend(root);
    const deploy = path.join(root, 'src', 'deploy.ts');
    fs.writeFileSync(deploy, "import '@leyyo/platform/railway';\n");
    const unread = (): DoctorProblem[] =>
      found(root, { [TRUSTED]: '10.0.0.0/8' }).filter((p) =>
        p.message.includes('leyyo.platform.preset.unread'),
      );
    const [first, ...rest] = unread();
    testMatch.same(rest, []);
    testMatch.like(first, { file: 'src/main.ts', isFixable: false, isWarning: true });
    assert.match(first?.message ?? '', /^@leyyo\/platform\/railway is imported, but no source/);
    // The header comes from the preset of the catalog.
    assert.match(first?.message ?? '', /CALLER_IP_CLIENT_HEADER=X-Real-IP/);
    // Not installed: the install comes first.
    assert.match(first?.message ?? '', /@leyyo\/caller-ip is not among the dependencies/);
    assert.match(first?.message ?? '', /run leyyo add @leyyo\/caller-ip, then add its reader/);
    assert.match(first?.message ?? '', /pipeline\.use\(registry\.get\(CallerIp\)\)/);
    assert.match(first?.message ?? '', /or remove the import of the preset/);
    // --fix writes nothing for it.
    const before = fs.readFileSync(path.join(root, 'src', 'main.ts'), 'utf8');
    doctor(root, { isFix: true, env: { [TRUSTED]: '10.0.0.0/8' } });
    assert.equal(fs.readFileSync(path.join(root, 'src', 'main.ts'), 'utf8'), before);
    assert.equal(unread().length, 1);
    // Installed, but no source loads it: only the reader is asked for.
    depend(root, '@leyyo/caller-ip', '^2.0.18');
    assert.doesNotMatch(unread()[0]?.message ?? '', /leyyo add|not among the dependencies/);
    assert.match(unread()[0]?.message ?? '', /add its reader for every call/);
    // A type import loads nothing; an import anywhere in the sources does.
    fs.writeFileSync(
      path.join(root, 'src', 'address.ts'),
      "import type { IpKind } from '@leyyo/caller-ip';\n",
    );
    assert.equal(unread().length, 1);
    fs.writeFileSync(path.join(root, 'src', 'address.ts'), READER);
    testMatch.same(found(root, { [TRUSTED]: '10.0.0.0/8' }), []);
    // Without an imported preset there is nothing to read: a platform only seen is "missing".
    fs.rmSync(path.join(root, 'src', 'address.ts'));
    fs.writeFileSync(deploy, '');
    fs.writeFileSync(path.join(root, 'railway.toml'), '');
    testMatch.same(unread(), []);
    assert.match(found(root)[0]?.message ?? '', /leyyo\.platform\.preset\.missing at the start/);
  });

  test('[cli-t928] the reminder of CALLER_IP_TRUSTED_PROXIES names leyyo.platform.proxy.untrusted and what the deployment sets', () => {
    const root = app('render');
    const [reminder, ...rest] = found(root);
    testMatch.same(rest, []);
    assert.match(reminder?.message ?? '', /^Render: /);
    assert.match(reminder?.message ?? '', /leyyo\.platform\.proxy\.untrusted at the start/);
    assert.match(
      reminder?.message ?? '',
      /set CALLER_IP_TRUSTED_PROXIES in the deployment to the address or range the proxy connects from/,
    );
    assert.match(reminder?.message ?? '', /never the whole private range of the platform/);
    // Both warnings of the start, each once, when the reader is gone too.
    fs.rmSync(path.join(root, 'src', 'caller-ip.ts'));
    const main = path.join(root, 'src', 'main.ts');
    fs.writeFileSync(main, fs.readFileSync(main, 'utf8').replace("import './caller-ip.ts';\n", ''));
    undepend(root, '@leyyo/caller-ip');
    const keys = found(root).map(
      (p) => /leyyo\.platform\.[a-z.]+(?= at the start)/.exec(p.message)?.[0],
    );
    testMatch.same(keys, ['leyyo.platform.preset.unread', 'leyyo.platform.proxy.untrusted']);
    // Named in the deployment: only the unread preset is left.
    fs.writeFileSync(path.join(root, 'render.yaml'), `envVars:\n  - key: ${TRUSTED}\n`);
    testMatch.same(
      found(root).map((p) => /leyyo\.platform\.[a-z.]+(?= at the start)/.exec(p.message)?.[0]),
      ['leyyo.platform.preset.unread'],
    );
  });

  test('[cli-t929] an application of leyyo new --platform reads the header of its preset: the dependency, src/caller-ip.ts and its import, so doctor has no unread preset', () => {
    for (const entry of platformCatalog.filter((p) => p.preset !== undefined)) {
      const root = app(entry.id);
      const json = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
        dependencies: Record<string, string>;
      };
      // The registry is not asked here: the ranges of the CLI.
      assert.equal(json.dependencies['@leyyo/caller-ip'], '^2.0.18', entry.id);
      assert.equal(json.dependencies['@leyyo/platform'], '^0.1.1', entry.id);
      testMatch.same(Object.keys(json.dependencies), Object.keys(json.dependencies).sort());
      const reader = fs.readFileSync(path.join(root, 'src', 'caller-ip.ts'), 'utf8');
      assert.ok(reader.includes("import { CallerIp } from '@leyyo/caller-ip';\n"), entry.id);
      assert.ok(reader.includes('\npipeline.use(registry.get(CallerIp));\n'), entry.id);
      // The lookup that loads about 100 MB is off by default, under the environment.
      assert.ok(reader.includes("\nconfig.preset({ CALLER_IP_GEO: 'false' });\n"), entry.id);
      assert.ok(reader.indexOf('config.preset(') < reader.indexOf('pipeline.use('), entry.id);
      assert.ok(reader.includes(`the preset of ${entry.name} names`), entry.id);
      const main = fs.readFileSync(path.join(root, 'src', 'main.ts'), 'utf8');
      // The preset, then its reader, then the setup.
      assert.match(
        main,
        new RegExp(
          `import '${entry.preset?.module ?? ''}';\\n(//[^\\n]*\\n)+import './caller-ip\\.ts';\\nimport \\{ attach \\} from './leyyo/attach\\.ts';\\n`,
        ),
        entry.id,
      );
      const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
      assert.ok(readme.includes('`src/caller-ip.ts` adds `CallerIp`'), entry.id);
      assert.ok(readme.includes('`leyyo.platform.preset.unread`'), entry.id);
      assert.ok(readme.includes('`leyyo.platform.proxy.untrusted`'), entry.id);
      assert.ok(readme.includes('gives `CALLER_IP_GEO=false` as a default'), entry.id);
      assert.ok(readme.includes('set `CALLER_IP_GEO=true` in the deployment'), entry.id);
      assert.ok(readme.includes('about 100 MB of memory'), entry.id);
      testMatch.same(
        found(root).filter((p) => p.message.includes('preset.unread')),
        [],
      );
    }
    // Without a platform nothing of it is written.
    const plain = app();
    assert.ok(!fs.existsSync(path.join(plain, 'src', 'caller-ip.ts')));
    assert.doesNotMatch(fs.readFileSync(path.join(plain, 'package.json'), 'utf8'), /caller-ip/);
  });
});
