import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import {
  cli,
  doctor,
  doctorLint,
  newProject,
  packageStability,
  readmeGuarantees,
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

const write = (file: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`);
};

/** A fresh project of `leyyo new`. */
function healthy(): string {
  const parent = testKit.tempFolder({}).path;
  return newProject(parent, 'sales', {
    shell: quiet,
    // A repository of leyyo itself: its scope and organization.
    isMono: true,
    scope: '@leyyo',
    github: 'leyyo-dev',
    isGitInit: false,
    core: '^4.1.44',
  }).dir;
}

describe('doctor', { timeout: 30_000 }, () => {
  test('[cli-t140] a project of leyyo new is healthy', () => {
    testMatch.same(doctor(healthy()), { problems: [], fixed: [] });
  });

  test('[cli-t1172] --fix of a CLI older than the one of the project stops and writes nothing, for an installed one and for one of the lock file; the checks still run, and the same or an older one of the project is fine', async () => {
    const root = healthy();
    const ignore = path.join(root, '.gitignore');
    fs.writeFileSync(ignore, 'node_modules/\n');
    const installed = path.join(root, 'node_modules/@leyyo/cli/package.json');
    const lock = path.join(root, 'package-lock.json');
    const refuses = async (): Promise<void> => {
      const refused = /uses 999\.0\.0; nothing was fixed/;
      assert.throws(() => doctor(root, { isFix: true }), refused);
      await assert.rejects(cli.one(['doctor', '--fix'], root, quiet), refused);
      assert.equal(fs.readFileSync(ignore, 'utf8'), 'node_modules/\n');
      assert.ok(doctor(root).problems.some((p) => p.isFixable));
    };
    write(installed, { name: '@leyyo/cli', version: '999.0.0' });
    await refuses();
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true });
    write(lock, { packages: { 'node_modules/@leyyo/cli': { version: '999.0.0' } } });
    await refuses();
    write(installed, { name: '@leyyo/cli', version: '0.0.1' });
    assert.ok(doctor(root, { isFix: true }).fixed.length > 0);
  });

  test('[cli-t751] marks a Node.js-only package: the keyword and the README line, fixed by --fix', () => {
    const root = healthy();
    const folder = path.join(root, 'workspaces/base');
    const file = path.join(folder, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    write(file, { ...json, dependencies: { ioredis: '^5.0.0' } });
    const runtime = (problems: readonly DoctorProblem[]): string[] =>
      problems
        .filter((p) => p.rule === 'key.1.8')
        .map((p) => `${p.file} ${p.isFixable ? 'fixable' : 'by hand'}`)
        .sort();
    testMatch.same(runtime(doctor(root).problems), [
      'workspaces/base/README.md fixable',
      'workspaces/base/package.json fixable',
    ]);
    testMatch.same(runtime(doctor(root, { isFix: true }).problems), []);
    const fixed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    assert.ok((fixed['keywords'] as string[]).includes('node-only'));
    const readme = fs.readFileSync(path.join(folder, 'README.md'), 'utf8');
    assert.ok(
      readme.includes(
        'Stability: stable — follows semantic versioning from 1.0.\n\nRuntime: Node.js only (ioredis).\n\n# @leyyo/sales',
      ),
      readme,
    );
    testMatch.same(doctor(root), { problems: [], fixed: [] });
  });

  test('[cli-t141] finds broken package.json files, root files and sources', () => {
    const root = healthy();
    const base = path.join(root, 'workspaces/base');
    const json = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    const scripts = json['scripts'] as Record<string, string>;
    delete scripts['lint'];
    write(path.join(base, 'package.json'), {
      ...json,
      license: 'MIT',
      keywords: ['stable', 'typescript', 'x-be-component'],
      repository: { type: 'git', url: 'x' },
      scripts: { ...scripts, 'publish:npm': 'npm publish' },
    });
    write(
      path.join(base, 'src/leyyo/guard.ts'),
      "import { packageGuard } from '@leyyo/core';\npackageGuard.register('@leyyo/sales');\n",
    );
    write(path.join(base, 'src/assets/i18n/en.json'), {});
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\npackage-lock.json\n');
    fs.rmSync(path.join(root, '.nvmrc'));
    fs.chmodSync(path.join(root, '.githooks/pre-commit'), 0o644);
    fs.mkdirSync(path.join(root, 'commands'));
    fs.rmSync(path.join(root, 'README.md'));
    const { problems } = doctor(root);
    testMatch.same(
      problems.map((p) => `${p.rule} ${p.file}`).sort(),
      [
        'tol.3.1 .gitignore',
        'tol.3.1 .githooks/pre-commit',
        'tol.3.1 .nvmrc',
        'cli.1.1 commands',
        'g:ban.1.1 README.md',
        'g:key.2.2.2 workspaces/base/package.json',
        'g:npm.5.5 workspaces/base/package.json',
        'g:npm.5.1 workspaces/base/package.json',
        'cli.3.2 workspaces/base/package.json',
        'cli.3 workspaces/base/package.json',
        'txt.1.7 workspaces/base/src/leyyo/guard.ts',
      ].sort(),
    );
    assert.equal(problems.find((p) => p.rule === 'cli.1.1')?.isFixable, false);
  });

  test('[cli-t670] repeats the @Isolated() check of leyyo extract in a package: a worker without @Lazy(), a class without an FQN', () => {
    const root = healthy();
    const src = path.join(root, 'workspaces/base/src');
    write(
      path.join(src, 'report.worker.ts'),
      `import { Fqn, Isolated } from '@leyyo/core';
import { OnJob, Worker } from '@leyyo/queue';

@Fqn('leyyo.sales.ReportWorker')
@Isolated()
@Worker()
export class ReportWorker {
  @OnJob('reports.build-report')
  build(): Promise<void> {
    return Promise.resolve();
  }
}
`,
    );
    write(
      path.join(src, 'plain.task.ts'),
      `import { Isolated } from '@leyyo/core';

@Isolated()
export class PlainTask {}
`,
    );
    const found = doctor(root)
      .problems.filter((p) => p.rule === 'leyyo.cli.extract')
      .map((p) => [p.file, p.message.split(';')[0]]);
    testMatch.same(found.sort(), [
      ['workspaces/base/src/plain.task.ts:3', 'PlainTask: @Isolated() PlainTask has no FQN'],
      [
        'workspaces/base/src/report.worker.ts:4',
        'ReportWorker: @Isolated() ReportWorker runs in a worker only with @Lazy(): the worker imports its file by the URL of its lazy record',
      ],
    ]);
  });

  test('[cli-t1075] takes the guard of a package in src/leyyo/, and names one left in src beside it', () => {
    const root = healthy();
    const base = path.join(root, 'workspaces/base');
    const old = path.join(base, 'src/guard.ts');
    const moved = path.join(base, 'src/leyyo/guard.ts');
    fs.rmSync(old, { force: true });
    write(
      moved,
      "import { packageGuard } from '@leyyo/core';\npackageGuard.register('@leyyo/sales');\n",
    );
    testMatch.same(doctor(root).problems, []);
    // With texts it needs the URL, which --fix writes into the file where it stands.
    write(path.join(base, 'src/assets/i18n/en.json'), {});
    const { fixed, problems } = doctor(root, { isFix: true });
    testMatch.same(
      fixed.map((p) => `${p.rule} ${p.file}`),
      ['txt.1.7 workspaces/base/src/leyyo/guard.ts'],
    );
    testMatch.same(problems, []);
    assert.ok(fs.readFileSync(moved, 'utf8').includes("('@leyyo/sales', import.meta.url)"));
    fs.renameSync(moved, old);
    testMatch.same(
      doctor(root).problems.map((p) => `${p.rule} ${p.file}`),
      ['leyyo.cli.layout workspaces/base/src/guard.ts', 'one.1.2.1 workspaces/base/src'],
    );
    fs.rmSync(old);
    const found = doctor(root).problems.find((p) => p.rule === 'one.1.2.1');
    assert.ok(found?.message.includes('in src/leyyo/guard.ts (or src/index.ts)'));
  });

  test('[cli-t142] --fix fixes what it can and leaves the rest', () => {
    const root = healthy();
    const base = path.join(root, 'workspaces/base');
    write(
      path.join(base, 'src/leyyo/guard.ts'),
      "import { packageGuard } from '@leyyo/core';\npackageGuard.register('@leyyo/sales');\n",
    );
    write(path.join(base, 'src/assets/i18n/en.json'), {});
    fs.rmSync(path.join(base, 'src/assets/.gitkeep'));
    fs.rmSync(path.join(root, '.githooks'), { recursive: true });
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
    fs.mkdirSync(path.join(root, 'commands'));
    const result = doctor(root, { isFix: true });
    testMatch.same(result.fixed.map((p) => p.rule).sort(), ['tol.3.1', 'tol.3.1', 'txt.1.7']);
    testMatch.same(
      result.problems.map((p) => p.rule),
      ['cli.1.1'],
    );
    assert.ok(
      fs
        .readFileSync(path.join(base, 'src/leyyo/guard.ts'), 'utf8')
        .includes("packageGuard.register('@leyyo/sales', import.meta.url)"),
    );
    assert.ok(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').includes('/_backup/\n'));
    fs.rmdirSync(path.join(root, 'commands'));
    testMatch.same(doctor(root).problems, []);
  });

  test(
    '[cli-t143] guards, types and the ESM build of an x-js-component',
    { timeout: 30_000 },
    () => {
      const root = healthy();
      const base = path.join(root, 'workspaces/base');
      fs.writeFileSync(path.join(base, 'src/leyyo/guard.ts'), '');
      const json = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      write(path.join(base, 'package.json'), {
        ...json,
        keywords: ['stable', 'typescript', 'x-js-component', 'x-foo', 'x-mr-child'],
      });
      testMatch.same(
        doctor(root)
          .problems.map((p) => p.rule)
          .sort(),
        // A front-end package has a tsconfig.json of its own kind.
        ['g:key.2.5.1', 'one.1.2.1', 'tol.3.1'].sort(),
      );
      // Only a CommonJS x-js-component needs the extra ESM build.
      write(path.join(base, 'package.json'), {
        ...json,
        type: 'commonjs',
        keywords: ['stable', 'typescript', 'x-js-component', 'x-mr-child'],
      });
      testMatch.same(
        doctor(root)
          .problems.map((p) => p.rule)
          .sort(),
        ['cli.3.1', 'one.1.2.1', 'tol.3.1'],
      );
      write(path.join(base, 'package.json'), {
        ...json,
        name: '@leyyo/sales-types',
        keywords: ['stable', 'x-be-component', 'x-mr-child'],
      });
      testMatch.same(
        doctor(root).problems.map((p) => p.rule),
        ['g:key.3.2.1'],
      );
    },
  );

  test('[cli-t144] leyyo doctor fails while problems remain', async () => {
    const root = healthy();
    await cli.one(['doctor'], root, quiet);
    fs.rmSync(path.join(root, '.nvmrc'));
    await assert.rejects(cli.one(['doctor'], root, quiet), { message: /1 problem in / });
    await cli.one(['doctor', '--fix'], root, quiet);
    assert.equal(fs.readFileSync(path.join(root, '.nvmrc'), 'utf8'), '24\n');
  });

  test('[cli-t145] the root keywords, an Angular workspace, the build tool and a single package', () => {
    const root = healthy();
    const json = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    const devDependencies = { ...(json['devDependencies'] as Record<string, string>) };
    delete devDependencies['@leyyo/build'];
    write(path.join(root, 'package.json'), {
      ...json,
      license: 'ISC',
      keywords: ['x-monorepo', 'x-mr-child'],
      devDependencies,
    });
    const ng = path.join(root, 'workspaces/base/package.json');
    const base = JSON.parse(fs.readFileSync(ng, 'utf8')) as Record<string, unknown>;
    write(ng, {
      ...base,
      keywords: ['stable', 'angular', 'x-ng-component', 'x-mr-child'],
      scripts: {},
    });
    const { problems } = doctor(root);
    testMatch.same(
      problems.map((p) => `${p.rule} ${p.file}`).sort(),
      ['cli.3.5 package.json', 'g:key.2.4.2 package.json', 'g:key.3.2.1 package.json'].sort(),
    );
    doctor(root, { isFix: true });
    const fixed = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, string>
    >;
    assert.match(fixed['devDependencies']?.['@leyyo/build'] ?? '', /^\^\d+\.\d+\.\d+/);
    testMatch.same(fixed['keywords'], ['x-monorepo']);

    const single = testKit.tempFolder({}).path;
    write(path.join(single, 'package.json'), {
      name: '@acme/one',
      version: '1.0.0',
      keywords: ['typescript', 'x-be-component'],
      license: 'ISC',
      author: { name: 'x' },
    });
    const rules = doctor(single).problems.map((p) => p.rule);
    assert.ok(rules.includes('cli.3.4'));
    assert.ok(rules.includes('cli.3.5'));
    assert.ok(rules.includes('cli.3'));
  });

  test('[cli-t146] a literal or an enum without a registration (lit.1.1, lit.1.5)', () => {
    const root = healthy();
    const src = path.join(root, 'workspaces/base/src');
    write(
      path.join(src, 'order-status.ts'),
      [
        '// leyyo-define:literal',
        'const ITEMS = [',
        ...Array.from({ length: 12 }, (_, i) => `  'status-${String(i)}',`),
        '] as const;',
        'export type OrderStatus = (typeof ITEMS)[number];',
        'export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;',
        '',
      ].join('\n'),
    );
    write(
      path.join(src, 'payment-method.ts'),
      "export enum PaymentMethod {\n  CreditCard = 'credit-card',\n}\n",
    );
    write(path.join(src, 'gen', 'wire.ts'), 'export enum Wire {\n  A = 1,\n}\n');
    const rules = doctor(root).problems.map((p) => `${p.rule} ${p.file}`);
    assert.ok(rules.includes('lit.1.1 workspaces/base/src/order-status.ts'));
    assert.ok(rules.includes('lit.1.5 workspaces/base/src/payment-method.ts'));
    assert.equal(
      rules.some((r) => r.includes('gen/wire.ts')),
      false,
    );
    write(
      path.join(src, 'literals.ts'),
      "import { defineLiteral } from '@leyyo/core';\nimport { OrderStatusItems } from './order-status.ts';\n\ndefineLiteral(OrderStatusItems, 'leyyo.sales.OrderStatus');\n",
    );
    write(
      path.join(src, 'payment-method.ts'),
      "import { defineEnum } from '@leyyo/core';\n\nexport enum PaymentMethod {\n  CreditCard = 'credit-card',\n}\ndefineEnum(PaymentMethod, 'leyyo.sales.PaymentMethod');\n",
    );
    const after = doctor(root).problems.map((p) => p.rule);
    assert.ok(!after.includes('lit.1.1'));
    assert.ok(!after.includes('lit.1.5'));
  });

  test('[cli-t147] the size of classes comes from the project ESLint, its limits and disable comments', async () => {
    const root = testKit.tempFolder({
      'package.json': JSON.stringify({ name: 'sizes', type: 'module' }),
      'eslint.config.mjs': [
        "import parser from '@typescript-eslint/parser';",
        'const tooLarge = {',
        '  create: (context) => ({',
        '    ClassDeclaration: (node) => context.report({ node, message: `${node.id.name} is too large` }),',
        '  }),',
        '};',
        'export default [',
        '  {',
        "    files: ['**/*.ts'],",
        '    languageOptions: { parser },',
        "    plugins: { leyyo: { rules: { 'max-methods': tooLarge } } },",
        "    rules: { 'leyyo/max-methods': 'warn' },",
        '  },',
        '];',
        '',
      ].join('\n'),
      'src/wide.ts': 'export class Wide {}\n',
      'src/kept.ts':
        '// eslint-disable-next-line leyyo/max-methods -- a facade\nexport class Kept {}\n',
    }).path;
    fs.symlinkSync(
      path.resolve(import.meta.dirname, '../../../node_modules'),
      path.join(root, 'node_modules'),
    );
    const { problems } = await doctorLint.find(root);
    testMatch.same(problems, [
      {
        rule: 'leyyo/max-methods',
        file: 'src/wide.ts:1',
        message: 'Wide is too large',
        isFixable: false,
        isWarning: true,
      },
    ]);
    testMatch.same(await doctorLint.find(healthy()), { problems: [], fixed: [] });
  });

  test('[cli-t148] the plugin installed but not in the config, its levels, --fix, and no plugin', async () => {
    const modules = path.resolve(import.meta.dirname, '../../../node_modules');
    const root = testKit.tempFolder({
      'package.json': JSON.stringify({ name: 'named', type: 'module' }),
      'eslint.config.mjs': [
        "import parser from '@typescript-eslint/parser';",
        "export default [{ files: ['**/*.ts'], languageOptions: { parser } }];",
        '',
      ].join('\n'),
      'src/order.ts': "throw new DeveloperError('Bad.Key');\n",
      // A stand-in for @leyyo/cli-eslint: one rule with a fix, one without.
      'node_modules/@leyyo/cli-eslint/package.json': JSON.stringify({
        name: '@leyyo/cli-eslint',
        type: 'module',
        exports: './index.js',
      }),
      'node_modules/@leyyo/cli-eslint/index.js': [
        'const key = { meta: { fixable: "code" }, create: (context) => ({',
        '  Literal: (node) => node.value === "Bad.Key" && context.report({ node, message: "bad key",',
        '    fix: (fixer) => fixer.replaceText(node, "\'bad.key\'") }),',
        '}) };',
        'const name = { create: (context) => ({',
        '  Program: (node) => context.report({ node, message: "bad name" }),',
        '}) };',
        "const plugin = { rules: { 'developer-error-key': key, 'file-name': name }, configs: {} };",
        "plugin.configs.recommended = [{ plugins: { leyyo: plugin }, rules: { 'leyyo/developer-error-key': 'error', 'leyyo/file-name': 'warn' } }];",
        'export default plugin;',
        '',
      ].join('\n'),
    }).path;
    for (const name of ['eslint', '@typescript-eslint']) {
      fs.symlinkSync(path.join(modules, name), path.join(root, 'node_modules', name));
    }
    const found = await doctorLint.find(root);
    testMatch.same(
      found.problems.map(
        (p) => `${p.rule} ${p.file} ${String(p.isFixable)} ${String(p.isWarning)}`,
      ),
      [
        'leyyo.cli.eslint eslint.config false true',
        'leyyo/file-name src/order.ts:1 false true',
        'leyyo/developer-error-key src/order.ts:1 true undefined',
      ],
    );
    const fixed = await doctorLint.find(root, { isFix: true });
    testMatch.same(
      fixed.fixed.map((p) => p.rule),
      ['leyyo/developer-error-key'],
    );
    assert.equal(
      fs.readFileSync(path.join(root, 'src/order.ts'), 'utf8'),
      "throw new DeveloperError('bad.key');\n",
    );
    fs.rmSync(path.join(root, 'node_modules/@leyyo'), { recursive: true });
    testMatch.same(
      (await doctorLint.find(root)).problems.map((p) => `${p.rule} ${p.file}`),
      ['leyyo.cli.eslint package.json'],
    );
  });

  test('[cli-t690] doctor --fix writes the fixes of the rules, never their suggestions', async () => {
    const modules = path.resolve(import.meta.dirname, '../../../node_modules');
    const source = "await import('./x.ts');\n";
    const root = testKit.tempFolder({
      'package.json': JSON.stringify({ name: 'named', type: 'module' }),
      'eslint.config.mjs': [
        "import parser from '@typescript-eslint/parser';",
        "export default [{ files: ['**/*.ts'], languageOptions: { parser } }];",
        '',
      ].join('\n'),
      'src/order.ts': source,
      // A stand-in for @leyyo/cli-eslint: one rule that only suggests.
      'node_modules/@leyyo/cli-eslint/package.json': JSON.stringify({
        name: '@leyyo/cli-eslint',
        type: 'module',
        exports: './index.js',
      }),
      'node_modules/@leyyo/cli-eslint/index.js': [
        'const hook = { meta: { hasSuggestions: true }, create: (context) => ({',
        '  ImportExpression: (node) => context.report({ node, message: "defer it",',
        '    suggest: [{ desc: "defer", fix: (fixer) => fixer.insertTextBefore(node, "void ") }] }),',
        '}) };',
        "const plugin = { rules: { 'hook-import': hook }, configs: {} };",
        "plugin.configs.recommended = [{ plugins: { leyyo: plugin }, rules: { 'leyyo/hook-import': 'error' } }];",
        'export default plugin;',
        '',
      ].join('\n'),
    }).path;
    for (const name of ['eslint', '@typescript-eslint']) {
      fs.symlinkSync(path.join(modules, name), path.join(root, 'node_modules', name));
    }
    const fixed = await doctorLint.find(root, { isFix: true });
    testMatch.same(fixed.fixed, []);
    testMatch.same(
      fixed.problems.filter((p) => p.rule === 'leyyo/hook-import').map((p) => p.file),
      ['src/order.ts:1'],
    );
    assert.equal(fs.readFileSync(path.join(root, 'src/order.ts'), 'utf8'), source);
  });

  test('[cli-t1159] value imports of types and enums are reported; what the config says of the rule holds, and --fix leaves the imports', async () => {
    const modules = path.resolve(import.meta.dirname, '../../../node_modules');
    const source = "import { Order } from './order.ts';\nexport const orders: Order[] = [];\n";
    const config = (rules: string): string =>
      [
        "import tseslint from 'typescript-eslint';",
        "import leyyo from '@leyyo/cli-eslint';",
        'export default [tseslint.configs.base, ...leyyo.configs.recommended,',
        `  { files: ['**/*.ts'], rules: { ${rules} } }];`,
        '',
      ].join('\n');
    const root = testKit.tempFolder({
      'package.json': JSON.stringify({ name: 'imports', type: 'module' }),
      'eslint.config.mjs': config(''),
      'src/orders.ts': source,
      'src/order.ts': "export interface Order {}\nexport enum Kind { A = 'a', B = 'b' }\n",
    }).path;
    fs.symlinkSync(modules, path.join(root, 'node_modules'));
    const rule = '@typescript-eslint/consistent-type-imports';
    const shown = async (isFix = false): Promise<string[]> =>
      (await doctorLint.find(root, { isFix })).problems
        .map((p) => `${p.rule} ${p.file} ${String(p.isFixable)} ${String(p.isWarning)}`)
        .sort();
    const noEnum = 'leyyo/no-enum src/order.ts:2 false true';
    testMatch.same(await shown(), [`${rule} src/orders.ts:1 false true`, noEnum]);
    testMatch.same(await shown(true), [`${rule} src/orders.ts:1 false true`, noEnum]);
    assert.equal(fs.readFileSync(path.join(root, 'src/orders.ts'), 'utf8'), source);
    write(path.join(root, 'eslint.config.mjs'), config(`'${rule}': 'error'`));
    testMatch.same(await shown(), [`${rule} src/orders.ts:1 false undefined`, noEnum]);
    write(path.join(root, 'eslint.config.mjs'), config(`'${rule}': 'off'`));
    testMatch.same(await shown(), [noEnum]);
  });

  /** A static website as leyyo's own (`key.1.1`): Astro scripts, no tests, no leyyo sources. */
  function site(): string {
    const root = testKit.tempFolder({}).path;
    write(path.join(root, 'package.json'), {
      name: '@acme/site',
      version: '0.1.0',
      private: true,
      keywords: ['typescript', 'x-site'],
      license: 'ISC',
      author: { name: 'x' },
      type: 'module',
      scripts: {
        dev: 'astro dev',
        build: 'astro build',
        preview: 'astro preview',
        format: 'prettier --check .',
        'format:fix': 'prettier --write .',
        check: 'npm run x:type && npm run format && npm run build',
        fix: 'npm run format:fix',
        clean: 'rimraf dist',
        'x:type': 'astro check',
        prepare: 'git config core.hooksPath .githooks || exit 0',
      },
    });
    write(path.join(root, '.gitignore'), 'node_modules/\n.claude/\n.TODO.md\n/_backup/\n');
    write(path.join(root, '.githooks/pre-commit'), '#!/bin/sh\nexec leyyo guard\n');
    fs.chmodSync(path.join(root, '.githooks/pre-commit'), 0o755);
    write(path.join(root, '.nvmrc'), '26\n');
    write(path.join(root, 'README.md'), '<!-- banner:start -->\n<!-- banner:end -->\n');
    write(path.join(root, 'src/pages/index.astro'), '<h1>Hi</h1>\n');
    write(path.join(root, 'src/content.config.ts'), 'export const collections = {};\n');
    return root;
  }

  test('[cli-t149] an x-site with its scripts is healthy without tests, ESLint or @leyyo/build', async () => {
    const root = site();
    testMatch.same(doctor(root), { problems: [], fixed: [] });
    testMatch.same(await doctorLint.find(root), { problems: [], fixed: [] });
    await cli.one(['doctor'], root, quiet);
  });

  test('[cli-t150] an x-site keeps its own scripts, is never published and never a workspace', () => {
    const root = site();
    const file = path.join(root, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const scripts = { ...(json['scripts'] as Record<string, string>) };
    delete scripts['preview'];
    write(file, {
      ...json,
      keywords: ['javascript', 'x-site'],
      files: ['dist'],
      scripts: {
        ...scripts,
        build: 'tsc -p tsconfig.build.json',
        'x:banner': 'leyyo banner',
        'publish:npm': 'npm publish',
      },
    });
    testMatch.same(
      doctor(root)
        .problems.map((p) => `${p.rule} ${p.message}`)
        .sort(),
      [
        'cli.3 script build is "tsc -p tsconfig.build.json"',
        'cli.3 script preview is missing',
        'cli.3.2 the script publish:npm does not exist in leyyo projects',
        'cli.3.2 the script x:banner does not exist in leyyo projects',
        'key.1.2 an x-site is never published, so it has no files',
        'key.1.3 the language keyword of an x-site is typescript',
      ].sort(),
    );
    doctor(root, { isFix: true });
    const fixed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    assert.equal(fixed['files'], undefined);
    testMatch.same(
      Object.keys(fixed['scripts'] as Record<string, string>).sort(),
      [
        'build',
        'check',
        'clean',
        'dev',
        'fix',
        'format',
        'format:fix',
        'preview',
        'prepare',
        'x:type',
      ].sort(),
    );

    const mono = healthy();
    const base = path.join(mono, 'workspaces/base/package.json');
    const child = JSON.parse(fs.readFileSync(base, 'utf8')) as Record<string, unknown>;
    write(base, { ...child, keywords: ['typescript', 'x-site', 'x-mr-child'] });
    assert.ok(
      doctor(mono).problems.some(
        (p) => p.rule === 'key.1.2' && p.file === 'workspaces/base/package.json',
      ),
    );
  });

  /** An application of `leyyo new` (no --mono), in a user's scope. */
  function app(): string {
    const parent = testKit.tempFolder({}).path;
    return newProject(parent, 'shop', {
      shell: quiet,
      scope: '@acme',
      github: 'acme-labs',
      isGitInit: false,
      isBanner: false,
    }).dir;
  }

  test(
    "[cli-t455] an application of leyyo new is checked by an application's rules; --fix keeps its scripts",
    { timeout: 30_000 },
    () => {
      const root = app();
      const file = path.join(root, 'package.json');
      const before = fs.readFileSync(file, 'utf8');
      // No keywords, license, banner or commit guard: the rules of leyyo's own repositories.
      testMatch.same(
        doctor(root).problems.map((p) => `${p.rule} ${p.file} ${String(p.isWarning)}`),
        ['leyyo.cli.extract src/assets/leyyo/types.json true'],
      );
      const fixed = doctor(root, { isFix: true });
      testMatch.same(
        fixed.fixed.map((p) => p.rule),
        ['leyyo.cli.extract'],
      );
      assert.ok(fs.existsSync(path.join(root, 'src/assets/leyyo/types.json')));
      assert.equal(fs.readFileSync(file, 'utf8'), before);
      testMatch.same(doctor(root), { problems: [], fixed: [] });
    },
  );

  test(
    '[cli-t559] an application whose src/leyyo/gen/lazy.ts is out of date gets a warning; --fix writes it with types.json',
    { timeout: 30_000 },
    () => {
      const root = app();
      doctor(root, { isFix: true });
      const job = (pattern: string): string => `import { Fqn, Lazy } from '@leyyo/core';
import { Scheduler } from '@leyyo/scheduler';
import { FQN } from '../leyyo/namespace.ts';

@Fqn(FQN.of('ReportScheduler'))
@Lazy()
@Scheduler({ pattern: '${pattern}' })
export class ReportScheduler {}
`;
      const lazyFile = path.join(root, 'src/leyyo/gen/lazy.ts');
      fs.mkdirSync(path.join(root, 'src/jobs'));
      fs.writeFileSync(path.join(root, 'src/jobs/report.scheduler.ts'), job('0 3 * * *'));
      const stale = (): string[] =>
        doctor(root)
          .problems.filter((p) => p.file === 'src/leyyo/gen/lazy.ts')
          .map((p) => `${p.rule} ${String(p.isWarning)} ${String(p.isFixable)}`);
      testMatch.same(stale(), ['leyyo.cli.extract true true']);
      const fixed = doctor(root, { isFix: true }).fixed.filter(
        (p) => p.file === 'src/leyyo/gen/lazy.ts',
      );
      assert.equal(fixed.length, 1);
      assert.match(fixed[0]?.message ?? '', /@Lazy\(\) classes by their old declaration/);
      assert.ok(fs.readFileSync(lazyFile, 'utf8').includes('reportSchedulerEntry'));
      testMatch.same(doctor(root), { problems: [], fixed: [] });

      // The declaration changes: the record would time the job by the old pattern.
      fs.writeFileSync(path.join(root, 'src/jobs/report.scheduler.ts'), job('0 4 * * *'));
      testMatch.same(stale(), ['leyyo.cli.extract true true']);
      // A module edited by hand is stale as well.
      doctor(root, { isFix: true });
      fs.appendFileSync(lazyFile, '// edited\n');
      testMatch.same(stale(), ['leyyo.cli.extract true true']);
    },
  );

  test(
    '[cli-t1049] a field of an input typed by a package without records is a problem in an application: the input would lose it',
    { timeout: 30_000 },
    () => {
      const root = app();
      const lib = path.join(root, 'node_modules/coin-lib');
      fs.mkdirSync(lib, { recursive: true });
      fs.writeFileSync(
        path.join(lib, 'package.json'),
        JSON.stringify({ name: 'coin-lib', version: '1.0.0', types: 'index.d.ts' }),
      );
      fs.writeFileSync(
        path.join(lib, 'index.d.ts'),
        'export interface Coin<T> { amount: T; currency: string }\n',
      );
      fs.writeFileSync(
        path.join(root, 'src/cart.ts'),
        `import { Fqn, Infer } from '@leyyo/core';
import type { Coin } from 'coin-lib';
import { FQN } from './leyyo/namespace.ts';

@Fqn(FQN.of('Cart'))
@Infer()
export class Cart {
  note!: string;
  price!: Coin<number>;
}
`,
      );
      const found = doctor(root).problems.filter((p) => p.message.includes('Coin comes from'));
      assert.equal(found.length, 1);
      assert.equal(found[0]?.isWarning, undefined);
      assert.match(found[0]?.message ?? '', /Cart\.price/);
      assert.match(found[0]?.message ?? '', /an input would lose it: declare its type in this app/);
    },
  );

  test(
    '[cli-t1071] a file of leyyo at a place from before src/leyyo/ is a problem that names its place and the codemod, with src/leyyo/ or without it',
    { timeout: 30_000 },
    () => {
      const root = app();
      doctor(root, { isFix: true });
      const layoutOf = (dir: string): string[] =>
        doctor(dir)
          .problems.filter((p) => p.rule === 'leyyo.cli.layout')
          .map((p) => `${p.file} ${String(p.isWarning)} ${String(p.isFixable)}: ${p.message}`);
      testMatch.same(layoutOf(root), []);
      const from = (file: string): string => path.join(root, file);
      fs.copyFileSync(from('src/leyyo/namespace.ts'), from('src/namespace.ts'));
      const left = layoutOf(root);
      assert.equal(left.length, 1);
      assert.match(
        left[0] ?? '',
        /^src\/namespace\.ts undefined false: .*point the imports of src\/namespace\.ts to src\/leyyo\/namespace\.ts, then delete src\/namespace\.ts$/,
      );
      // Only the old place: the codemod moves it.
      fs.rmSync(from('src/leyyo'), { recursive: true });
      fs.writeFileSync(from('src/leyyo.models.gen.ts'), 'export {};\n');
      const old = layoutOf(root);
      assert.equal(old.length, 2);
      assert.match(
        old[0] ?? '',
        /its place is src\/leyyo\/namespace\.ts; leyyo codemod layout moves it/,
      );
      assert.match(
        old[1] ?? '',
        /^src\/leyyo\.models\.gen\.ts undefined false: .*its place is src\/leyyo\/gen\/models\.ts/,
      );
      // An interface file of that name is no namespace file.
      fs.rmSync(from('src/leyyo.models.gen.ts'));
      fs.writeFileSync(
        from('src/namespace.ts'),
        'export interface Namespace {\n  id: string;\n}\n',
      );
      testMatch.same(layoutOf(root), []);
    },
  );

  test(
    '[cli-t608] an application whose src/leyyo/gen/models.ts is out of date gets a warning; --fix writes it',
    { timeout: 30_000 },
    () => {
      const root = app();
      const json = path.join(root, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(json, 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      fs.writeFileSync(
        json,
        `${JSON.stringify(
          { ...pkg, dependencies: { ...pkg.dependencies, '@leyyo/entity-types': '^2.0.23' } },
          null,
          2,
        )}\n`,
      );
      doctor(root, { isFix: true });
      const entity = (lookup: string): string => `import { Field } from '@leyyo/core';
import { Entity } from '@leyyo/entity';
import { FQN } from '../leyyo/namespace.ts';

@Entity(FQN.of('Order')${lookup})
export class Order {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('leyyo.core.PlainText') name!: string;
}
`;
      const modelsFile = path.join(root, 'src/leyyo/gen/models.ts');
      fs.mkdirSync(path.join(root, 'src/entities'));
      fs.writeFileSync(path.join(root, 'src/entities/order.ts'), entity(''));
      const stale = (): string[] =>
        doctor(root)
          .problems.filter((p) => p.file === 'src/leyyo/gen/models.ts')
          .map((p) => `${p.rule} ${String(p.isWarning)} ${String(p.isFixable)}`);
      testMatch.same(stale(), ['leyyo.cli.extract true true']);
      const fixed = doctor(root, { isFix: true }).fixed.filter(
        (p) => p.file === 'src/leyyo/gen/models.ts',
      );
      assert.equal(fixed.length, 1);
      assert.match(fixed[0]?.message ?? '', /lookup and ref types/);
      assert.ok(
        fs
          .readFileSync(modelsFile, 'utf8')
          .includes('export type OrderLookup = BaseLookup<string>;'),
      );
      testMatch.same(stale(), []);

      // A color source moves the lookup to DisplayLookup: the module is stale again.
      fs.writeFileSync(
        path.join(root, 'src/entities/order.ts'),
        entity(", { lookup: { color: { from: ['id'], compute: () => 'red' } } }"),
      );
      testMatch.same(stale(), ['leyyo.cli.extract true true']);
    },
  );

  test('[cli-t456] an application with a broken .gitignore, an ignored lock and a type gen cannot write', () => {
    const root = app();
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\npackage-lock.json\n');
    fs.rmSync(path.join(root, '.nvmrc'));
    write(
      path.join(root, 'src/orders.controller.ts'),
      `import { Controller, Fqn, Post } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
interface CreateOrder {
  total: number;
}
@Controller({ path: '/orders' })
@Fqn(FQN.of('OrdersController'))
export class OrdersController {
  @Post('/')
  create(input: CreateOrder): string {
    return String(input.total);
  }
}
`,
    );
    const { problems } = doctor(root);
    testMatch.same(
      problems.filter((p) => p.isWarning !== true).map((p) => `${p.rule} ${p.file}`),
      [
        'leyyo.cli.app .gitignore',
        'g:git.3.4 .gitignore',
        'g:tol.2.2 .nvmrc',
        'leyyo.cli.extract src/orders.controller.ts:9',
      ],
    );
    assert.match(
      problems.find((p) => p.rule === 'leyyo.cli.extract' && p.isWarning !== true)?.message ?? '',
      /export interface CreateOrder/,
    );
    doctor(root, { isFix: true });
    assert.equal(
      fs.readFileSync(path.join(root, '.gitignore'), 'utf8'),
      'node_modules/\ndist/\n.env\n',
    );
  });
  test('[cli-t653] an application with @GraphqlResolver classes that loads no GraphQL host gets a warning; --fix writes the import once the dependency is there (graphql-235)', () => {
    const root = app();
    doctor(root, { isFix: true });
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
      doctor(root).problems.filter((p) => p.rule === 'leyyo.cli.graphql');
    const [first] = host();
    testMatch.like(first, { file: 'src/main.ts', isFixable: false, isWarning: true });
    assert.match(first?.message ?? '', /OrdersResolver/);
    assert.match(first?.message ?? '', /leyyo add @leyyo\/graphql-http/);
    // With the dependency, --fix writes the import into the entry, after its last import.
    const file = path.join(root, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      Record<string, string>
    >;
    json['dependencies'] = { ...json['dependencies'], '@leyyo/graphql-http': '^2.0.0' };
    write(file, json);
    testMatch.like(host()[0], { isFixable: true });
    doctor(root, { isFix: true });
    const main = fs.readFileSync(path.join(root, 'src/main.ts'), 'utf8');
    assert.match(main, /import '\.\/hello\.controller\.ts';\nimport '@leyyo\/graphql-http';\n/);
    testMatch.same(host(), []);
    // An import of @leyyo/graphql-ws anywhere in the sources loads a host too; a type import does not.
    fs.writeFileSync(
      path.join(root, 'src/main.ts'),
      main.replace("import '@leyyo/graphql-http';\n", ''),
    );
    write(
      path.join(root, 'src/setup.ts'),
      "import type { GraphqlWsHost } from '@leyyo/graphql-ws';\n",
    );
    assert.equal(host().length, 1);
    write(
      path.join(root, 'src/setup.ts'),
      "import { GraphqlWsHost } from '@leyyo/graphql-ws';\nexport { GraphqlWsHost };\n",
    );
    testMatch.same(host(), []);
  });

  test('[cli-t554] a published leyyo package says its stability once, in its keywords and its README', () => {
    const root = healthy();
    const readmeOf = (folder: string): string =>
      fs.readFileSync(path.join(root, folder, 'README.md'), 'utf8');
    const jsonOf = (folder: string): Record<string, unknown> =>
      JSON.parse(fs.readFileSync(path.join(root, folder, 'package.json'), 'utf8')) as Record<
        string,
        unknown
      >;
    // leyyo new marks the base of a leyyo monorepo stable.
    testMatch.same(jsonOf('workspaces/base')['keywords'], [
      'leyyo',
      'stable',
      'typescript',
      'x-be-component',
      'x-mr-child',
    ]);
    assert.ok(
      readmeOf('workspaces/base').includes(
        '<!-- prettier-ignore-end -->\n\nStability: stable — follows semantic versioning from 1.0.\n\n# @leyyo/sales\n',
      ),
    );
    const base = jsonOf('workspaces/base');
    const workspace = (folder: string, name: string, source: string, extra: object = {}): void => {
      write(path.join(root, folder, 'package.json'), { ...base, name, ...extra });
      write(path.join(root, folder, 'src/index.ts'), source);
      write(path.join(root, folder, 'README.md'), `# ${name}\n`);
    };
    // A driver of the data source rule, a stable driver, a provider, one doctor cannot tell, an
    // application that carries a keyword.
    workspace('workspaces/pg', '@leyyo/sales-pg', 'export class SalesPgSetup {}\n');
    workspace('workspaces/postgres', '@leyyo/sql-postgres', 'export class SqlPostgresSetup {}\n');
    workspace(
      'workspaces/pino',
      '@leyyo/sales-pino',
      'export class PinoWriterProvider extends LogWriterProvider {}\n',
    );
    workspace('workspaces/extra', '@leyyo/sales-extra', 'export const x = 1;\n');
    workspace('workspaces/testing', '@leyyo/sales-testing', 'export const suite = 1;\n');
    workspace('workspaces/app', '@leyyo/sales-app', 'export const y = 1;\n', {
      private: true,
      keywords: ['leyyo', 'experimental', 'typescript', 'x-bare-app', 'x-mr-child'],
    });
    const plain = ['leyyo', 'typescript', 'x-be-component', 'x-mr-child'];
    for (const folder of ['pg', 'postgres', 'pino', 'extra', 'testing']) {
      const json = jsonOf(`workspaces/${folder}`);
      write(path.join(root, `workspaces/${folder}/package.json`), { ...json, keywords: plain });
    }
    // The base: both keywords, and a README with keyword lines and a wrong stability line.
    write(path.join(root, 'workspaces/base/package.json'), {
      ...base,
      keywords: ['leyyo', 'stable', 'experimental', 'typescript', 'x-be-component', 'x-mr-child'],
    });
    write(
      path.join(root, 'workspaces/base/README.md'),
      '<!-- prettier-ignore-start -->\n<!-- banner:start -->\nart\n<!-- banner:end -->\n<!-- prettier-ignore-end -->\n\n🟩 leyyo\n🟩 experimental\n\n🟦 typescript\n\n🟥 x-be-component\n🟥 x-mr-child\n\nStability: experimental — 0.x, no stability promise yet.\n\n# @leyyo/sales\n\nText.\n',
    );
    const rootJson = jsonOf('');
    write(path.join(root, 'package.json'), {
      ...rootJson,
      workspaces: [
        ...(rootJson['workspaces'] as string[]),
        'workspaces/pg',
        'workspaces/postgres',
        'workspaces/pino',
        'workspaces/extra',
        'workspaces/testing',
        'workspaces/app',
      ],
    });
    const stability = (problems: readonly DoctorProblem[]): string[] =>
      problems
        .filter((p) => p.rule === 'key.1.7')
        .map((p) => `${p.file} ${p.isFixable ? 'fixable' : 'by hand'}`)
        .sort();
    testMatch.same(
      stability(doctor(root).problems),
      [
        'workspaces/app/package.json fixable',
        'workspaces/base/package.json fixable',
        'workspaces/base/README.md fixable',
        'workspaces/extra/package.json by hand',
        'workspaces/pg/package.json fixable',
        'workspaces/pg/README.md fixable',
        'workspaces/pino/package.json fixable',
        'workspaces/pino/README.md fixable',
        'workspaces/postgres/package.json fixable',
        'workspaces/postgres/README.md fixable',
        'workspaces/testing/package.json fixable',
        'workspaces/testing/README.md fixable',
      ].sort(),
    );
    const result = doctor(root, { isFix: true });
    testMatch.same(stability(result.problems), ['workspaces/extra/package.json by hand']);
    const keywordsOf = (folder: string): unknown => jsonOf(`workspaces/${folder}`)['keywords'];
    // A -testing package holds shared suites, never a driver: stable.
    testMatch.same(keywordsOf('testing'), [
      'leyyo',
      'stable',
      // Test tooling runs on Node.js only (key.1.8).
      'node-only',
      'typescript',
      'x-be-component',
      'x-mr-child',
    ]);
    testMatch.same(keywordsOf('pg'), [
      'leyyo',
      'experimental',
      'typescript',
      'x-be-component',
      'x-mr-child',
    ]);
    testMatch.same(keywordsOf('pino'), [
      'leyyo',
      'experimental',
      'typescript',
      'x-be-component',
      'x-mr-child',
    ]);
    testMatch.same(keywordsOf('postgres'), [
      'leyyo',
      'stable',
      'typescript',
      'x-be-component',
      'x-mr-child',
    ]);
    testMatch.same(keywordsOf('base'), [
      'leyyo',
      'stable',
      'typescript',
      'x-be-component',
      'x-mr-child',
    ]);
    testMatch.same(keywordsOf('app'), ['leyyo', 'typescript', 'x-bare-app', 'x-mr-child']);
    // The line goes under the keyword lines, the green keyword line follows the keyword.
    assert.equal(
      readmeOf('workspaces/base'),
      '<!-- prettier-ignore-start -->\n<!-- banner:start -->\nart\n<!-- banner:end -->\n<!-- prettier-ignore-end -->\n\n🟩 leyyo\n🟩 stable\n\n🟦 typescript\n\n🟥 x-be-component\n🟥 x-mr-child\n\nStability: stable — follows semantic versioning from 1.0.\n\n# @leyyo/sales\n\nText.\n',
    );
    assert.ok(
      readmeOf('workspaces/pg').includes(
        'Stability: experimental, no stability promise yet.\n\n# @leyyo/sales-pg\n',
      ),
    );
  });

  test('[cli-t643] the experimental line names no version; the line of before still reads as experimental (cli-547)', () => {
    assert.equal(
      packageStability.lineOf('experimental'),
      'Stability: experimental, no stability promise yet.',
    );
    const dir = testKit.tempFolder({
      'old/README.md':
        '🟩 leyyo\n\nStability: experimental — 0.x, no stability promise yet.\n\n# x\n',
      'new/README.md': '🟩 leyyo\n\nStability: experimental, no stability promise yet.\n\n# x\n',
    }).path;
    testMatch.same(packageStability.readmeOf(path.join(dir, 'old')), ['experimental']);
    testMatch.same(packageStability.readmeOf(path.join(dir, 'new')), ['experimental']);
    // A wrong stability is rewritten with the new line, the old one goes.
    packageStability.writeReadme(path.join(dir, 'old'), 'experimental');
    assert.equal(
      fs.readFileSync(path.join(dir, 'old/README.md'), 'utf8'),
      '🟩 leyyo\n🟩 experimental\n\nStability: experimental, no stability promise yet.\n\n# x\n',
    );
  });

  test('[cli-t684] --fix never changes a single stability keyword; the README line follows it', () => {
    const root = healthy();
    const file = path.join(root, 'workspaces/base/package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    // The base of a leyyo monorepo would be stable; the developer chose experimental.
    const keywords = ['leyyo', 'experimental', 'typescript', 'x-be-component', 'x-mr-child'];
    write(file, { ...json, keywords });
    write(
      path.join(root, 'workspaces/base/README.md'),
      '<!-- prettier-ignore-start -->\n<!-- banner:start -->\nart\n<!-- banner:end -->\n<!-- prettier-ignore-end -->\n\n🟩 leyyo\n\n🟦 typescript\n\n🟥 x-be-component\n🟥 x-mr-child\n\n# @leyyo/sales\n\nText.\n',
    );
    const result = doctor(root, { isFix: true });
    assert.ok(!result.problems.some((p) => p.rule === 'key.1.7'));
    testMatch.same(
      (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)['keywords'],
      keywords,
    );
    assert.equal(
      fs.readFileSync(path.join(root, 'workspaces/base/README.md'), 'utf8'),
      '<!-- prettier-ignore-start -->\n<!-- banner:start -->\nart\n<!-- banner:end -->\n<!-- prettier-ignore-end -->\n\n🟩 leyyo\n🟩 experimental\n\n🟦 typescript\n\n🟥 x-be-component\n🟥 x-mr-child\n\nStability: experimental, no stability promise yet.\n\n# @leyyo/sales\n\nText.\n',
    );
  });

  test('[cli-t629] a README sentence that promises never, always or once names its test id', () => {
    const text = [
      '# @acme/store',
      '',
      'A job runs once across pods. A failed try is tried again (store-t12).',
      'Never edit dist by hand; always run the build.',
      '',
      '- A claimed job is never replaced or moved;',
      '  it finishes (store-t13).',
      '- A cancel never stops a run.',
      '',
      '| Case | never |',
      '| ---- | ----- |',
      '',
      '```ts',
      'never(); // code',
      '```',
      '',
      '<!-- never in a comment -->',
      '',
      'Subscribers start once the connection is back, and `a.never.b` is a key.',
      'Delivery is at least once: a pod that dies runs it again.',
    ].join('\n');
    testMatch.same(
      readmeGuarantees.find(text).map((g) => [g.line, g.sentence]),
      [
        [3, 'A job runs once across pods.'],
        [8, '- A cancel never stops a run.'],
        [19, 'Delivery is at least once: a pod that dies runs it again.'],
      ],
    );
  });

  test('[cli-t679] advice, instructions after ; or :, test runs and definitions are no promises; real promises stay (cli-678)', () => {
    const negatives = [
      'Applications import `s3` from `@acme/bucket-s3/sdk` and never install the SDK themselves.',
      '- `azureFunctions` is the library this package installs; applications take it from here and never install it themselves.',
      'grpc-js is re-exported as `grpcJs`, so applications never install it themselves.',
      'Applications/services take it from here and never install it themselves.',
      'Services read `caller`, never the headers:',
      'Such a class is reported by `leyyo extract` and left out; never edit the generated file by hand.',
      '`download` keeps the lock until the stream ends: always read the stream to its end or destroy it.',
      '- Fix: use `rediss://` and give a private CA as `.native({ tls: { ca } })`, never `rejectUnauthorized: false`.',
      '- Tested with `signedLinkStoreSuite` of `@acme/testing`: the memory store always, MongoDB and Couchbase when their variables are set.',
      'The shared suite runs on the memory entity store always, and on PostgreSQL when its keys are set.',
      'The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.',
      'It is a test package: a dev dependency of tests only, never a dependency of production code, so `npm ci --omit=dev` carries neither it nor Vitest.',
    ];
    for (const sentence of negatives) {
      testMatch.same(readmeGuarantees.find(sentence), [], sentence);
    }
    const positives = [
      'Applications never see a half-written file.',
      'Callers never set a `_` field (`FieldNotWritableError`), views never show it.',
      'The params carry `connection` and the `status`; never the body of the answer.',
      'The driver never retries, so applications never retry it themselves.',
      'All six sit at the root of the host: `/robots.txt`, never `/orders-api/robots.txt`.',
      '- **Answer**: always HTTP 200, with one entry per part.',
      'The store always keeps the last value when the key is set.',
      'A message is never lost; never twice either.',
    ];
    for (const sentence of positives) {
      testMatch.same(
        readmeGuarantees.find(sentence).map((g) => g.sentence),
        [sentence],
        sentence,
      );
    }
  });

  test('[cli-t704] never as a state, a would-never and what another system does are no promises (cli-678)', () => {
    const negatives = [
      'Call `open()` at bootstrap; a store never opened finds its entity store at the first use.',
      'An upload never completed nor aborted keeps its parts.',
      'Two settings close the door to connections that never authenticate.',
      'Without a listener a consumer would never commit its offset.',
      'Node.js ends a process at once on `SIGTERM` when nothing listens to it, so it never cleans up.',
      'JSON Schema has `deprecated` only for a whole schema, never for one of its values.',
      'Requests are signed (SigV4), so the secret key never travels; the messages would.',
    ];
    for (const sentence of negatives) {
      testMatch.same(readmeGuarantees.find(sentence), [], sentence);
    }
    const positives = [
      'A query never runs on after its caller gave up.',
      'The store never keeps a value after its key expired.',
      'A seed never adds a second copy.',
    ];
    for (const sentence of positives) {
      testMatch.same(
        readmeGuarantees.find(sentence).map((g) => g.sentence),
        [sentence],
        sentence,
      );
    }
  });

  test('[cli-t683] imperative advice, Relied on lines, the request-scope rule, once as "as soon as" and at once are no promises', () => {
    const negatives = [
      "Use a Redis that keeps its data, never the cache's Redis.",
      'Keep keys hashed, never in clear, and compare them in constant time.',
      'The index is not made by the driver: run it from a command, never on connect.',
      'Run both from a command, never on connect.',
      '- Relied on: the API serves Singapore and Frankfurt, never the Chinese mainland.',
      'Under the `request` scope, `native` belongs to the request that reads it and is never kept in a field or across requests.',
      'The events are signed only once the webhook signature is enabled.',
      'Up to 100 at once per connection.',
      'Applications import the library from `@acme/x/sdk` (`azureTables`, e.g. for its credentials) and never install it themselves.',
      'Install it once per machine, never per project.',
      'Import the handle where the class is called, never the class.',
      "An area builds on it too; an application uses the area's own `lazy`, never `lazyHost`.",
    ];
    for (const sentence of negatives) {
      testMatch.same(readmeGuarantees.find(sentence), [], sentence);
    }
    const positives = [
      'Runs once per pod, never on every request.',
      'A delivery is handled only once, never twice.',
      'Uses the pool of the connection and never opens one of its own.',
      'The driver, e.g. the Redis one, never keeps a value past its TTL.',
    ];
    for (const sentence of positives) {
      testMatch.same(
        readmeGuarantees.find(sentence).map((g) => g.sentence),
        [sentence],
        sentence,
      );
    }
  });

  test('[cli-t696] never as a frequency, a past event, a condition or a rule of the method is no promise', () => {
    const negatives = [
      'Twenty areas, some every minute, some once a week, some never.',
      'The other eight never.',
      'It waited for the load to fall; it never did.',
      '**Why the week never fell.** The isolated rows end higher.',
      'The command now runs such a run once more and logs it.',
      'A process that never goes idle may keep the memory until it does.',
      'The rows fail the generation, although the rows never run in one process.',
      'The scenarios keep their ids; numbers never change.',
      'An internal workspace, never published.',
      'The process is never idle for the 10 s after which the reducer runs.',
      'Eager against eager, never a lazy row against an eager one.',
    ];
    for (const sentence of negatives) {
      testMatch.same(readmeGuarantees.find(sentence), [], sentence);
    }
    const positives = [
      'The driver, which never retries a write, reports the error.',
      'A loop of the core that never keeps the process alive.',
      'The pool never opens a second connection.',
    ];
    for (const sentence of positives) {
      testMatch.same(
        readmeGuarantees.find(sentence).map((g) => g.sentence),
        [sentence],
        sentence,
      );
    }
  });

  test('[cli-t630] doctor warns once per library README with promises without a test id, and never fails for it', () => {
    const root = healthy();
    const readme = path.join(root, 'workspaces/base/README.md');
    fs.appendFileSync(
      readme,
      '\nA message is never lost. It runs exactly once (sales-t1). It is always kept.\n',
    );
    const lines = fs.readFileSync(readme, 'utf8').split('\n');
    const first =
      lines.indexOf(
        'A message is never lost. It runs exactly once (sales-t1). It is always kept.',
      ) + 1;
    const warnings = doctor(root).problems.filter((p) => p.rule === 'leyyo.cli.guarantees');
    testMatch.same(warnings, [
      {
        rule: 'leyyo.cli.guarantees',
        file: `workspaces/base/README.md:${String(first)}`,
        message: `2 sentences promise what the package never, always or once does without a test id (lines ${String(first)}): name the test that proves each in the sentence, as (<project>-t<n>), or write a known limit into limits.md`,
        isFixable: false,
        isWarning: true,
      },
    ]);
  });
  test('[cli-t695] the README of the monorepo root and of an application are checked too', () => {
    const root = healthy();
    fs.appendFileSync(path.join(root, 'README.md'), '\nA message is never lost.\n');
    const base = path.join(root, 'workspaces/base');
    const json = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    write(path.join(base, 'package.json'), { ...json, keywords: ['typescript', 'x-bare-app'] });
    fs.appendFileSync(path.join(base, 'README.md'), '\nIt always answers.\n');
    const files = doctor(root)
      .problems.filter((p) => p.rule === 'leyyo.cli.guarantees')
      .map((p) => p.file.replace(/:\d+$/, ''));
    testMatch.same(files.sort(), ['README.md', 'workspaces/base/README.md']);
  });

  test('[cli-t680] lists the transport exceptions of the env files, the config files and the code, never failing (common-1660)', () => {
    const root = app();
    doctor(root, { isFix: true });
    write(
      path.join(root, '.env'),
      'ORDERS_DB_INSECURE_REASON=closed network\nTRANSPORT_TRUSTED_HOSTS=*.svc.cluster.local\nTRANSPORT_TRUSTED_REASON="service mesh mTLS (Istio)"\n',
    );
    write(
      path.join(root, '.env.example'),
      'ORDERS_DB_INSECURE_REASON=\nMAIL_INSECURE_REASON=relay\n',
    );
    write(path.join(root, '.env.staging'), '# staging\nLEDGER_INSECURE_REASON=\n');
    write(path.join(root, 'config/production.json'), {
      TRANSPORT_TRUSTED_HOSTS: 'orders.internal',
      'mrp.work-orders': { timeout: 34 },
    });
    write(
      path.join(root, 'src/clients.ts'),
      [
        "export const ledger = { host: 'ledger.internal', insecure: { reason: 'legacy line' } };",
        "export const mail = { host: 'smtp.internal', insecure: { reason: '' } };",
        'export const relay = (options: { insecure?: { reason: string } }) => ({',
        '  insecure: options.insecure,',
        '});',
        'export const none = { insecure: {} };',
        'export const off = { insecure: undefined };',
        'export interface Options {',
        '  insecure: { reason: string };',
        '}',
        '',
      ].join('\n'),
    );
    const result = doctor(root);
    testMatch.same(result.transportExceptions, [
      { file: '.env:1', key: 'ORDERS_DB_INSECURE_REASON', reason: 'closed network' },
      {
        file: '.env:2',
        key: 'TRANSPORT_TRUSTED_HOSTS',
        reason: 'service mesh mTLS (Istio)',
        hosts: '*.svc.cluster.local',
      },
      { file: '.env.example:2', key: 'MAIL_INSECURE_REASON', reason: 'relay' },
      { file: '.env.staging:2', key: 'LEDGER_INSECURE_REASON', reason: '' },
      {
        file: 'config/production.json:2',
        key: 'TRANSPORT_TRUSTED_HOSTS',
        reason: undefined,
        hosts: 'orders.internal',
      },
      { file: 'src/clients.ts:1', key: 'insecure', reason: 'legacy line' },
      { file: 'src/clients.ts:2', key: 'insecure', reason: '' },
      { file: 'src/clients.ts:4', key: 'insecure', reason: undefined },
      { file: 'src/clients.ts:6', key: 'insecure', reason: undefined },
    ]);
    const warnings = result.problems.filter((p) => p.rule === 'leyyo.cli.transport');
    testMatch.same(
      warnings.map((w) => [w.file, w.isWarning, w.isFixable]),
      [
        ['.env.staging:2', true, false],
        ['config/production.json:2', true, false],
        ['src/clients.ts:2', true, false],
        ['src/clients.ts:6', true, false],
      ],
    );
    testMatch.same(
      warnings.map((w) =>
        /^(?:\w+: )?(?:the reason of|TRANSPORT_TRUSTED_HOSTS is set|insecure has no reason)/.test(
          w.message,
        ),
      ),
      [true, true, true, true],
    );
  });

  test('[cli-t681] a trusted reason falls back to the base file, a blank one warns; a project without exceptions lists none', () => {
    const root = app();
    doctor(root, { isFix: true });
    assert.equal(doctor(root).transportExceptions, undefined);
    write(path.join(root, '.env'), 'TRANSPORT_TRUSTED_REASON=service mesh mTLS\n');
    write(path.join(root, '.env.production'), 'TRANSPORT_TRUSTED_HOSTS=*.svc\n');
    write(path.join(root, 'config/default.json'), {
      TRANSPORT_TRUSTED_HOSTS: '*.internal',
      TRANSPORT_TRUSTED_REASON: ' ',
    });
    const result = doctor(root);
    testMatch.same(
      result.transportExceptions?.map((e) => [e.file, e.hosts, e.reason]),
      [
        ['.env.production:1', '*.svc', 'service mesh mTLS'],
        ['config/default.json:2', '*.internal', ' '],
      ],
    );
    testMatch.same(
      result.problems.filter((p) => p.rule === 'leyyo.cli.transport').map((p) => p.file),
      ['config/default.json:2'],
    );
  });

  test('[cli-t682] leyyo doctor prints the transport exceptions as one section and does not fail for them', async () => {
    const root = app();
    doctor(root, { isFix: true });
    write(path.join(root, '.env'), 'ORDERS_DB_INSECURE_REASON=\n');
    write(
      path.join(root, 'src/clients.ts'),
      "export const ledger = { insecure: { reason: 'legacy line' } };\n",
    );
    const lines = logger.$testCapture();
    await cli.one(['doctor'], root, quiet);
    testMatch.like(
      lines.find((l) => l.message === 'transport exceptions'),
      {
        fields: {
          count: 2,
          exceptions: [
            ".env:1 ORDERS_DB_INSECURE_REASON: ''",
            "src/clients.ts:1 insecure: 'legacy line'",
          ],
        },
      },
    );
    testMatch.like(
      lines.find((l) => l.fields?.['rule'] === 'leyyo.cli.transport'),
      { fields: { file: '.env:1', recommendation: true } },
    );
  });
});
