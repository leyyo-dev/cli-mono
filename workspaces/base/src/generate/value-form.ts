import { DeveloperError } from '@leyyo/core';
import type { KindInput } from './kind.ts';

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** What a value of another form is made of: safe inside a quoted text, without a comma. */
const OTHER = /^[A-Za-z0-9](?:[A-Za-z0-9_.:/ -]*[A-Za-z0-9])?$/;

/**
 * The form of the values of a literal or an enum: kebab-case is what leyyo prefers, another form
 * takes a reason (`--reason`), written as a comment above the declaration (leyyo `lit.2.3`).
 */
export interface ValueForm {
  /**
   * The comment lines above the declaration: none for kebab-case values, else
   * `// leyyo-define:value-form -- <reason>`.
   * @throws {DeveloperError} `leyyo.cli.generate.invalid-value`: values of another form without a
   * reason, or with characters no value may have.
   */
  comment(input: KindInput, values: readonly string[], command: string): readonly string[];
}

class ValueFormImpl implements ValueForm {
  comment(input: KindInput, values: readonly string[], command: string): readonly string[] {
    const others = values.filter((v) => !KEBAB.test(v));
    if (others.length === 0) {
      return [];
    }
    const wrong = others.filter((v) => !OTHER.test(v));
    if (wrong.length > 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-value',
        `Values may not have these characters: ${wrong.join(', ')}`,
        {
          values: wrong,
          hint: 'A value starts and ends with a letter or a digit; between them also - _ . : / and a space.',
          fix: 'Write them in lowercase words joined by dashes: --values in-progress,on-hold.',
        },
      );
    }
    // One line, so the text stays inside the comment.
    const reason = (input.options['reason'] ?? '').replace(/\s+/g, ' ').trim();
    // A bare `--reason` is read as `true`: no reason either.
    if (reason === '' || reason === 'true') {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-value',
        `Values are kebab-case, or have a reason for another form: ${others.join(', ')}`,
        {
          values: others,
          hint: 'Leyyo prefers kebab-case values; another form is fine with a reason, kept as a comment above the values (leyyo lit.2.3).',
          fix: `Say why: ${command} --values ${values.join(',')} --reason 'the codes of the bank'. Or write them in kebab-case: --values in-progress,on-hold.`,
        },
      );
    }
    return [`// leyyo-define:value-form -- ${reason}`];
  }
}

/** The form of the values of a literal or an enum. */
export const valueForm: ValueForm = new ValueFormImpl();
