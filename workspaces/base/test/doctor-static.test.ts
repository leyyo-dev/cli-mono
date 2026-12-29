import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { runBuild } from '@leyyo/build';
import { installedDir, MANIFEST_FILE, type Manifest } from '@leyyo/cli-manifest';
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
    dependencies?: Record<string, string>;
  };
  write(file, { ...json, dependencies: { ...json.dependencies, [name]: '^1.0.0' } });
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
      "import { FQN } from './leyyo/namespace.ts';",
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

/** A config section as a manifest carries it: its prefix, its path and its `@ConfigKey` fields. */
function section(
  prefix: string,
  configPath: string | undefined,
  fields: Readonly<Record<string, string | true | false>>,
  keyCase?: string,
): object {
  return {
    kind: 'config',
    name: `${prefix}Config`,
    prefix,
    ...(configPath === undefined ? {} : { configPath }),
    ...(keyCase === undefined ? {} : { keyCase }),
    fields: Object.entries(fields).map(([name, key]) => ({
      name,
      env: `${prefix}_${name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()}`,
      ...(key === false ? {} : { isConfigKey: true }),
      ...(typeof key === 'string' ? { configKey: key } : {}),
    })),
  };
}

/** Installs a leyyo package whose built manifest holds `entries`, as a dependency of the project. */
function installSections(root: string, name: string, entries: readonly object[]): void {
  install(root, name, ['@leyyo/core'], {
    [MANIFEST_FILE]: JSON.stringify({ version: 1, package: { name }, entries, classes: {} }),
  });
  depend(root, name);
}

/**
 * The sections of the three keys with a path, as a company package would declare them. The
 * sections of `@leyyo/caller-ip` and `@leyyo/core` have no path today, so no file fills their
 * keys by section path; these stand in for them.
 */
const PATH_SECTIONS: readonly object[] = [
  section('CALLER_IP', 'caller.ip', { trustedProxies: true, geo: false }),
  section('PROPAGATION', 'core.propagation', { maxBytes: 'max-bytes' }),
  section('LOG_LEVELS', 'log.levels', { call: true }),
];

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
      assert.match(
        unseen(),
        /config\/default\.json gives values by a section path no manifest names \(leyyo\.caller\.ip\)/,
      );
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
import { FQN } from './leyyo/namespace.ts';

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

    test('[cli-t978] a value a config file gives by section path fills the key the manifests map it to: CALLER_IP_TRUSTED_PROXIES ends the reminder, PROPAGATION_MAX_BYTES sets the budget, LOG_LEVELS_CALL is judged, each with its file and path', () => {
      const root = app('fly');
      installSections(root, '@acme/net', PATH_SECTIONS);
      const file = path.join(root, 'config/default.json');
      assert.equal(platform(root).length, 1);
      write(file, { 'caller.ip': { trustedProxies: ['10.0.0.0/8', '172.16.0.0/12'] } });
      testMatch.same(platform(root), []);
      testMatch.same(staticProject.config(root, TRUSTED, {}), {
        key: TRUSTED,
        places: [
          {
            kind: 'config-file',
            file: 'config/default.json',
            path: 'caller.ip.trustedProxies',
            value: '10.0.0.0/8,172.16.0.0/12',
            isShipped: true,
          },
        ],
        value: '10.0.0.0/8,172.16.0.0/12',
        unread: [],
        doubts: [],
      });
      // A blank text is unset to the core; the file of the environment of a deployment counts.
      write(file, { 'caller.ip': { trustedProxies: ' ' } });
      assert.equal(platform(root).length, 1);
      assert.doesNotMatch(platform(root)[0]?.message ?? '', /not seen statically/);
      fs.rmSync(file);
      write(path.join(root, 'config/production.json'), {
        'caller.ip': { trustedProxies: '10.0.0.0/8' },
      });
      testMatch.same(platform(root), []);
      testMatch.like(staticProject.config(root, TRUSTED, {}), {
        value: undefined,
        places: [{ path: 'caller.ip.trustedProxies', environment: 'production' }],
      });
      // One level only, as flattenConfig of the core reads: `caller` is no path of a section.
      write(path.join(root, 'config/production.json'), {
        caller: { ip: { trustedProxies: ['10.0.0.0/8'] } },
      });
      assert.match(
        platform(root)[0]?.message ?? '',
        /config\/production\.json gives values by a section path no manifest names \(caller\)/,
      );

      const { root: mono, base } = library();
      installSections(base, '@acme/net', PATH_SECTIONS);
      const found = (prefix: string): DoctorProblem[] =>
        doctor(mono).problems.filter((p) => p.rule.startsWith(prefix));
      const budget = (): DoctorProblem[] =>
        found('leyyo.core.').filter((p) => p.rule === 'leyyo.core.propagation.over-budget');
      testMatch.same(budget(), []);
      write(path.join(base, 'config/default.json'), {
        'core.propagation': { 'max-bytes': 100 },
        'log.levels': { call: 'shop.id:7=debug' },
      });
      const [over] = budget();
      assert.match(over?.message ?? '', /past PROPAGATION_MAX_BYTES 100: /);
      assert.doesNotMatch(over?.message ?? '', /not seen statically/);
      testMatch.same(
        found('leyyo.log.').map((p) => `${p.rule} ${p.file}`),
        ['leyyo.log.call-rule-local workspaces/base/config/default.json'],
      );
      testMatch.like(staticProject.config(base, 'LOG_LEVELS_CALL', {}).places, [
        { file: 'config/default.json', path: 'log.levels.call', value: 'shop.id:7=debug' },
      ]);
    });

    test('[cli-t979] by section path a value stands as in the core: under the flat key of the files of the run, under the environment, over a preset, under a fixed one; a path or a key no manifest names keeps the file unread, an older manifest too', () => {
      const root = app('fly');
      const KEY = 'PROPAGATION_MAX_BYTES';
      installSections(root, '@acme/net', PATH_SECTIONS);
      const defaults = path.join(root, 'config/default.json');
      const production = path.join(root, 'config/production.json');
      const read = (env: Record<string, string> = {}): unknown[] => {
        const given = staticProject.config(root, KEY, env);
        return [given.value, ...given.places.map((p) => p.path ?? p.file)];
      };
      // One file: the flat key stands over the value by path (the same source to the core).
      write(defaults, { [KEY]: 1, 'core.propagation': { 'max-bytes': 2 } });
      testMatch.same(read(), ['1', 'config/default.json', 'core.propagation.max-bytes']);
      // The files of the run are one source: the flat key of default.json stands over a value
      // by path of the file of the environment; by path, the file of the environment wins.
      write(production, { 'core.propagation': { 'max-bytes': 3 } });
      const run = { DEPLOY_ENV: 'production' };
      testMatch.same(read(run), [
        '1',
        'config/default.json',
        'core.propagation.max-bytes',
        'core.propagation.max-bytes',
      ]);
      write(defaults, { 'core.propagation': { 'max-bytes': 2 } });
      testMatch.same(read(run)[0], '3');
      testMatch.same(read()[0], '2');
      testMatch.same(staticProject.config(root, KEY, {}).doubts, [
        'config/production.json gives PROPAGATION_MAX_BYTES for the environment production',
      ]);
      fs.rmSync(production);
      // The environment and .env over it, a preset under it, a fixed preset over all.
      testMatch.same(read({ [KEY]: '4' })[0], '4');
      write(path.join(root, '.env'), `${KEY}=5\n`);
      testMatch.same(read()[0], '5');
      fs.rmSync(path.join(root, '.env'));
      const limits = path.join(root, 'src/limits.ts');
      write(limits, `${PRESET}config.preset({ ${KEY}: 6 });\n`);
      testMatch.same(read(), ['2', 'core.propagation.max-bytes', 'src/limits.ts:2']);
      write(limits, `${PRESET}config.preset({ ${KEY}: 6 }, { isFixed: true });\n`);
      testMatch.same(read(), ['6', 'src/limits.ts:2', 'core.propagation.max-bytes']);
      fs.rmSync(limits);
      // A value that is no text, number, boolean or list of them gives the key, not its value.
      write(defaults, { 'core.propagation': { 'max-bytes': { soft: 2 } } });
      testMatch.like(staticProject.config(root, KEY, {}), {
        value: undefined,
        places: [{ path: 'core.propagation.max-bytes', value: undefined }],
        unread: [],
        doubts: ['config/default.json gives PROPAGATION_MAX_BYTES a value that is not written out'],
      });

      // Every value mapped: the file is read. A key the section has not, a path no section has.
      const unread = (values: object): readonly string[] => {
        write(defaults, values);
        return staticProject.config(root, KEY, {}).unread;
      };
      testMatch.same(
        unread({ 'caller.ip': { trustedProxies: 'a' }, 'log.levels': { call: 'x:1=debug' } }),
        [],
      );
      testMatch.same(unread({ 'caller.ip': { geo: true, 'trusted-proxies': 'a' } }), [
        'config/default.json gives caller.ip.geo, which no @ConfigKey of the section is seen to read',
        'config/default.json gives caller.ip.trusted-proxies, which no @ConfigKey of the section is seen to read',
      ]);
      testMatch.same(
        unread({
          'mrp.orders': { timeout: 3 },
          'mrp.plants': {},
          'log.levels': { call: 'x:1=debug' },
        }),
        [
          'config/default.json gives values by a section path no manifest names (mrp.orders, mrp.plants)',
        ],
      );
      // A field without a written key takes the key case of its section, else of the application.
      installSections(root, '@acme/mrp', [
        section('MRP', 'mrp.orders', { maxBatch: true, timeoutMs: true }, 'kebab'),
        section('PLANT', 'mrp.plants', { maxBatch: true }),
      ]);
      testMatch.same(
        unread({ 'mrp.orders': { 'max-batch': 3 }, 'mrp.plants': { maxBatch: 4 } }),
        [],
      );
      testMatch.same(staticProject.config(root, 'PLANT_MAX_BATCH', {}).value, '4');
      testMatch.same(staticProject.config(root, 'MRP_MAX_BATCH', {}).value, '3');
      write(limits, `${PRESET}config.configure({ keyCase: 'snake' });\n`);
      testMatch.same(
        unread({ 'mrp.orders': { 'max-batch': 3 }, 'mrp.plants': { max_batch: 4 } }),
        [],
      );
      testMatch.same(staticProject.config(root, 'PLANT_MAX_BATCH', {}).value, '4');
      fs.rmSync(limits);
      // A manifest written before the path was carried, and one that is no JSON: never an error,
      // the file stays a source that only a run shows.
      installSections(root, '@acme/mrp', [section('MRP', undefined, { maxBatch: false })]);
      testMatch.same(unread({ 'mrp.orders': { 'max-batch': 3 } }), [
        'config/default.json gives values by a section path no manifest names (mrp.orders)',
      ]);
      assert.match(
        platform(root)[0]?.message ?? '',
        /^Fly\.io: CALLER_IP_TRUSTED_PROXIES is not seen statically: .*\(config\/default\.json gives values by a section path no manifest names \(mrp\.orders\)\)/,
      );
      write(path.join(root, 'node_modules/@acme/mrp', MANIFEST_FILE), '{ "entries": [');
      assert.equal(unread({ 'mrp.orders': { 'max-batch': 3 } }).length, 1);
    });

    test('[cli-t980] read from packages as they are built: a package built by leyyo-build in the folder of the test maps its paths, its own sections are read from the sources, and the installed @leyyo/core is read as it is', () => {
      const root = app('fly');
      // A company package with a section of the key, built here by the writer of this repo.
      const built = testKit.tempFolder({
        'package.json': JSON.stringify({
          name: '@acme/net',
          version: '1.0.0',
          keywords: ['x-be-component'],
          files: ['dist'],
          peerDependencies: { '@leyyo/core': '*' },
        }),
        'src/leyyo/namespace.ts':
          "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('acme.net');\n",
        'src/config/proxies.config.ts': [
          "import { Config, ConfigKey, Field } from '@leyyo/core';",
          "import { FQN } from '../leyyo/namespace.ts';",
          '',
          "@Config(FQN.of('ProxiesConfig'), { prefix: 'CALLER_IP', path: 'acme.net', keyCase: 'kebab' })",
          'export class ProxiesConfig {',
          "  @ConfigKey() @Field('leyyo.core.PlainText[]') trustedProxies: string[] = [];",
          '}',
          '',
        ].join('\n'),
      }).path;
      let printed = '';
      const out = new Writable({
        write(chunk: Buffer, _encoding, done) {
          printed += chunk.toString();
          done();
        },
      });
      assert.equal(runBuild(['manifest'], built, out), 0, printed);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(built, MANIFEST_FILE), 'utf8'),
      ) as Manifest;
      testMatch.like(
        manifest.entries.find((e) => e.kind === 'config'),
        {
          configPath: 'acme.net',
          keyCase: 'kebab',
          fields: [{ name: 'trustedProxies', env: TRUSTED, isConfigKey: true }],
        },
      );
      // Installed as npm would: the package.json and the dist, no sources.
      const installed = path.join(root, 'node_modules/@acme/net');
      fs.mkdirSync(installed, { recursive: true });
      fs.cpSync(path.join(built, 'package.json'), path.join(installed, 'package.json'));
      fs.cpSync(path.join(built, 'dist'), path.join(installed, 'dist'), { recursive: true });
      depend(root, '@acme/net');
      // The core this repo runs with, as it was published: its sections name no path.
      const core = fs.realpathSync(installedDir(import.meta.dirname, '@leyyo/core') ?? '');
      assert.ok(fs.existsSync(path.join(core, MANIFEST_FILE)), core);
      fs.mkdirSync(path.join(root, 'node_modules/@leyyo'), { recursive: true });
      fs.symlinkSync(core, path.join(root, 'node_modules/@leyyo/core'), 'dir');
      const file = path.join(root, 'config/default.json');
      write(file, { 'acme.net': { 'trusted-proxies': ['10.0.0.0/8'] } });
      testMatch.same(platform(root), []);
      testMatch.like(staticProject.config(root, TRUSTED, {}), {
        value: '10.0.0.0/8',
        places: [{ file: 'config/default.json', path: 'acme.net.trusted-proxies' }],
        unread: [],
      });
      // A section of the application itself is read from its sources, nothing built.
      write(
        path.join(root, 'src/config/limits.config.ts'),
        [
          "import { Config, ConfigKey, Field } from '@leyyo/core';",
          "import { FQN } from '../leyyo/namespace.ts';",
          '',
          "@Config(FQN.of('LimitsConfig'), { prefix: 'SHOP_LIMITS', path: 'shop.limits' })",
          'export class LimitsConfig {',
          "  @ConfigKey('max-bytes') @Field('integer') maxBytes = 4096;",
          '}',
          '',
        ].join('\n'),
      );
      write(file, {
        'shop.limits': { 'max-bytes': 512 },
        'leyyo.core.propagation': { maxBytes: 1 },
      });
      const given = staticProject.config(root, 'SHOP_LIMITS_MAX_BYTES', {});
      testMatch.like(given, { value: '512', places: [{ path: 'shop.limits.max-bytes' }] });
      // No section of the installed core has that path: no key is filled, the file stays unread.
      testMatch.same(given.unread, [
        'config/default.json gives values by a section path no manifest names (leyyo.core.propagation)',
      ]);
      testMatch.same(staticProject.config(root, 'PROPAGATION_MAX_BYTES', {}).places, []);
    });

    test('[cli-t981] inside staticProject.share a project is read once, whatever is asked; after it and between two runs of doctor the files are read again', () => {
      const root = app('fly');
      installSections(root, '@acme/net', PATH_SECTIONS);
      const file = path.join(root, 'config/default.json');
      const company = path.join(root, 'src/company.ts');
      const valueOf = (key: string): string | undefined =>
        staticProject.config(root, key, {}).value;
      write(file, { [TRUSTED]: 'a', 'core.propagation': { 'max-bytes': 1 } });
      const presets = staticProject.presets(root).entries.length;
      const seen = staticProject.share(() => {
        const first = [valueOf(TRUSTED), valueOf('PROPAGATION_MAX_BYTES')];
        // What changes while it runs is not read: the files, the sources, the tree.
        write(file, { [TRUSTED]: 'b', 'core.propagation': { 'max-bytes': 2 } });
        write(company, `${PRESET}config.preset({ LOG_LEVELS_CALL: 'shop:1=trace' });\n`);
        fs.rmSync(path.join(root, 'node_modules'), { recursive: true });
        const usage = staticProject.share(() => staticProject.presets(root).entries.length);
        return [...first, valueOf(TRUSTED), valueOf('PROPAGATION_MAX_BYTES'), usage];
      });
      testMatch.same(seen, ['a', '1', 'a', '1', presets]);
      // After it nothing is kept: the tree is gone, so the path names no section.
      testMatch.same(valueOf(TRUSTED), 'b');
      testMatch.same(valueOf('PROPAGATION_MAX_BYTES'), undefined);
      assert.equal(staticProject.presets(root).entries.length, presets + 1);
      // A share that throws keeps nothing either.
      assert.throws(() =>
        staticProject.share(() => {
          valueOf(TRUSTED);
          throw new RangeError('stop');
        }),
      );
      write(file, { [TRUSTED]: 'c' });
      testMatch.same(valueOf(TRUSTED), 'c');
      // Two runs of doctor: the second sees what changed after the first.
      testMatch.same(platform(root), []);
      fs.rmSync(file);
      assert.equal(platform(root).length, 1);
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
