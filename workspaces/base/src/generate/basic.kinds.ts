import path from 'node:path';
import { DeveloperError, Namespace } from '@leyyo/core';
import { fieldLine, parseFields, sampleOf } from './fields.ts';
import {
  addTest,
  docOf,
  errorRoot,
  folderOf,
  fqnImport,
  type Kind,
  type KindInput,
} from './kind.ts';
import { baseWordsOf, kebabOf, pascalOf, sentenceOf, upperSnakeOf, wordsOf } from './names.ts';

/** The error classes of `@leyyo/core` a generated error may extend (`--parent conflict`). */
const PARENTS = new Set([
  'BaseError',
  'BadRequestError',
  'UnauthorizedError',
  'PaymentRequiredError',
  'ForbiddenError',
  'NotFoundError',
  'MethodNotAllowedError',
  'NotAcceptableError',
  'RequestTimeoutError',
  'ConflictError',
  'GoneError',
  'PreconditionFailedError',
  'ContentTooLargeError',
  'UnsupportedMediaTypeError',
  'UnprocessableContentError',
  'LockedError',
  'FailedDependencyError',
  'TooManyRequestsError',
  'InternalServerError',
  'NotImplementedError',
  'BadGatewayError',
  'ServiceUnavailableError',
  'GatewayTimeoutError',
]);

/** The FQN prefix in `src/namespace.ts`, or `undefined` when it cannot be read. */
function currentPrefix(input: Parameters<Kind['run']>[0]): string | undefined {
  try {
    return input.workspace.fqnPrefix(input.draft);
  } catch {
    return undefined;
  }
}

/** `src/namespace.ts`: `leyyo generate fqn velo.sales`. */
const fqn: Kind = {
  description: 'src/namespace.ts with the FQN prefix of the project: fqn <prefix>',
  /**
   *
   */
  run: (input) => {
    // Fails with leyyo.core.fqn.invalid before anything is written.
    new Namespace(input.name);
    input.draft.create(
      input.workspace.src('namespace.ts'),
      [
        `import { defineNamespace } from '@leyyo/core';`,
        '',
        '/** The FQN prefix of this project; never exported from the package. */',
        `export const FQN = defineNamespace('${input.name}');`,
        '',
      ].join('\n'),
      () => {
        const current = currentPrefix(input);
        return {
          hint: `The project has its FQN prefix already${current === undefined ? '' : ` (${current})`}, in src/namespace.ts: leyyo new writes it, and a project has one.`,
          fix: `Change it in src/namespace.ts by hand: export const FQN = defineNamespace('${input.name}'); and leyyo.namespace.prefix of package.json with it when it is set. Errors, events and other names written with the old prefix keep it until they are changed too.`,
        };
      },
    );
  },
};

/**
 * The text of an error or a validator in `en.json`, only where the language file is read
 * (`hasErrorTexts`, cli-461): elsewhere the message in the code is the answer, and a copy in the
 * file would only drift from it.
 */
function addErrorText(input: KindInput, name: string, message: string): void {
  if (input.workspace.hasErrorTexts) {
    input.workspace.addText(input.draft, errorRoot(input), name, message);
  } else {
    input.notes.push(
      `the message of ${name} stays in the code only: ${input.workspace.name} does not use @leyyo/common-i18n, so no text was written to src/assets/i18n/en.json`,
    );
  }
}

/** An error class: `leyyo generate error OrderLocked --parent conflict --params orderId:integer`. */
const error: Kind = {
  description:
    'An error class in src/errors: [--parent conflict] [--params a:integer,b] [-m "<message>"]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'error');
    const cls = `${pascalOf(words)}Error`;
    const parentName = input.options['parent'];
    const resolved =
      parentName === undefined ? 'BaseError' : `${pascalOf(baseWordsOf(parentName, 'error'))}Error`;
    if (!PARENTS.has(resolved)) {
      throw new DeveloperError(
        'leyyo.cli.generate.unknown-parent',
        `${resolved} is not an error class of @leyyo/core; one of: ${[...PARENTS].join(', ')}`,
        {
          parent: resolved,
          hint: 'A generated error extends one of the error classes of @leyyo/core; --parent names it with or without Error.',
          fix: 'Use one of the listed classes, e.g. leyyo generate error OrderLocked --parent conflict; leave --parent out for BaseError.',
        },
      );
    }
    const params = parseFields(input.options['params']);
    const placeholders = params.map((p) => `{{${p.name}}}`).join(', ');
    const message =
      input.options['message'] ??
      (params.length === 0 ? sentenceOf(words) : `${sentenceOf(words)}: ${placeholders}`);
    const file = path.join(folderOf(input, 'errors'), `${kebabOf(words)}.error.ts`);
    const paramsDoc =
      params.length === 0 ? '' : `; params \`{ ${params.map((p) => p.name).join(', ')} }\``;
    const body =
      params.length === 0
        ? ' {}'
        : [
            ' {',
            `  constructor(${params.map((p) => `${p.name}: ${p.tsType}`).join(', ')}) {`,
            `    super({ ${params.map((p) => p.name).join(', ')} });`,
            '  }',
            ...params.flatMap((p) => [
              '',
              `  /** The \`${p.name}\` param. */`,
              `  get ${p.name}(): ${p.tsType} {`,
              `    return this.params['${p.name}'] as ${p.tsType};`,
              '  }',
            ]),
            '}',
          ].join('\n');
    input.draft.create(
      file,
      [
        `import { ${[resolved, 'ErrorDef'].sort().join(', ')} } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        `/** ${docOf(input, words).replace(/\.$/, '')}${paramsDoc}. */`,
        `@ErrorDef(FQN, { message: '${message.replaceAll("'", "\\'")}' })`,
        `export class ${cls} extends ${resolved}${body}`,
        '',
      ].join('\n'),
    );
    input.workspace.addExport(input.draft, file, [cls]);
    addErrorText(input, cls, message);
    const args = params.map((p) => sampleOf(p)).join(', ');
    addTest(
      input,
      file,
      cls,
      [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
      [
        [
          params.length === 0 ? 'is an error' : 'is an error with its params',
          [
            `assert.equal(stereotypes.of(${cls})?.kind, 'error');`,
            ...(params.length === 0 ? [] : [`const e = new ${cls}(${args});`]),
            ...params.map((p) => `assert.equal(e.${p.name}, ${sampleOf(p)});`),
          ],
        ],
      ],
    );
  },
};

/** A DTO: `leyyo generate dto Order --fields id:integer,note:text?`, or derived with `--from`. */
const dto: Kind = {
  description:
    'A DTO: [--fields a:text,b:integer?,c:boolean=true] [--generic T] | --from X --partial | --pick a,b | --omit a',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'dto');
    const cls = `${pascalOf(words)}Dto`;
    const file = path.join(folderOf(input), `${kebabOf(words)}.dto.ts`);
    const generics = (input.options['generic'] ?? '')
      .split(',')
      .map((g) => g.trim())
      .filter((g) => g !== '');
    const fields = parseFields(input.options['fields'], generics);
    const from = input.options['from'];
    const coreNames = ['Dto', 'Fqn', ...(fields.length === 0 ? [] : ['Field'])];
    const lines: string[] = [];
    let head = `export class ${cls}${generics.length === 0 ? '' : `<${generics.join(', ')}>`}`;
    if (from !== undefined) {
      const base = `${pascalOf(baseWordsOf(from, 'dto'))}Dto`;
      const baseFile = findClass(input, base);
      lines.push(`import { ${base} } from '${input.workspace.specifier(file, baseFile)}';`);
      const pick = input.options['pick'];
      const omit = input.options['omit'];
      const keys = (value: string): string =>
        value
          .split(',')
          .map((k) => `'${k.trim()}'`)
          .join(', ');
      if (pick !== undefined) {
        coreNames.push('PickType');
        head += ` extends PickType(${base}, [${keys(pick)}])`;
      } else if (omit !== undefined) {
        coreNames.push('OmitType');
        head += ` extends OmitType(${base}, [${keys(omit)}])`;
      } else {
        coreNames.push('PartialType');
        head += ` extends PartialType(${base})`;
      }
    }
    const dtoOptions =
      generics.length === 0 ? '' : `{ params: [${generics.map((g) => `'${g}'`).join(', ')}] }`;
    const content = [
      `import { ${coreNames.sort().join(', ')} } from '@leyyo/core';`,
      fqnImport(input, file),
      ...lines,
      '',
      `/** ${docOf(input, words)} */`,
      '@Fqn(FQN)',
      `@Dto(${dtoOptions})`,
      fields.length === 0
        ? `${head} {}`
        : [`${head} {`, ...fields.map((f) => fieldLine(f)), '}'].join('\n'),
      '',
    ];
    input.draft.create(file, content.join('\n'));
    input.workspace.addExport(input.draft, file, [cls]);
    addTest(
      input,
      file,
      cls,
      [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
      [['is a DTO', [`assert.equal(stereotypes.of(${cls})?.kind, 'dto');`]]],
    );
  },
};

/** A config section: `leyyo generate config Orders --fields baseUrl:text,timeoutMs:integer=3000`. */
const config: Kind = {
  description:
    'A config section in src/config: [--fields a:text,b:integer=3] [--prefix ORDERS] [--secret a,b] [--url a]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'config');
    const cls = `${pascalOf(words)}Config`;
    const file = path.join(input.workspace.src('config'), `${kebabOf(words)}.config.ts`);
    const prefix = input.options['prefix'] ?? upperSnakeOf(words);
    const listOf = (key: string): Set<string> =>
      new Set((input.options[key] ?? '').split(',').map((s) => s.trim()));
    const secrets = listOf('secret');
    const urls = listOf('url');
    const fields = parseFields(input.options['fields']);
    const names = ['Config', 'Field'];
    if (fields.some((f) => secrets.has(f.name))) {
      names.push('Secret');
    }
    if (fields.some((f) => urls.has(f.name))) {
      names.push('Url');
    }
    const decoratorsOf = (name: string): string[] =>
      [urls.has(name) ? '@Url()' : '', secrets.has(name) ? '@Secret()' : ''].filter(
        (d) => d !== '',
      );
    const content = [
      `import { ${names.join(', ')} } from '@leyyo/core';`,
      fqnImport(input, file),
      '',
      `/** ${docOf(input, words).replace(/\.$/, '')} (\`${prefix}_*\`). */`,
      `@Config(FQN, { prefix: '${prefix}' })`,
      fields.length === 0
        ? `export class ${cls} {}`
        : [
            `export class ${cls} {`,
            ...fields.flatMap((f) => [
              `  /** \`${prefix}_${upperSnakeOf(wordsOf(f.name))}\`. */`,
              fieldLine(f, decoratorsOf(f.name)),
            ]),
            '}',
          ].join('\n'),
      '',
    ];
    input.draft.create(file, content.join('\n'));
    input.workspace.addExport(input.draft, file, [cls]);
    addTest(
      input,
      file,
      cls,
      [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
      [['is a config section', [`assert.equal(stereotypes.of(${cls})?.kind, 'config');`]]],
    );
  },
};

/** A validator of DTO fields: `leyyo generate validator IsEven [--option number]`. */
const validator: Kind = {
  description: 'A validator of DTO fields in src/validators: [--option number] [-m "<message>"]',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const name = pascalOf(words);
    const file = path.join(folderOf(input, 'validators'), `${kebabOf(words)}.ts`);
    const option = input.options['option'];
    const [optionSpec] = option === undefined ? [] : parseFields(`option:${option}`);
    const plain = words[0] === 'is' ? words.slice(1) : words;
    const message = input.options['message'] ?? `Must be ${plain.join(' ')}`;
    const content = [
      `import { defineValidator } from '@leyyo/core';`,
      fqnImport(input, file),
      '',
      `/** ${docOf(input, words)} */`,
      `export const ${name} = defineValidator${optionSpec === undefined ? '' : `<${optionSpec.tsType}>`}({`,
      `  fqn: FQN.of('${name}'),`,
      `  message: '${message.replaceAll("'", "\\'")}',`,
      '  // Answers undefined when the value passes, the params of the message when it fails.',
      '  check: () => undefined,',
      '});',
      '',
    ];
    input.draft.create(file, content.join('\n'));
    input.workspace.addExport(input.draft, file, [name]);
    addErrorText(input, name, message);
    const call = optionSpec === undefined ? `${name}()` : `${name}(${sampleOf(optionSpec)})`;
    addTest(
      input,
      file,
      name,
      [`import { Field, parseInput } from '@leyyo/core';`, `import { ${name} } from '<self>';`],
      [['accepts a valid value', ['assert.doesNotThrow(() => parseInput({ value: 1 }, Probe));']]],
      ['class Probe {', `  @Field('unknown')`, `  @${call}`, '  value: unknown;', '}'],
    );
  },
};

/**
 * The file in `src` that exports class `name`.
 * @throws {DeveloperError} `leyyo.cli.generate.not-found`.
 */
export function findClass(input: KindInput, name: string): string {
  const pattern = new RegExp(`export (?:abstract )?class ${name}\\b`);
  for (const file of input.workspace.sources(input.draft)) {
    if (pattern.test(input.draft.read(file) ?? '')) {
      return file;
    }
  }
  throw new DeveloperError('leyyo.cli.generate.not-found', `No class ${name} in src`, {
    name,
    hint: `The generator imports ${name} from the file of this package's src that has export class ${name}; none has it.`,
    fix: `Check the spelling and the workspace (-w), or create the class first; leyyo generate help lists the kinds that write one.`,
  });
}

/** The kinds that need nothing but `@leyyo/core`. */
export const basicKinds: Readonly<Record<string, Kind>> = { fqn, error, dto, config, validator };
