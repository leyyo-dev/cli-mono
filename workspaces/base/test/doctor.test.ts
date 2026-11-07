import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { logger } from '@leyyo/core';
import { cli, doctor, newProject, type Shell } from '@leyyo/cli';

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
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-doctor-'));
  return newProject(parent, 'sales', { shell: quiet, isGitInit: false, core: '^4.1.44' }).dir;
}

describe('[7.1] doctor', () => {
  it('[7.1.1] a project of leyyo new is healthy', () => {
    expect(doctor(healthy())).toEqual({ problems: [], fixed: [] });
  });

  it('[7.1.2] finds broken package.json files, root files and sources', () => {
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
      keywords: ['typescript', 'x-be-component'],
      repository: { type: 'git', url: 'x' },
      scripts: { ...scripts, 'publish:npm': 'npm publish' },
    });
    write(
      path.join(base, 'src/guard.ts'),
      "import { packageGuard } from '@leyyo/core';\npackageGuard.register('@leyyo/sales');\n",
    );
    write(path.join(base, 'src/assets/i18n/en.json'), {});
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\npackage-lock.json\n');
    fs.rmSync(path.join(root, '.nvmrc'));
    fs.chmodSync(path.join(root, '.githooks/pre-commit'), 0o644);
    fs.mkdirSync(path.join(root, 'commands'));
    fs.rmSync(path.join(root, 'README.md'));
    const { problems } = doctor(root);
    expect(problems.map((p) => `${p.rule} ${p.file}`).sort()).toEqual(
      [
        'g:git.3.1 .gitignore',
        'g:git.3.4 .gitignore',
        'cli.3.4 .githooks/pre-commit',
        'g:tol.2.2 .nvmrc',
        'cli.1.1 commands',
        'g:ban.1.1 README.md',
        'g:key.2.2.2 workspaces/base/package.json',
        'g:npm.5.5 workspaces/base/package.json',
        'g:npm.5.1 workspaces/base/package.json',
        'cli.3.2 workspaces/base/package.json',
        'cli.3 workspaces/base/package.json',
        'txt.1.7 workspaces/base/src/guard.ts',
      ].sort(),
    );
    expect(problems.find((p) => p.rule === 'cli.1.1')?.isFixable).toBe(false);
  });

  it('[7.1.3] --fix fixes what it can and leaves the rest', () => {
    const root = healthy();
    const base = path.join(root, 'workspaces/base');
    write(
      path.join(base, 'src/guard.ts'),
      "import { packageGuard } from '@leyyo/core';\npackageGuard.register('@leyyo/sales');\n",
    );
    write(path.join(base, 'src/assets/i18n/en.json'), {});
    fs.rmSync(path.join(base, 'src/assets/.gitkeep'));
    fs.rmSync(path.join(root, '.githooks'), { recursive: true });
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
    fs.mkdirSync(path.join(root, 'commands'));
    const result = doctor(root, { isFix: true });
    expect(result.fixed.map((p) => p.rule).sort()).toEqual(['cli.3.4', 'g:git.3.1', 'txt.1.7']);
    expect(result.problems.map((p) => p.rule)).toEqual(['cli.1.1']);
    expect(fs.readFileSync(path.join(base, 'src/guard.ts'), 'utf8')).toContain(
      "packageGuard.register('@leyyo/sales', import.meta.url)",
    );
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe(
      'node_modules/\n.claude/\n.TODO.md\n/_backup/\ncoverage/\n',
    );
    fs.rmdirSync(path.join(root, 'commands'));
    expect(doctor(root).problems).toEqual([]);
  });

  it('[7.1.4] guards, types and the ESM build of an x-js-component', () => {
    const root = healthy();
    const base = path.join(root, 'workspaces/base');
    fs.writeFileSync(path.join(base, 'src/guard.ts'), '');
    const json = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    write(path.join(base, 'package.json'), {
      ...json,
      keywords: ['typescript', 'x-js-component', 'x-foo', 'x-mr-child'],
    });
    expect(
      doctor(root)
        .problems.map((p) => p.rule)
        .sort(),
    ).toEqual(['g:key.2.5.1', 'one.1.2.1'].sort());
    // Only a CommonJS x-js-component needs the extra ESM build.
    write(path.join(base, 'package.json'), {
      ...json,
      type: 'commonjs',
      keywords: ['typescript', 'x-js-component', 'x-mr-child'],
    });
    expect(
      doctor(root)
        .problems.map((p) => p.rule)
        .sort(),
    ).toEqual(['cli.3.1', 'one.1.2.1']);
    write(path.join(base, 'package.json'), {
      ...json,
      name: '@leyyo/sales-types',
      keywords: ['x-be-component', 'x-mr-child'],
    });
    expect(doctor(root).problems.map((p) => p.rule)).toEqual(['g:key.3.2.1']);
  });

  it('[7.1.5] leyyo doctor fails while problems remain', async () => {
    const root = healthy();
    await cli.one(['doctor'], root, quiet);
    fs.rmSync(path.join(root, '.nvmrc'));
    await expect(cli.one(['doctor'], root, quiet)).rejects.toThrow('1 problems');
    await cli.one(['doctor', '--fix'], root, quiet);
    expect(fs.readFileSync(path.join(root, '.nvmrc'), 'utf8')).toBe('26\n');
  });

  it('[7.1.6] the root keywords, an Angular workspace, the build tool and a single package', () => {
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
    write(ng, { ...base, keywords: ['angular', 'x-ng-component', 'x-mr-child'], scripts: {} });
    const { problems } = doctor(root);
    expect(problems.map((p) => `${p.rule} ${p.file}`).sort()).toEqual(
      ['cli.3.5 package.json', 'g:key.2.4.2 package.json', 'g:key.3.2.1 package.json'].sort(),
    );
    doctor(root, { isFix: true });
    const fixed = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, string>
    >;
    expect(fixed['devDependencies']?.['@leyyo/build']).toMatch(/^\^\d+\.\d+\.\d+/);
    expect(fixed['keywords']).toEqual(['x-monorepo']);

    const single = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-doctor-'));
    write(path.join(single, 'package.json'), {
      name: '@acme/one',
      version: '1.0.0',
      keywords: ['typescript', 'x-be-component'],
      license: 'ISC',
      author: { name: 'x' },
    });
    const rules = doctor(single).problems.map((p) => p.rule);
    expect(rules).toContain('cli.3.4');
    expect(rules).toContain('cli.3.5');
    expect(rules).toContain('cli.3');
  });

  it('[7.1.7] a literal or an enum without a registration (lit.1.1, lit.1.5)', () => {
    const root = healthy();
    const src = path.join(root, 'workspaces/base/src');
    write(
      path.join(src, 'order-status.ts'),
      [
        '// samet-define:literal',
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
    expect(rules).toContain('lit.1.1 workspaces/base/src/order-status.ts');
    expect(rules).toContain('lit.1.5 workspaces/base/src/payment-method.ts');
    expect(rules.some((r) => r.includes('gen/wire.ts'))).toBe(false);
    write(
      path.join(src, 'literals.ts'),
      "import { defineLiteral } from '@leyyo/core';\nimport { OrderStatusItems } from './order-status.ts';\n\ndefineLiteral(OrderStatusItems, 'leyyo.sales.OrderStatus');\n",
    );
    write(
      path.join(src, 'payment-method.ts'),
      "import { defineEnum } from '@leyyo/core';\n\nexport enum PaymentMethod {\n  CreditCard = 'credit-card',\n}\ndefineEnum(PaymentMethod, 'leyyo.sales.PaymentMethod');\n",
    );
    const after = doctor(root).problems.map((p) => p.rule);
    expect(after).not.toContain('lit.1.1');
    expect(after).not.toContain('lit.1.5');
  });
});
