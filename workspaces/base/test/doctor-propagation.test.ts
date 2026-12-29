import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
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

/** A fresh project of `leyyo new`. */
function healthy(): string {
  const parent = testKit.tempFolder({}).path;
  return newProject(parent, 'sales', {
    shell: quiet,
    isMono: true,
    scope: '@leyyo',
    github: 'leyyo-dev',
    isGitInit: false,
    core: '^4.1.44',
  }).dir;
}

describe('doctor on context fields (cli-727)', { timeout: 30_000 }, () => {
  test('[cli-t735] warns on a propagated field without a bound, on pii with propagate and past PROPAGATION_MAX_BYTES', () => {
    const root = healthy();
    const base = path.join(root, 'workspaces/base');
    fs.writeFileSync(
      path.join(base, 'src/sales.ctx.ts'),
      [
        "import { defineAslRules } from '@leyyo/core';",
        "import { FQN } from './leyyo/namespace.ts';",
        '',
        "export const salesCtx = defineAslRules<{ tenant: string; email: string; locale: string }>(FQN.of('Ctx'), {",
        "  tenant: { type: 'leyyo.core.PlainText', propagate: true },",
        "  email: { type: 'leyyo.core.PlainText', pii: true, propagate: true, maxLength: 64 },",
        "  locale: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 35 },",
        '});',
        '',
      ].join('\n'),
    );
    const warnings = (): string[] =>
      doctor(root)
        .problems.filter((p) => p.rule.startsWith('leyyo.core.'))
        .map((p) => `${p.rule} ${p.file} ${String(p.isWarning)}`);
    testMatch.same(warnings(), [
      'leyyo.core.propagation.unbounded workspaces/base/src/sales.ctx.ts true',
      'leyyo.core.asl.propagate-pii workspaces/base/src/sales.ctx.ts true',
    ]);
    fs.writeFileSync(path.join(base, '.env'), 'PROPAGATION_MAX_BYTES=100\n');
    assert.ok(
      warnings().includes(
        'leyyo.core.propagation.over-budget workspaces/base/src/sales.ctx.ts true',
      ),
    );
  });

  test('[cli-t737] warns on a call log level rule over a field that is not propagated or is a secret', () => {
    const root = healthy();
    const base = path.join(root, 'workspaces/base');
    fs.writeFileSync(
      path.join(base, 'src/sales.ctx.ts'),
      [
        "import { defineAslRules } from '@leyyo/core';",
        "import { FQN } from './leyyo/namespace.ts';",
        '',
        "export const salesCtx = defineAslRules<{ tenant: string; shop: string; apiKey: string }>(FQN.of('Ctx'), {",
        "  tenant: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 36 },",
        "  shop: { type: 'leyyo.core.PlainText' },",
        "  apiKey: { type: 'leyyo.core.PlainText', secret: true },",
        '});',
        '',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(base, 'src/levels.ts'),
      [
        'declare const logLevels: { setCallLevels(rules: unknown[]): unknown };',
        "logLevels.setCallLevels([{ when: { 'apiKey': 'k', tenant: '1' }, level: 'debug', ttlMs: 1000 }]);",
        '',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(base, '.env'), 'LOG_LEVELS_CALL=shop.id:7,tenant:42=debug@0.1\n');
    const warnings = doctor(root)
      .problems.filter((p) => p.rule.startsWith('leyyo.log.'))
      .map((p) => `${p.rule} ${p.file} ${String(p.isWarning)}`);
    testMatch.same(warnings.sort(), [
      'leyyo.log.call-rule-local workspaces/base/.env true',
      'leyyo.log.call-rule-secret workspaces/base/src/levels.ts true',
    ]);
  });

  test('[cli-t743] warns on a text variation over a field that is not propagated', () => {
    const root = healthy();
    const base = path.join(root, 'workspaces/base');
    fs.writeFileSync(
      path.join(base, 'src/sales.ctx.ts'),
      [
        "import { defineAslRules } from '@leyyo/core';",
        "import { FQN } from './leyyo/namespace.ts';",
        '',
        "export const salesCtx = defineAslRules<{ tenant: string; client: { device: string } }>(FQN.of('Ctx'), {",
        "  tenant: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 36 },",
        "  client: { type: 'leyyo.core.PlainText' },",
        '});',
        '',
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(base, 'src/texts.ts'),
      [
        'declare const i18nClient: { configure(options: unknown): void };',
        "i18nClient.configure({ variations: { tenant: 'tenant', device: 'client.device', region: 'nowhere' } });",
        '',
      ].join('\n'),
    );
    const warnings = doctor(root)
      .problems.filter((p) => p.rule.startsWith('leyyo.i18n.'))
      .map((p) => `${p.rule} ${p.file} ${String(p.isWarning)} ${p.message.split(',')[0] ?? ''}`);
    testMatch.same(warnings, [
      'leyyo.i18n.variation-local workspaces/base/src/texts.ts true a text variation reads client',
    ]);
  });
});
