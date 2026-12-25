import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { RuleTester } from 'eslint';
import parser from '@typescript-eslint/parser';
import leyyo from '@leyyo/cli-eslint';

RuleTester.describe = describe;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});
const valueForm = leyyo.rules?.['value-form'];
const FORM = '// leyyo-define:value-form';

/** A literal as the generator writes it, with `above` before the marker and `doc` in its JSDoc. */
const literal = (values: string, above = '', doc = 'State.'): string =>
  `${above}// leyyo-define:literal
const ITEMS = [${values}] as const;
/** ${doc} */
export type State = (typeof ITEMS)[number];
/** Every value of \`State\`. */
export const StateItems: readonly [State, ...State[]] = ITEMS;
`;

describe('leyyo/value-form', () => {
  test('[cli-t1045] the rule is a warning of the recommended config', () => {
    const [config] = leyyo.configs.recommended;
    assert.equal(config?.rules?.['leyyo/value-form'], 'warn');
  });

  if (valueForm !== undefined) {
    tester.run('leyyo/value-form', valueForm, {
      valid: [
        literal("'draft', 'in-progress', 'v2'"),
        literal("'P1', 'in_review'", `${FORM} -- the codes of the ticket system\n`),
        literal("'TRY', 'USD'", '', 'A currency.\n * @see ISO 4217\n'),
        // No marker: a list, not a literal.
        "export const LETTERS = ['A', 'B'] as const;",
        // A spread and a value that is no string are not judged.
        "// leyyo-define:literal\nexport const NameItems = [...OTHERS, 'a'] as const;",
        "export enum Kind { CreditCard = 'credit-card' }",
        'export enum Level { Low, High }',
        `${FORM} -- the codes of the bank\n/** Kind. */\nexport enum Kind { Card = 'CC' }`,
        "/**\n * Kind.\n * @see ISO 4217\n */\nexport enum Kind { Lira = 'TRY' }",
      ],
      invalid: [
        {
          code: literal("'draft', 'P1', 'in_review', 'C', 'D'"),
          errors: [
            {
              message:
                "'P1', 'in_review', 'C' and 1 more of State: values are kebab-case, or have a reason above them: // leyyo-define:value-form -- <reason> (@see in the JSDoc for the form of a standard)",
              line: 2,
            },
          ],
        },
        // The reason is missing.
        {
          code: literal("'P1'", `${FORM}\n`),
          errors: [{ messageId: 'noReason', line: 1 }],
        },
        { code: literal("'P1'", `${FORM} --\n`), errors: [{ messageId: 'noReason' }] },
        // A reason covers its own declaration; so does a @see.
        {
          code: `${literal("'P1'", `${FORM} -- why\n`)}// leyyo-define:literal\nexport const RankItems = ['R1'] as const;`,
          errors: [{ messageId: 'form', data: { name: 'RankItems', values: "'R1'" } }],
        },
        {
          code: `// leyyo-define:literal\nexport const RankItems = ['R1'] as const;\n/** @see ISO 4217 */\nexport const other = 1;`,
          errors: [{ messageId: 'form' }],
        },
        {
          code: "export enum Kind { Card = 'CREDIT_CARD', Cash = 'cash' }",
          errors: [{ messageId: 'form', data: { name: 'Kind', values: "'CREDIT_CARD'" } }],
        },
      ].map((c) => ({
        ...c,
        errors: c.errors.map((e) => ('data' in e ? { messageId: e.messageId, data: e.data } : e)),
      })),
    });
  }
});
