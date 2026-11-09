import { DeveloperError } from '@leyyo/core';

/** A field of `--fields` or a param of `--params`: `title:text?`, `limit:integer=20`. */
export interface FieldSpec {
  readonly name: string;
  /** The type expression of `@Field` (`text`, `integer`, `T[]`...). */
  readonly type: string;
  /** Its TypeScript type (`string`, `number`, `unknown`...). */
  readonly tsType: string;
  readonly isOptional: boolean;
  /** The initializer, as TypeScript (`20`, `'en'`); `undefined` without a default. */
  readonly initializer: string | undefined;
}

const TS_TYPES: Readonly<Record<string, string>> = {
  text: 'string',
  integer: 'number',
  number: 'number',
  boolean: 'boolean',
  unknown: 'unknown',
};

const SAMPLES: Readonly<Record<string, string>> = {
  string: `'x'`,
  number: '1',
  boolean: 'true',
};

const SPEC = /^([a-z][A-Za-z0-9]*)(?::([^?=]+))?(\?)?(?:=(.*))?$/;

/** The TypeScript type of a type expression: `text` → `string`, `T[]` → `T[]` for a generic. */
function tsTypeOf(type: string, generics: readonly string[]): string {
  const list = /^(.+)\[\]$/.exec(type)?.[1];
  if (list !== undefined) {
    return `${tsTypeOf(list, generics)}[]`;
  }
  return TS_TYPES[type] ?? (generics.includes(type) ? type : 'unknown');
}

/**
 * Reads `name:type?=default,...`; the type is `text` when left out.
 * @throws {DeveloperError} `leyyo.cli.generate.invalid-field` for a malformed entry.
 */
export function parseFields(
  value: string | undefined,
  generics: readonly string[] = [],
): FieldSpec[] {
  if (value === undefined || value.trim() === '') {
    return [];
  }
  return value.split(',').map((entry) => {
    const match = SPEC.exec(entry.trim());
    if (match === null) {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-field',
        `Expected name:type, name:type? or name:type=default, got "${entry}"`,
        {
          entry,
          hint: 'A field entry is a camelCase name, an optional :type (text when left out), ? for optional and =default.',
          fix: 'Write entries like title, title:text?, limit:integer=20, separated by commas: --fields title,limit:integer=20.',
        },
      );
    }
    const [, name = '', type = 'text', optional, initial] = match;
    const tsType = tsTypeOf(type, generics);
    const initializer =
      initial === undefined ? undefined : tsType === 'string' ? `'${initial}'` : initial;
    return { name, type, tsType, isOptional: optional === '?', initializer };
  });
}

/** The declaration of a field in a DTO: `@Field('text | undefined') note?: string;`. */
export function fieldLine(field: FieldSpec, decorators = ''): string {
  const type = field.isOptional ? `${field.type} | undefined` : field.type;
  const head = `@Field('${type}')${decorators === '' ? '' : ` ${decorators}`}`;
  if (field.initializer !== undefined) {
    return `  ${head} ${field.name}: ${field.tsType} = ${field.initializer};`;
  }
  return field.isOptional
    ? `  ${head} ${field.name}?: ${field.tsType};`
    : `  ${head} ${field.name}!: ${field.tsType};`;
}

/** A value of the type for a test: `'x'`, `1`, `true`. */
export function sampleOf(field: FieldSpec): string {
  return SAMPLES[field.tsType] ?? 'undefined';
}
