import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import {
  doctor,
  newProject,
  staticProject,
  transportExceptions,
  type DoctorProblem,
  type Shell,
} from '@leyyo/cli';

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

/** Writes a file with its folders; an object as JSON. */
function write(file: string, content: string | object): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`,
  );
}

/** Installs a package into `node_modules` of the project: its package.json and its files. */
function install(
  root: string,
  name: string,
  needs: readonly string[] = [],
  files: Record<string, string> = {},
): void {
  const dir = path.join(root, 'node_modules', name);
  write(path.join(dir, 'package.json'), {
    name,
    version: '1.0.0',
    dependencies: Object.fromEntries(needs.map((n) => [n, '*'])),
  });
  for (const [file, text] of Object.entries(files)) {
    write(path.join(dir, file), text);
  }
}

/** Adds a package to the dependencies of the project. */
function depend(root: string, name: string): void {
  const file = path.join(root, 'package.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    dependencies: Record<string, string>;
  };
  json.dependencies[name] = '^1.0.0';
  write(file, json);
}

/** The findings of the platform check, with the variables of the run given. */
function platform(root: string, env: Record<string, string> = {}): DoctorProblem[] {
  return doctor(root, { env }).problems.filter((p) => p.rule === 'leyyo.cli.platform');
}

const TRUSTED = 'CALLER_IP_TRUSTED_PROXIES';
const PRESET = "import { config } from '@leyyo/core';\n";

/** A fresh library monorepo of `leyyo new`, with context fields in its base workspace. */
function library(): { root: string; base: string } {
  const parent = testKit.tempFolder({}).path;
  const root = newProject(parent, 'sales', {
    shell: quiet,
    isMono: true,
    scope: '@leyyo',
    github: 'leyyo-dev',
    isGitInit: false,
    core: '^4.1.44',
  }).dir;
  const base = path.join(root, 'workspaces/base');
  write(
    path.join(base, 'src/sales.ctx.ts'),
    [
      "import { defineAslRules } from '@leyyo/core';",
      "import { FQN } from './namespace.ts';",
      '',
      "export const salesCtx = defineAslRules<{ shop: string; email: string; locale: string }>(FQN.of('Ctx'), {",
      "  shop: { type: 'leyyo.core.PlainText' },",
      "  email: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 64 },",
      "  locale: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 35 },",
      '});',
      '',
    ].join('\n'),
  );
  return { root, base };
}

describe(
  'doctor on what a project shows without running (common-2069)',
  { timeout: 30_000 },
  () => {
    test('[cli-t971] CALLER_IP_TRUSTED_PROXIES given in a file of config/ or in a config.preset, of the sources or of a leyyo package of the tree, ends the reminder; .env and a comment do not', () => {
      const root = app('fly');
      // The generated entry names the key in a comment only.
      assert.match(fs.readFileSync(path.join(root, 'src/main.ts'), 'utf8'), new RegExp(TRUSTED));
      assert.equal(platform(root).length, 1);
      // A flat key of config/default.json, or of the file of an environment.
      for (const name of ['default', 'production']) {
        const file = path.join(root, 'config', `${name}.json`);
        write(file, { [TRUSTED]: '10.0.0.0/8' });
        testMatch.same(platform(root), []);
        write(file, { [TRUSTED]: '' });
        assert.equal(platform(root).length, 1, name);
        fs.rmSync(file);
      }
      // A preset of the sources, also with a computed value.
      const company = path.join(root, 'src/company.ts');
      write(company, `${PRESET}config.preset({ ${TRUSTED}: '10.0.0.0/8' });\n`);
      testMatch.same(platform(root), []);
      testMatch.like(staticProject.config(root, TRUSTED, {}), {
        value: '10.0.0.0/8',
        places: [{ kind: 'preset', file: 'src/company.ts:2', isShipped: true }],
        unread: [],
      });
      write(company, `${PRESET}config.preset({ '${TRUSTED}': proxies() }, { isFixed: true });\n`);
      testMatch.same(platform(root), []);
      testMatch.like(staticProject.config(root, TRUSTED, {}).places, [
        { kind: 'preset', value: undefined, isFixed: true },
      ]);
      // Another key in the preset gives nothing.
      write(company, `${PRESET}// ${TRUSTED}\nconfig.preset({ CALLER_IP_GEO: 'true' });\n`);
      assert.equal(platform(root).length, 1);
      fs.rmSync(company);
      // A preset of a company library of the dependency tree, minified.
      install(root, '@acme/base', ['@leyyo/core'], {
        'dist/index.js': `import{config as e}from"@leyyo/core";e.preset({${TRUSTED}:"10.0.0.0/8"},{isFixed:!0});`,
      });
      assert.equal(platform(root).length, 1);
      depend(root, '@acme/base');
      testMatch.same(platform(root), []);
      testMatch.like(staticProject.config(root, TRUSTED, {}).places, [
        { kind: 'preset', file: '@acme/base/dist/index.js:1', value: '10.0.0.0/8', isFixed: true },
      ]);
      fs.rmSync(path.join(root, 'node_modules'), { recursive: true });
      // The .env of the project is not deployed: the reminder stays and says so.
      write(path.join(root, '.env'), `${TRUSTED}=loopback\n`);
      const [reminder, ...rest] = platform(root);
      testMatch.same(rest, []);
      assert.match(reminder?.message ?? '', /\.env:1 names it, but \.env is not deployed/);
      assert.match(
        reminder?.message ?? '',
        /a file of config\/ or a config\.preset of the project/,
      );
    });

    test('[cli-t972] with a config source only a run shows, the key is "not seen statically", never missing: a preset not written out, values by section path, a config package', () => {
      const root = app('fly');
      const plain = platform(root)[0]?.message ?? '';
      assert.match(plain, /until the deployment sets CALLER_IP_TRUSTED_PROXIES/);
      assert.doesNotMatch(plain, /not seen statically/);
      const unseen = (): string => {
        const [reminder, ...rest] = platform(root);
        testMatch.same(rest, []);
        testMatch.like(reminder, { isWarning: true, isFixable: false });
        const message = reminder?.message ?? '';
        assert.match(message, /^Fly\.io: CALLER_IP_TRUSTED_PROXIES is not seen statically: /);
        assert.match(message, /if nothing gives the key, the header of the preset is ignored/);
        assert.match(message, /leyyo\.platform\.proxy\.untrusted at the start/);
        assert.doesNotMatch(message, /until the deployment sets/);
        return message;
      };
      const company = path.join(root, 'src/company.ts');
      write(company, `${PRESET}config.preset(companyValues());\n`);
      assert.match(
        unseen(),
        /src\/company\.ts:2 gives config\.preset values that are not written out/,
      );
      write(company, `${PRESET}config.preset({ ...companyValues() });\n`);
      assert.match(
        unseen(),
        /src\/company\.ts:2 gives config\.preset keys that are not written out/,
      );
      // Another object's preset is nobody's config source.
      write(company, 'declare const theme: { preset(v: unknown): void };\ntheme.preset(dark);\n');
      assert.equal(platform(root)[0]?.message, plain);
      write(company, `${PRESET}config.useSources(remote);\n`);
      assert.match(unseen(), /src\/company\.ts sets config sources of its own/);
      fs.rmSync(company);
      // Which key a value by section path fills is the loaded section's knowledge.
      const file = path.join(root, 'config/default.json');
      write(file, { 'leyyo.caller.ip': { 'trusted-proxies': '10.0.0.0/8' } });
      assert.match(unseen(), /config\/default\.json gives values by section path/);
      fs.rmSync(file);
      // A config package gives values while running.
      install(root, '@leyyo/app-config', ['@leyyo/core']);
      depend(root, '@leyyo/app-config');
      assert.match(unseen(), /a config package \(@leyyo\/app-config\) gives values while running/);
      // Named where doctor reads, nothing is left to doubt.
      testMatch.same(platform(root, { [TRUSTED]: '10.0.0.0/8' }), []);
    });

    test('[cli-t973] @leyyo/caller-ip brought by another package that a source imports reads the preset: no leyyo.platform.preset.unread', () => {
      const root = app('railway');
      fs.rmSync(path.join(root, 'src/caller-ip.ts'));
      const main = path.join(root, 'src/main.ts');
      write(main, fs.readFileSync(main, 'utf8').replace("import './caller-ip.ts';\n", ''));
      const file = path.join(root, 'package.json');
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        dependencies: Record<string, string | undefined>;
      };
      json.dependencies['@leyyo/caller-ip'] = undefined;
      write(file, json);
      const unread = (): DoctorProblem[] =>
        platform(root, { [TRUSTED]: '10.0.0.0/8' }).filter((p) =>
          p.message.includes('leyyo.platform.preset.unread'),
        );
      assert.match(unread()[0]?.message ?? '', /and no package the application loads brings it/);
      // In the tree through a dependency of a dependency.
      install(root, '@acme/base', ['@leyyo/core', '@leyyo/caller-limit']);
      install(root, '@leyyo/caller-limit', ['@leyyo/caller-ip']);
      install(root, '@leyyo/caller-ip');
      assert.equal(unread().length, 1);
      depend(root, '@acme/base');
      // A dependency nothing imports loads nothing.
      assert.equal(unread().length, 1);
      const sources = ["import '@acme/base/setup';\n"];
      testMatch.same(staticProject.usage(root, '@leyyo/caller-ip', []), undefined);
      testMatch.same(staticProject.usage(root, '@leyyo/caller-ip', sources), {
        by: 'package',
        via: ['@acme/base', '@leyyo/caller-limit'],
      });
      write(path.join(root, 'src/company.ts'), "import type { Base } from '@acme/base';\n");
      assert.equal(unread().length, 1);
      write(path.join(root, 'src/company.ts'), sources[0] ?? '');
      testMatch.same(unread(), []);
      // A direct dependency that only the project names is not brought by a package.
      depend(root, '@leyyo/caller-ip');
      fs.rmSync(path.join(root, 'node_modules/@leyyo/caller-limit'), { recursive: true });
      assert.equal(unread().length, 1);
      testMatch.same(
        staticProject.usage(root, '@leyyo/caller-ip', ["import '@leyyo/caller-ip';"]),
        {
          by: 'source',
          via: [],
        },
      );
    });

    test('[cli-t974] a preset module and a GraphQL host loaded by a package of the tree count as loaded: no preset.missing, no leyyo.cli.graphql', () => {
      const root = app();
      doctor(root, { isFix: true });
      write(path.join(root, 'fly.toml'), `app = "shop"\n\n[env]\n  ${TRUSTED} = "10.0.0.0/8"\n`);
      const missing = (): DoctorProblem[] =>
        platform(root).filter((p) => p.message.includes('leyyo.platform.preset.missing'));
      assert.equal(missing().length, 1);
      // A comment that names the module loads nothing; the import of the built code does.
      install(root, '@acme/base', ['@leyyo/core', '@leyyo/graphql-http'], {
        'dist/index.js': '// import "@leyyo/platform/fly";\nexport const base=1;',
      });
      depend(root, '@acme/base');
      assert.equal(missing().length, 1);
      write(
        path.join(root, 'node_modules/@acme/base/dist/index.js'),
        'import"@leyyo/platform/fly";export const base=1;',
      );
      testMatch.same(staticProject.usage(root, '@leyyo/platform/fly', []), {
        by: 'package',
        via: ['@acme/base'],
      });
      // Loaded: what is left is its reader, which nothing brings.
      testMatch.same(missing(), []);
      assert.match(
        platform(root)[0]?.message ?? '',
        /leyyo\.platform\.preset\.unread at the start/,
      );
      // The host of the resolvers, brought by the same package once a source imports it.
      write(
        path.join(root, 'src/orders.resolver.ts'),
        `import { Fqn, Output } from '@leyyo/core';
import { GraphqlQuery, GraphqlResolver } from '@leyyo/graphql';
import { FQN } from './namespace.ts';

@Fqn(FQN.of('OrdersResolver'))
@GraphqlResolver()
export class OrdersResolver {
  @GraphqlQuery()
  @Output('string')
  orders(): string {
    return 'orders';
  }
}
`,
      );
      const host = (): DoctorProblem[] =>
        doctor(root, { env: {} }).problems.filter((p) => p.rule === 'leyyo.cli.graphql');
      install(root, '@leyyo/graphql-http');
      assert.match(host()[0]?.message ?? '', /and no package the application loads brings one/);
      write(path.join(root, 'src/company.ts'), "import { base } from '@acme/base';\n");
      testMatch.same(host(), []);
    });

    test('[cli-t975] PROPAGATION_MAX_BYTES and LOG_LEVELS_CALL are read from config files and presets too; a budget judged by a value a run may read otherwise says so', () => {
      const { root, base } = library();
      const found = (prefix: string): DoctorProblem[] =>
        doctor(root).problems.filter((p) => p.rule.startsWith(prefix));
      const budget = (): DoctorProblem[] =>
        found('leyyo.core.').filter((p) => p.rule === 'leyyo.core.propagation.over-budget');
      testMatch.same(budget(), []);
      // A file of another environment does not hold where doctor runs.
      write(path.join(base, 'config/production.json'), { PROPAGATION_MAX_BYTES: 100 });
      testMatch.same(budget(), []);
      write(path.join(base, 'config/default.json'), { PROPAGATION_MAX_BYTES: 100 });
      fs.rmSync(path.join(base, 'config/production.json'));
      const [over] = budget();
      assert.match(over?.message ?? '', /past PROPAGATION_MAX_BYTES 100: /);
      assert.doesNotMatch(over?.message ?? '', /not seen statically/);
      // A preset under the file; one with isFixed over it.
      write(
        path.join(base, 'src/limits.ts'),
        `${PRESET}config.preset({ PROPAGATION_MAX_BYTES: 8192 });\n`,
      );
      assert.equal(budget().length, 1);
      write(
        path.join(base, 'src/limits.ts'),
        `${PRESET}config.preset({ PROPAGATION_MAX_BYTES: 8192 }, { isFixed: true });\n`,
      );
      testMatch.same(budget(), []);
      // A source only a run shows: the finding says what it counted with.
      write(path.join(base, 'src/limits.ts'), `${PRESET}config.preset(limits());\n`);
      assert.match(
        budget()[0]?.message ?? '',
        /\(PROPAGATION_MAX_BYTES is not seen statically, counted as 100: src\/limits\.ts:2 gives config\.preset values that are not written out\)$/,
      );
      fs.rmSync(path.join(base, 'src/limits.ts'));
      // The call level rules, of every place that gives them.
      write(path.join(base, 'config/default.json'), { LOG_LEVELS_CALL: 'shop.id:7=debug' });
      write(
        path.join(base, 'src/levels.ts'),
        `${PRESET}config.preset({ LOG_LEVELS_CALL: 'shop:1=trace' });\n`,
      );
      testMatch.same(
        found('leyyo.log.')
          .map((p) => `${p.rule} ${p.file}`)
          .sort(),
        [
          'leyyo.log.call-rule-local workspaces/base/config/default.json',
          'leyyo.log.call-rule-local workspaces/base/src/levels.ts',
        ],
      );
    });

    test('[cli-t976] the transport exceptions given in a config.preset are listed like those of the env and config files, a blank reason warned of', () => {
      const root = testKit.tempFolder({}).path;
      write(
        path.join(root, 'src/db.ts'),
        [
          PRESET,
          'config.preset({',
          "  ORDERS_DB_INSECURE_REASON: 'the cluster of the lab has a self-signed certificate',",
          "  STOCK_DB_INSECURE_REASON: ' ',",
          '  AUDIT_DB_INSECURE_REASON: reasonOf(),',
          "  TRANSPORT_TRUSTED_HOSTS: '*.lab.internal',",
          "  ORDERS_DB_HOST: 'db',",
          '});',
          '',
        ].join('\n'),
      );
      const scan = transportExceptions.find(root, '', [path.join(root, 'src/db.ts')]);
      testMatch.same(
        scan.exceptions.map((e) => [e.file, e.key, e.reason]),
        [
          [
            'src/db.ts:4',
            'ORDERS_DB_INSECURE_REASON',
            'the cluster of the lab has a self-signed certificate',
          ],
          ['src/db.ts:5', 'STOCK_DB_INSECURE_REASON', ' '],
          ['src/db.ts:6', 'AUDIT_DB_INSECURE_REASON', undefined],
          ['src/db.ts:7', 'TRANSPORT_TRUSTED_HOSTS', undefined],
        ],
      );
      testMatch.same(
        scan.warnings.map((w) => w.file),
        ['src/db.ts:5', 'src/db.ts:7'],
      );
      testMatch.like(scan.exceptions[3], { hosts: '*.lab.internal' });
    });
  },
);
