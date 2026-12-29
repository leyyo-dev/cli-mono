import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, test } from 'vitest';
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

let root = '';
const written: string[] = [];

beforeAll(() => {
  const parent = testKit.tempFolder({}).path;
  root = newProject(parent, 'sales', {
    shell: quiet,
    scope: '@leyyo',
    github: 'leyyo-dev',
    isGitInit: false,
    core: '^4.1.44',
  }).dir;
});

/** Writes `files` into `src`, runs the doctor and answers its member-only hints, `file name`. */
function hintsOf(files: Readonly<Record<string, string>>) {
  const src = path.join(root, 'src');
  for (const file of written.splice(0)) {
    fs.rmSync(path.join(src, file), { force: true });
  }
  for (const [file, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(src, file), text);
    written.push(file);
  }
  return doctor(root).problems.filter((p) => p.rule === 'leyyo.cli.member-only-class');
}

describe(
  'doctor on classes with leyyo decorators on their members only',
  { timeout: 30_000 },
  () => {
    test('[cli-t771] hints at a DTO of @Field members and a plain class with a @Deprecated method', () => {
      testMatch.same(hintsOf({}), []);
      const found = hintsOf({
        'order.input.ts': [
          "import { Field } from '@leyyo/core';",
          '',
          'export class OrderInput {',
          "  @Field('string') note!: string;",
          '}',
          '',
        ].join('\n'),
        'pricing.ts': [
          "import { Deprecated } from '@leyyo/core';",
          '',
          'export class Pricing {',
          '  @Deprecated()',
          '  total(): number {',
          '    return 1;',
          '  }',
          '}',
          '',
        ].join('\n'),
      });
      testMatch.same(found.map((p) => p.file).sort(), ['src/order.input.ts:3', 'src/pricing.ts:3']);
      assert.ok(found.every((p) => p.isWarning === true && !p.isFixable));
      assert.match(
        found.find((p) => p.file.startsWith('src/order'))?.message ?? '',
        /^OrderInput .*not checked at start.*add @Fqn\(FQN\)/,
      );
    });

    test('[cli-t772] no hint for a class decorator, a leyyo decorator on a static member or no leyyo decorator', () => {
      const found = hintsOf({
        'linked.ts': [
          "import { Deprecated, Dto, Field, Fqn } from '@leyyo/core';",
          "import { FQN } from './leyyo/namespace.ts';",
          '',
          '@Dto()',
          'export class OrderDto {',
          "  @Field('string') note!: string;",
          '}',
          '',
          '@Fqn(FQN)',
          'export class Pricing {',
          '  @Deprecated() total(): number {',
          '    return 1;',
          '  }',
          '}',
          '',
          'export class Tariffs {',
          '  @Deprecated() static old(): number {',
          '    return 0;',
          '  }',
          '',
          '  @Deprecated() total(): number {',
          '    return 1;',
          '  }',
          '}',
          '',
          'export class Plain {',
          '  note = 1;',
          '}',
          '',
        ].join('\n'),
      });
      testMatch.same(found, []);
    });

    test('[cli-t773] only decorators imported from @leyyo packages count: aliases and namespaces do, a local, foreign or type import does not', () => {
      const found = hintsOf({
        'local.ts': [
          "import { Output } from '@leyyo/core';",
          '',
          'function Field(_value: unknown, _context: ClassFieldDecoratorContext): void {}',
          '',
          'export class Local {',
          '  @Field note!: string;',
          '  @other.Output() total!: number;',
          '}',
          '',
        ].join('\n'),
        // The same name from another package (with a leyyo import beside it) is not leyyo's.
        'foreign.ts': [
          "import { Output } from '@leyyo/core';",
          "import { Field } from 'class-validator';",
          '',
          'export class Foreign {',
          '  @Field() note!: string;',
          '}',
          '',
          'export const output = Output;',
          '',
        ].join('\n'),
        // Read by name only, a type import would count; it loads nothing.
        'typed.ts': [
          "import type { Field } from '@leyyo/core';",
          "import { type Deprecated } from '@leyyo/core';",
          '',
          'export class Typed {',
          '  @Field note!: string;',
          '  @Deprecated total!: number;',
          '}',
          '',
        ].join('\n'),
        'aliased.ts': [
          "import { Field as F } from '@leyyo/core';",
          "import * as rule from '@leyyo/rule';",
          '',
          'export class Aliased {',
          "  @F('string') note!: string;",
          '}',
          '',
          'export class Spaced {',
          '  @rule.MaxLength(5) note!: string;',
          '}',
          '',
        ].join('\n'),
      });
      testMatch.same(found.map((p) => p.file).sort(), ['src/aliased.ts:4', 'src/aliased.ts:8']);
    });
  },
);
