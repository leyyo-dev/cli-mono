import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Linter, RuleTester } from 'eslint';
import parser from '@typescript-eslint/parser';
import leyyo from '@leyyo/cli-eslint';

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});
const rule = leyyo.rules?.['decorator-own-line'];

describe('leyyo/decorator-own-line', () => {
  test('[cli-t674] ships with the plugin; a project turns it on, the recommended config does not', () => {
    assert.ok(rule !== undefined);
    assert.equal(rule.meta?.fixable, 'whitespace');
    const rules = leyyo.configs.recommended.flatMap((c) => Object.keys(c.rules ?? {}));
    assert.ok(!rules.includes('leyyo/decorator-own-line'));
    const linter = new Linter({ configType: 'flat' });
    const fixed = linter.verifyAndFix(
      'class A {\n    @Field() @Port() port = 3000;\n}\n',
      [
        { files: ['**/*.ts'], languageOptions: { parser } },
        ...leyyo.configs.recommended,
        { rules: { 'leyyo/decorator-own-line': 'error' } },
      ],
      'src/a.ts',
    );
    assert.equal(fixed.output, 'class A {\n    @Field()\n    @Port()\n    port = 3000;\n}\n');
    assert.deepEqual(
      fixed.messages.filter((m) => m.ruleId === 'leyyo/decorator-own-line'),
      [],
    );
  });

  if (rule !== undefined) {
    tester.run('leyyo/decorator-own-line', rule, {
      valid: [
        'class A {\n  @Field()\n  name!: string;\n}',
        // Several decorators, each on its own line; a class decorator above `export class`.
        "@Injectable()\n@Fqn(FQN)\nexport class A {\n  @Get('/x')\n  @Public()\n  x(): void {}\n}",
        // A decorator over several lines: the member only starts on a new line after it.
        "class A {\n  @Field({\n    type: 'text',\n  })\n  name!: string;\n}",
        // Accessors, getters, static and abstract members.
        'class A {\n  @Inject(B)\n  private accessor b!: B;\n  @Cached()\n  get c(): number { return 1; }\n}',
        'abstract class A {\n  @Field()\n  abstract name: string;\n}',
        // Parameter decorators stay inline.
        'class A {\n  constructor(@Inject(X) private readonly x: X) {}\n  find(@Body() body: B, @Param() id: string): void {}\n}',
        // No decorators at all.
        'class A {\n  name = 1;\n}',
      ],
      invalid: [
        {
          // A single decorator.
          code: 'class A {\n  @Field() name!: string;\n}',
          output: 'class A {\n  @Field()\n  name!: string;\n}',
          errors: [
            {
              message: 'put the decorator @Field on its own line, above what it decorates',
              line: 2,
              column: 3,
            },
          ],
        },
        {
          // Several decorators on one line: each goes on its own, at the member's indentation.
          code: "class A {\n    @Field('leyyo.core.Integer') @Port() @Alias('PORT') port = 3000;\n}",
          output:
            "class A {\n    @Field('leyyo.core.Integer')\n    @Port()\n    @Alias('PORT')\n    port = 3000;\n}",
          errors: [{ messageId: 'ownLine' }],
        },
        {
          // Two on one line above the member: only the line between them breaks.
          code: 'class A {\n  @Path() @Field()\n  id!: string;\n}',
          output: 'class A {\n  @Path()\n  @Field()\n  id!: string;\n}',
          errors: [{ messageId: 'ownLine', data: { name: '@Path' } }],
        },
        {
          // A decorator over several lines followed by the member on its last line.
          code: "class A {\n  @Field({\n    type: 'text',\n  }) name!: string;\n}",
          output: "class A {\n  @Field({\n    type: 'text',\n  })\n  name!: string;\n}",
          errors: [{ messageId: 'ownLine' }],
        },
        {
          // Methods, accessors and modifiers.
          code: "class A {\n  @Get('/x') async x(): Promise<void> {}\n  @Inject(B) private accessor b!: B;\n  @Cached() get c(): number { return 1; }\n  @Rule() static s(): void {}\n}",
          output:
            "class A {\n  @Get('/x')\n  async x(): Promise<void> {}\n  @Inject(B)\n  private accessor b!: B;\n  @Cached()\n  get c(): number { return 1; }\n  @Rule()\n  static s(): void {}\n}",
          errors: [
            { messageId: 'ownLine', line: 2 },
            { messageId: 'ownLine', line: 3 },
            { messageId: 'ownLine', line: 4 },
            { messageId: 'ownLine', line: 5 },
          ],
        },
        {
          // Classes: before `export` and before `class`.
          code: '@Injectable() export class A {}\n@Dto() class B {}',
          output: '@Injectable()\nexport class A {}\n@Dto()\nclass B {}',
          errors: [{ messageId: 'ownLine' }, { messageId: 'ownLine' }],
        },
        {
          // An abstract member; a parameter decorator of the same class is left alone.
          code: 'abstract class A {\n  @Field() abstract name: string;\n  find(@Body() b: B): void {}\n}',
          output:
            'abstract class A {\n  @Field()\n  abstract name: string;\n  find(@Body() b: B): void {}\n}',
          errors: [{ messageId: 'ownLine' }],
        },
        {
          // A comment after the decorator moves down with the member.
          code: 'class A {\n  @Field() /* the name */ name!: string;\n}',
          output: 'class A {\n  @Field()\n  /* the name */ name!: string;\n}',
          errors: [{ messageId: 'ownLine' }],
        },
      ],
    });
  }
});
