import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { doctor, newProject, type DoctorProblem, type Shell } from '@leyyo/cli';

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

describe('doctor on the fields of a package', { timeout: 30_000 }, () => {
  test('[cli-t803] warns of a validator the type applies and removes it with --fix; offers a class for @Infer', () => {
    const root = newProject(testKit.tempFolder({}).path, 'sales', {
      shell: quiet,
      scope: '@leyyo',
      github: 'leyyo-dev',
      isGitInit: false,
      core: '^4.1.44',
    }).dir;
    const file = path.join(root, 'src', 'contact.ts');
    fs.writeFileSync(
      file,
      [
        "import { Dto, Email as IsEmail, Field, Fqn, Infer } from '@leyyo/core';",
        "import type { Format } from '@leyyo/rule-types';",
        "import { FQN } from './leyyo/namespace.ts';",
        '',
        "type Email = Format<'leyyo.core.Email'>;",
        '',
        '@Infer()',
        "@Fqn(FQN.of('Contact'))",
        'export class Contact {',
        '  @IsEmail() mail!: Email;',
        '}',
        '',
        '@Dto()',
        "@Fqn(FQN.of('Person'))",
        'export class Person {',
        "  @Field('string') name!: string;",
        '}',
        '',
      ].join('\n'),
    );
    const ofFields = (found: readonly DoctorProblem[]): DoctorProblem[] =>
      found.filter((p) => p.rule === 'leyyo.cli.fill' || p.rule === 'leyyo.cli.infer');
    const found = ofFields(doctor(root).problems);
    testMatch.like(found, [
      {
        rule: 'leyyo.cli.fill',
        file: 'src/contact.ts:10',
        message:
          'Contact.mail: @IsEmail(): the type Email already applies it; leyyo doctor --fix removes it',
        isFixable: true,
        isWarning: true,
      },
      { rule: 'leyyo.cli.infer', file: 'src/contact.ts:13', isFixable: false, isWarning: true },
    ]);
    const fixed = doctor(root, { isFix: true });
    testMatch.same(
      ofFields(fixed.fixed).map((p) => p.file),
      ['src/contact.ts:10'],
    );
    assert.ok(fs.readFileSync(file, 'utf8').includes('  mail!: Email;'));
    testMatch.same(
      ofFields(doctor(root).problems).map((p) => p.rule),
      ['leyyo.cli.infer'],
    );
  });
});
