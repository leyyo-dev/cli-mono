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
const rule = leyyo.rules?.['in-event-field'];
const HEAD =
  "import { Pii, Secret } from '@leyyo/core';\nimport { Encrypted, InEvent, InEvent as Carried } from '@leyyo/entity';\n";
const message = (field: string, marks: string): string =>
  `${field} is ${marks} and goes in the lifecycle events in clear with @InEvent: remove @InEvent, its name still goes in \`fields\``;

describe('leyyo/in-event-field', () => {
  test('[cli-t1003] ships with the plugin', () => {
    assert.ok(rule !== undefined);
  });

  if (rule !== undefined) {
    tester.run('[cli-t1002] an @InEvent field is never @Pii, @Secret or @Encrypted', rule, {
      valid: [
        `${HEAD}class A { @InEvent() status = ''; @Pii() email = ''; @Encrypted() iban = ''; }`,
        // Marks of the same name from elsewhere are not the area's.
        "import { InEvent } from '@acme/events';\nimport { Pii } from '@leyyo/core';\nclass A { @Pii() @InEvent() email = ''; }",
        `import { Pii } from '@acme/privacy';\nimport { InEvent } from '@leyyo/entity';\nclass A { @Pii() @InEvent() email = ''; }`,
      ],
      invalid: [
        {
          code: `${HEAD}class A { @Pii() @InEvent() email = ''; @Encrypted() @Carried() iban = ''; }`,
          errors: [
            { message: message('email', '@Pii') },
            { message: message('iban', '@Encrypted') },
          ],
        },
        {
          code: `${HEAD}class A { @InEvent() @Pii({ mask: 'x' }) @Secret() token = ''; }`,
          errors: [{ message: message('token', '@Pii, @Secret') }],
        },
      ],
    });
  }
});
