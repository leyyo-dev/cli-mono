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
  'leyyo.core.PlainText': 'string',
  'leyyo.core.Integer': 'number',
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

/** Short names of the formats a `--fields` entry may use: `title:text`, `limit:integer`. */
const SHORT: Readonly<Record<string, string>> = {
  text: 'leyyo.core.PlainText',
  integer: 'leyyo.core.Integer',
};

/** The type of an entry with its short names written in full: `text[]` → `leyyo.core.PlainText[]`. */
function fullTypeOf(type: string): string {
  return type.replace(/(?<![\w.])(text|integer)(?![\w.])/g, (name) => SHORT[name] ?? name);
}

/**
 * The TypeScript type of a type expression: `leyyo.core.PlainText` → `string`, `T[]` → `T[]` for a
 * generic.
 */
function tsTypeOf(type: string, generics: readonly string[]): string {
  const list = /^(.+)\[\]$/.exec(type)?.[1];
  if (list !== undefined) {
    return `${tsTypeOf(list, generics)}[]`;
  }
  return TS_TYPES[type] ?? (generics.includes(type) ? type : 'unknown');
}

/**
 * Reads `name:type?=default,...`; the type is `leyyo.core.PlainText` when left out, and the short
 * names `text` and `integer` stand for the formats `leyyo.core.PlainText` and `leyyo.core.Integer`.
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
    const [, name = '', written = 'text', optional, initial] = match;
    const type = fullTypeOf(written);
    const tsType = tsTypeOf(type, generics);
    const initializer =
      initial === undefined ? undefined : tsType === 'string' ? `'${initial}'` : initial;
    return { name, type, tsType, isOptional: optional === '?', initializer };
  });
}

/** The TypeScript types a literal initializer gives by itself. */
const INFERRED: ReadonlySet<string> = new Set(['number', 'string', 'boolean']);

/**
 * The declaration of a field in a DTO, each decorator on its own line above the property
 * (cli-672): `@Field('leyyo.core.PlainText | undefined')` and then `note?: string;`.
 */
export function fieldLine(field: FieldSpec, decorators: readonly string[] = []): string {
  const type = field.isOptional ? `${field.type} | undefined` : field.type;
  const head = [`@Field('${type}')`, ...decorators].map((d) => `  ${d}\n`).join('');
  if (field.initializer !== undefined) {
    // A literal of a primitive type gives the type itself; an annotation there is refused by
    // `@typescript-eslint/no-inferrable-types` of the project's lint (cli-33).
    return INFERRED.has(field.tsType)
      ? `${head}  ${field.name} = ${field.initializer};`
      : `${head}  ${field.name}: ${field.tsType} = ${field.initializer};`;
  }
  return field.isOptional
    ? `${head}  ${field.name}?: ${field.tsType};`
    : `${head}  ${field.name}!: ${field.tsType};`;
}

/** A value of the type for a test: `'x'`, `1`, `true`. */
export function sampleOf(field: FieldSpec): string {
  return SAMPLES[field.tsType] ?? 'undefined';
}
