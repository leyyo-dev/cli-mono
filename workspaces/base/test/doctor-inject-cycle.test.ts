import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { MANIFEST_FILE, manifestSummaries, readManifest, SUMMARY_FILE } from '@leyyo/cli-manifest';
import { doctor, newProject, type Shell } from '@leyyo/cli';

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

/** A fresh project of `leyyo new` and its base package. */
function healthy(): string {
  const parent = testKit.tempFolder({}).path;
  const root = newProject(parent, 'sales', {
    shell: quiet,
    isMono: true,
    scope: '@leyyo',
    github: 'leyyo-dev',
    isGitInit: false,
    core: '^4.1.44',
  }).dir;
  return root;
}

/** A service in `src/<file>.ts` that injects `other` from `from`, eagerly or through lazyRef. */
function service(name: string, other: string, from: string, isLazy: boolean): string {
  const ref = isLazy ? `lazyRef(() => ${other})` : other;
  return [
    `import { Inject, Injectable${isLazy ? ', lazyRef' : ''} } from '@leyyo/core';`,
    `import { ${other} } from '${from}';`,
    '',
    '@Injectable()',
    `export class ${name} {`,
    `  @Inject(${ref}) accessor other!: ${other};`,
    '}',
    '',
  ].join('\n');
}

describe('doctor on @Inject in an import cycle (common-1715)', { timeout: 30_000 }, () => {
  test('[cli-t736] warns about each eager @Inject whose module imports its file back, rings too; lazyRef and import type are quiet', () => {
    const root = healthy();
    const src = path.join(root, 'workspaces/base/src');
    const write = (file: string, text: string): void => {
      fs.writeFileSync(path.join(src, file), text);
    };
    // Two files that import each other, one side lazy.
    write('orders.ts', service('Orders', 'Payments', './payments.ts', false));
    write('payments.ts', service('Payments', 'Orders', './orders.ts', true));
    // A ring of three.
    write('ring-a.ts', service('RingA', 'RingB', './ring-b.ts', false));
    write('ring-b.ts', service('RingB', 'RingC', './ring-c.ts', false));
    write('ring-c.ts', service('RingC', 'RingA', './ring-a.ts', false));
    // A cycle of types only loads nothing.
    write(
      'audit.ts',
      [
        "import { Inject, Injectable } from '@leyyo/core';",
        "import { Clock } from './clock.ts';",
        '',
        '@Injectable()',
        'export class Audit {',
        '  @Inject(Clock) accessor clock!: Clock;',
        '}',
        '',
      ].join('\n'),
    );
    write(
      'clock.ts',
      [
        "import type { Audit } from './audit.ts';",
        '',
        'export class Clock {',
        '  audit: Audit | undefined;',
        '}',
        '',
      ].join('\n'),
    );
    const found = doctor(root).problems.filter((p) => p.rule === 'leyyo.cli.inject-cycle');
    testMatch.same(found.map((p) => p.file).sort(), [
      'workspaces/base/src/orders.ts:6',
      'workspaces/base/src/ring-a.ts:6',
      'workspaces/base/src/ring-b.ts:6',
      'workspaces/base/src/ring-c.ts:6',
    ]);
    assert.ok(found.every((p) => p.isWarning === true && !p.isFixable));
    const orders = found.find((p) => p.file.endsWith('orders.ts:6'));
    assert.match(orders?.message ?? '', /src\/orders\.ts -> src\/payments\.ts -> src\/orders\.ts/);
    assert.match(orders?.message ?? '', /@Inject\(lazyRef\(\(\) => Payments\)\)/);
  });
});

describe(
  'doctor on the access line of leyyo generate controller (cli-720)',
  { timeout: 30_000 },
  () => {
    test('[cli-t755] warns about the line once the file imports @leyyo/security; --fix removes it, a file without it is quiet', () => {
      const root = healthy();
      const src = path.join(root, 'workspaces/base/src');
      const line = '// TODO(leyyo): say who may call these routes: @Public() or a security rule';
      const controller = (name: string, isPublic: boolean): string =>
        [
          ...(isPublic ? ["import { Public } from '@leyyo/security';"] : []),
          "import { Controller } from '@leyyo/server';",
          '',
          line,
          `@Controller({ path: '/${name}' })`,
          ...(isPublic ? ['@Public()'] : []),
          `export class ${name}Controller {}`,
          '',
        ].join('\n');
      fs.writeFileSync(path.join(src, 'health.controller.ts'), controller('health', true));
      fs.writeFileSync(path.join(src, 'orders.controller.ts'), controller('orders', false));
      const found = doctor(root).problems.filter((p) => p.rule === 'leyyo.cli.access-todo');
      testMatch.like(found, [
        { file: 'workspaces/base/src/health.controller.ts', isWarning: true, isFixable: true },
      ]);
      doctor(root, { isFix: true });
      const fixed = fs.readFileSync(path.join(src, 'health.controller.ts'), 'utf8');
      assert.equal(fixed.includes(line), false);
      assert.ok(fixed.includes('@Public()'));
      // The other one has not said it yet: its line stays.
      assert.ok(fs.readFileSync(path.join(src, 'orders.controller.ts'), 'utf8').includes(line));
    });

    test('[cli-t954] a built manifest without its summary, or with one that differs, is a problem whose fix is the build; a package that is not built has none', () => {
      const root = healthy();
      const dir = path.join(root, 'workspaces/base');
      const ofSummary = (): string[] =>
        doctor(root)
          .problems.filter((p) => p.file.endsWith('leyyo.summary.json'))
          .map((p) => `${p.rule} ${p.file}: ${p.message}`);
      testMatch.same(ofSummary(), []);
      const manifest = readManifest(dir);
      fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(dir, MANIFEST_FILE), JSON.stringify(manifest));
      const file = path.join('workspaces/base', SUMMARY_FILE);
      testMatch.same(ofSummary(), [
        `cli.3.5 ${file}: ${SUMMARY_FILE} is missing beside ${MANIFEST_FILE}; run npm run build`,
      ]);
      manifestSummaries.write(dir, { ...manifest, package: { name: 'other', version: '0.0.1' } });
      testMatch.same(ofSummary(), [
        `cli.3.5 ${file}: ${SUMMARY_FILE} differs from ${MANIFEST_FILE}; run npm run build`,
      ]);
      manifestSummaries.write(dir, manifest);
      testMatch.same(ofSummary(), []);
    });
  },
);
