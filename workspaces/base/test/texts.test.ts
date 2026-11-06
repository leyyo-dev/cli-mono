import { describe, expect, it } from 'vitest';
import { CliCommandError } from '@leyyo/cli';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[9.1] en texts', () => {
  it('[9.1.1] every error class has a text', () => {
    const errors = texts['leyyo.cli.error'] ?? {};
    for (const cls of [CliCommandError]) {
      expect(errors[cls.name], cls.name).toBeTypeOf('string');
    }
  });
});
