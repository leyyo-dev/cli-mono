import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { findClass } from './basic.kinds.ts';
import { fieldLine, parseFields, sampleOf } from './fields.ts';
import { addTest, docOf, folderOf, fqnImport, type Kind, type KindInput, withFqn } from './kind.ts';
import { baseWordsOf, camelOf, kebabOf, pascalOf, sentenceOf, wordsOf } from './names.ts';
import { valueForm } from './value-form.ts';

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A comma list of a flag: `--keys a,b` → `['a', 'b']`. */
function listOf(input: KindInput, key: string): string[] {
  return (input.options[key] ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '');
}

/**
 * Writes one generated file with its export and a test that checks its stereotype: `marked`
 * is the expression the stereotype is on (`OrderService`, `registry.get(Audited)`).
 */
function emit(
  input: KindInput,
  file: string,
  lines: readonly string[],
  exported: readonly string[],
  stereotype: { readonly name: string; readonly marked: string; readonly kind: string },
  testImports: readonly string[] = [],
): void {
  input.draft.create(file, `${withFqn(input, file, lines).join('\n')}\n`);
  input.workspace.addExport(input.draft, file, exported);
  addTest(
    input,
    file,
    stereotype.name,
    [
      `import { ${['stereotypes', ...testImports].sort().join(', ')} } from '@leyyo/core';`,
      `import { ${stereotype.name} } from '<self>';`,
    ],
    [
      [
        `is ${/^[aeiou]/.test(stereotype.kind) ? 'an' : 'a'} ${stereotype.kind}`,
        [`assert.equal(stereotypes.of(${stereotype.marked})?.kind, '${stereotype.kind}');`],
      ],
    ],
  );
}

/** An option type of a definer: `--option integer` → `number`; `undefined` without the flag. */
function optionOf(input: KindInput): { tsType: string; sample: string } | undefined {
  const option = input.options['option'];
  const [spec] = option === undefined ? [] : parseFields(`option:${option}`);
  return spec === undefined ? undefined : { tsType: spec.tsType, sample: sampleOf(spec) };
}

/** An enum: `leyyo generate enum PaymentMethod --values credit-card,bank-transfer`. */
const enumKind: Kind = {
  description:
    'A TypeScript enum with string values and its FQN (a literal is preferred, lit.2.7): --values a,b [--reason "<why the values are not kebab-case>"]',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const name = pascalOf(words);
    const values = listOf(input, 'values');
    if (values.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-value',
        'An enum needs its values: --values credit-card,bank-transfer',
        {
          values,
          hint: 'Enum values are kebab-case strings (leyyo nam.5); --values gives them, comma-separated.',
          fix: `Give at least one value: leyyo generate enum ${name} --values credit-card,bank-transfer.`,
        },
      );
    }
    const form = valueForm.comment(input, values, `leyyo generate enum ${name}`);
    const file = path.join(folderOf(input), `${kebabOf(words)}.ts`);
    const fqn = `${input.workspace.fqnPrefix(input.draft)}.${name}`;
    input.draft.create(
      file,
      [
        `import { defineEnum } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        ...form,
        `/** ${docOf(input, words)} */`,
        `export enum ${name} {`,
        ...values.map((v) => `  ${pascalOf(wordsOf(v))} = '${v}',`),
        '}',
        `defineEnum(${name}, FQN.of('${name}'));`,
        '',
      ].join('\n'),
    );
    input.workspace.addExport(input.draft, file, [name]);
    for (const value of values) {
      input.workspace.addText(input.draft, fqn, value, sentenceOf(wordsOf(value)), false);
    }
    input.notes.push(
      'a literal is preferred over an enum where it fits (lit.2.7): leyyo generate literal',
    );
    addTest(
      input,
      file,
      name,
      [
        `import { getFqn } from '@leyyo/core';`,
        `import { ${name} } from '<self>';`,
        `import en from '<rel:${input.workspace.src('assets', 'i18n', 'en.json')}>' with { type: 'json' };`,
      ],
      [
        [
          'has its FQN and a text per value',
          [
            `assert.equal(getFqn(${name}), '${fqn}');`,
            `assert.deepEqual(Object.keys(texts['${fqn}'] ?? {}).sort(), Object.values(${name}).sort());`,
          ],
        ],
      ],
      ['const texts = en as Record<string, Record<string, string> | undefined>;'],
    );
  },
};

/** A type of `@Field` expressions: `leyyo generate type Iban`. */
const type: Kind = {
  description: 'A type usable in @Field expressions by its FQN (defineType) in src/types',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const name = pascalOf(words);
    const def = `${camelOf(words)}Type`;
    const file = path.join(folderOf(input, 'types'), `${kebabOf(words)}.ts`);
    emit(
      input,
      file,
      [
        `import { defineType, type TypeDef } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        `/** ${docOf(input, words).replace(/\.$/, '')}: the type \`${name}\` of \`@Field\` expressions, by its FQN. */`,
        `export const ${def}: TypeDef = {`,
        `  name: FQN.of('${name}'),`,
        '  // Answers the value, converted when needed, or ctx.fail(...) when it does not fit.',
        `  apply: (value, _args, ctx) => (typeof value === 'string' ? value : ctx.fail(FQN.of('${name}'), value)),`,
        '};',
        `defineType(${def});`,
      ],
      [def],
      { name: def, marked: def, kind: 'type' },
    );
  },
};

/** A view or a group of DTO fields: `defineView` / `defineGroup`. */
function ruleSetKind(kind: 'view' | 'group'): Kind {
  const definer = kind === 'view' ? 'defineView' : 'defineGroup';
  const usage = kind === 'view' ? '@Expose' : '@Groups';
  return {
    description: `A ${kind} of DTO fields (${definer}), used with ${usage}: --keys a,b [--default]`,
    run: (input) => {
      const words = baseWordsOf(input.name, kind);
      const name = `${pascalOf(words)}${pascalOf([kind])}`;
      const keys = listOf(input, 'keys');
      if (keys.length === 0 || keys.some((k) => !KEBAB.test(k))) {
        throw new DeveloperError(
          'leyyo.cli.generate.invalid-value',
          `A ${kind} needs kebab-case keys: --keys public,admin`,
          {
            keys,
            hint: `A ${kind} is a set of kebab-case keys that fields join; --keys gives them, comma-separated.`,
            fix: `Give at least one kebab-case key: leyyo generate ${kind} ${pascalOf(words)} --keys public,admin.`,
          },
        );
      }
      const file = path.join(folderOf(input), `${kebabOf(words)}.${kind}.ts`);
      const head = input.options['default'] === 'true' ? 'true, ' : '';
      input.draft.create(
        file,
        [
          `import { ${definer} } from '@leyyo/core';`,
          fqnImport(input, file),
          '',
          `/** ${docOf(input, [...words, kind]).replace(/\.$/, '')}: \`${usage}(${name}, ...)\`. */`,
          `export const ${name} = ${definer}(${head}FQN.of('${name}'), ${keys.map((k) => `'${k}'`).join(', ')});`,
          '',
        ].join('\n'),
      );
      input.workspace.addExport(input.draft, file, [name]);
      addTest(
        input,
        file,
        name,
        [`import { ${name} } from '<self>';`],
        [
          [
            `is a ${kind} with its keys`,
            [
              `assert.equal(${name}.kind, '${kind}');`,
              `assert.deepEqual(${name}.keys, [${keys.map((k) => `'${k}'`).join(', ')}]);`,
            ],
          ],
        ],
      );
    },
  };
}

/** A decorator: `leyyo generate decorator Audited --targets class [--option text]`. */
const decorator: Kind = {
  description:
    'A decorator (registry.define) in src/decorators: [--targets class,method,field] [--option text] [--repeat multiple]',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const name = pascalOf(words);
    const def = `${camelOf(words)}Def`;
    const targets = listOf(input, 'targets');
    const option = optionOf(input);
    const repeat = input.options['repeat'];
    const file = path.join(folderOf(input, 'decorators'), `${kebabOf(words)}.ts`);
    const kinds = (targets.length === 0 ? ['class'] : targets).map((t) => `'${t}'`);
    const spec = [
      `fqn: FQN.of('${name}')`,
      `targets: [${kinds.join(', ')}]`,
      ...(repeat === undefined ? [] : [`repeat: '${repeat}'`]),
    ];
    emit(
      input,
      file,
      [
        `import { registry } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        // With the option type given, the targets go as the second type argument too: alone it
        // makes the decorator compile on every target (nvl-1021).
        `const ${def} = registry.define${option === undefined ? '' : `<${option.tsType}, ${kinds.join(' | ')}>`}({ ${spec.join(', ')} });`,
        '',
        `/** ${docOf(input, words)} */`,
        option === undefined
          ? `export const ${name} = ${def}.factory(() => ${def}.decorate());`
          : `export const ${name} = ${def}.factory((option: ${option.tsType}) => ${def}.decorate(option));`,
      ],
      [name],
      { name, marked: `registry.get(${name})`, kind: 'decorator' },
      ['registry'],
    );
  },
};

const PIPE_MODES = ['beforeCast', 'beforeValidate', 'afterValidate', 'response', 'log'];

/** A pipe of DTO fields: `leyyo generate pipe Trim --mode beforeValidate`. */
const pipe: Kind = {
  description: `A pipe of DTO fields (definePipe) in src/pipes: [--mode ${PIPE_MODES.join('|')}] [--option integer]`,
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const name = pascalOf(words);
    const mode = input.options['mode'] ?? 'beforeValidate';
    if (!PIPE_MODES.includes(mode)) {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-value',
        `A pipe mode is one of ${PIPE_MODES.join(', ')}`,
        {
          mode,
          hint: 'The mode says when the pipe runs on a field; only the modes of @leyyo/core exist (camelCase, as written).',
          fix: `Use one of them: --mode ${PIPE_MODES.join('|')}; leave --mode out for beforeValidate.`,
        },
      );
    }
    const option = optionOf(input);
    const file = path.join(folderOf(input, 'pipes'), `${kebabOf(words)}.ts`);
    emit(
      input,
      file,
      [
        `import { definePipe } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        `/** ${docOf(input, words)} */`,
        `export const ${name} = definePipe${option === undefined ? '' : `<${option.tsType}>`}({`,
        `  fqn: FQN.of('${name}'),`,
        `  mode: '${mode}',`,
        '  // Answers the new value; idempotent and never throws.',
        '  transform: (value) => value,',
        '});',
      ],
      [name],
      { name, marked: `registry.get(${name})`, kind: 'pipe' },
      ['registry'],
    );
  },
};

/** A class rule that builds a base class: `leyyo generate rule Audited`. */
const rule: Kind = {
  description: 'A class rule (defineRule) in src/rules: class X extends Audited() {}',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const name = pascalOf(words);
    const file = path.join(folderOf(input, 'rules'), `${kebabOf(words)}.ts`);
    emit(
      input,
      file,
      [
        `import { defineRule } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        `/** ${docOf(input, words).replace(/\.$/, '')}: \`class X extends ${name}() {}\`. */`,
        `export const ${name} = defineRule(FQN.of('${name}'), (_params: undefined, Base) => {`,
        `  class ${name}Base extends Base {}`,
        `  return ${name}Base;`,
        '});',
      ],
      [name],
      { name, marked: name, kind: 'rule' },
    );
  },
};

/**
 * A preset of field decorators:
 * `leyyo generate preset Title --parts "Field('leyyo.core.PlainText'),Trim()"`.
 */
const preset: Kind = {
  description:
    'A preset of decorators (preset) in src/presets: [--parts "Field(\'text\'),Pii()"]; the parts are imported from @leyyo/core, others are added by hand',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const name = pascalOf(words);
    const parts = (input.options['parts'] ?? "Field('leyyo.core.PlainText')")
      .split(/,(?![^(]*\))/)
      .map((p) => p.trim())
      .filter((p) => p !== '');
    const names = [...new Set(parts.map((p) => /^(\w+)/.exec(p)?.[1] ?? ''))].filter(
      (n) => n !== '',
    );
    const file = path.join(folderOf(input, 'presets'), `${kebabOf(words)}.ts`);
    input.draft.create(
      file,
      [
        `import { ${['Preset', ...names].sort().join(', ')} } from '@leyyo/core';`,
        '',
        `/** ${docOf(input, words).replace(/\.$/, '')}: \`@${name}\` puts ${parts.join(', ')}. */`,
        `export const ${name} = Preset(${parts.join(', ')});`,
        '',
      ].join('\n'),
    );
    input.workspace.addExport(input.draft, file, [name]);
    addTest(
      input,
      file,
      name,
      [`import { fieldsOf } from '@leyyo/core';`, `import { ${name} } from '<self>';`],
      [['puts its decorators on a field', ['assert.equal(fieldsOf(Probe).length, 1);']]],
      ['class Probe {', `  @${name}`, '  value!: string;', '}'],
    );
  },
};

const MIDDLEWARE = {
  enricher: {
    definer: 'defineEnricher',
    callback: '() => undefined',
    note: 'Writes into the call context.',
  },
  check: {
    definer: 'defineCheck',
    callback: '() => true',
    note: 'Answers whether the call may go on.',
  },
  interceptor: {
    definer: 'defineInterceptor',
    callback: '(_ctx: HandlerContext, _options: OPTION, call: () => Promise<unknown>) => call()',
    note: 'Wraps the handler; answers its result.',
  },
} as const;

/** Middleware: `leyyo generate middleware Identify --kind enricher --contexts http`. */
const middleware: Kind = {
  description:
    'Middleware in src/middleware: --kind enricher|check|interceptor [--contexts http,event] [--option text] [--failure forbidden]',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const name = pascalOf(words);
    const def = `${camelOf(words)}Def`;
    const kind = input.options['kind'] ?? 'enricher';
    if (!(kind === 'enricher' || kind === 'check' || kind === 'interceptor')) {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-value',
        'A middleware kind is enricher, check or interceptor',
        {
          kind,
          hint: 'Middleware is an enricher (adds to the context), a check (allows or fails) or an interceptor (wraps the call).',
          fix: `Use one of them: leyyo generate middleware ${name} --kind enricher|check|interceptor; leave --kind out for enricher.`,
        },
      );
    }
    const { definer, callback, note } = MIDDLEWARE[kind];
    const contexts = listOf(input, 'contexts');
    const option = optionOf(input);
    const failure = `${pascalOf(baseWordsOf(input.options['failure'] ?? 'forbidden', 'error'))}Error`;
    const file = path.join(folderOf(input, 'middleware'), `${kebabOf(words)}.ts`);
    emit(
      input,
      file,
      [
        `import { ${[
          definer,
          ...(kind === 'check' ? [failure] : []),
          ...(kind === 'interceptor' ? ['type HandlerContext'] : []),
        ]
          .sort((a, b) => a.replace('type ', '').localeCompare(b.replace('type ', ''), 'en'))
          .join(', ')} } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        `const ${def} = ${definer}${option === undefined ? '' : `<${option.tsType}>`}({`,
        `  fqn: FQN.of('${name}'),`,
        `  contexts: [${(contexts.length === 0 ? ['http'] : contexts).map((c) => `'${c}'`).join(', ')}],`,
        ...(kind === 'check' ? [`  failure: ${failure},`] : []),
        `  // ${note}`,
        `  callback: ${callback.replace('OPTION', option?.tsType ?? 'undefined')},`,
        '});',
        '',
        `/** ${docOf(input, words)} */`,
        option === undefined
          ? `export const ${name} = ${def}.factory(() => ${def}.decorate());`
          : `export const ${name} = ${def}.factory((option: ${option.tsType}) => ${def}.decorate(option));`,
      ],
      [name],
      { name, marked: `registry.get(${name})`, kind },
      ['registry'],
    );
  },
};

const HOOKS: Readonly<Record<string, readonly [string, string]>> = {
  bootstrap: ['OnBootstrap', 'start'],
  ready: ['OnReady', 'ready'],
  verify: ['OnVerify', 'verify'],
  serve: ['OnServe', 'serve'],
  drain: ['OnDrain', 'drain'],
  shutdown: ['OnShutdown', 'stop'],
};

/** A service: `leyyo generate service Order --hooks ready,shutdown`. */
const service: Kind = {
  description: 'A service (@Injectable): [--hooks bootstrap,ready,verify,serve,drain,shutdown]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'service');
    const name = `${pascalOf(words)}Service`;
    const hooks = listOf(input, 'hooks');
    const unknown = hooks.filter((h) => HOOKS[h] === undefined);
    if (unknown.length > 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-value',
        `Hooks are ${Object.keys(HOOKS).join(', ')}`,
        {
          hooks: unknown,
          hint: 'A service hook is one of the lifecycle stages; each becomes a method with its decorator.',
          fix: `List some of them, comma-separated: --hooks ${Object.keys(HOOKS).join(',')}.`,
        },
      );
    }
    const file = path.join(folderOf(input), `${kebabOf(words)}.service.ts`);
    const methods = hooks.map((h) => {
      const [decorator = '', method = ''] = HOOKS[h] ?? [];
      return [
        `  /** Runs at ${h}. */`,
        `  @${decorator}()`,
        `  ${method}(): void {`,
        `    // The work of ${h}.`,
        '  }',
      ].join('\n');
    });
    const imported = ['Injectable', ...hooks.map((h) => HOOKS[h]?.[0] ?? '')].sort();
    emit(
      input,
      file,
      [
        `import { ${imported.join(', ')} } from '@leyyo/core';`,
        '',
        `/** ${docOf(input, [...words, 'service'])} */`,
        '@Injectable()',
        methods.length === 0
          ? `export class ${name} {}`
          : [`export class ${name} {`, methods.join('\n\n'), '}'].join('\n'),
      ],
      [name],
      { name, marked: name, kind: 'service' },
    );
  },
};

/** Settings: `leyyo generate settings Worker --fields batchSize:integer=500`. */
const settings: Kind = {
  description:
    'Tuning values with defaults in code (@Settings): --fields a:integer=5 (every field has a default)',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'settings');
    const name = `${pascalOf(words)}Settings`;
    const fields = parseFields(input.options['fields']);
    const missing = fields.filter((f) => f.initializer === undefined).map((f) => f.name);
    if (missing.length > 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-default',
        `Every settings field needs a default: ${missing.join(', ')}`,
        {
          fields: missing,
          hint: 'Settings are tuning values with defaults in code; a field without a default would have no value.',
          fix: 'Give every field a default with =: --fields retries:integer=3,label:text=main.',
        },
      );
    }
    const file = path.join(folderOf(input), `${kebabOf(words)}.settings.ts`);
    emit(
      input,
      file,
      [
        `import { ${fields.length === 0 ? 'Settings' : 'Field, Settings'} } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        `/** ${docOf(input, [...words, 'settings']).replace(/\.$/, '')}; read with \`settings.get(${name})\`. */`,
        '@Settings(FQN)',
        fields.length === 0
          ? `export class ${name} {}`
          : [`export class ${name} {`, ...fields.map((f) => fieldLine(f)), '}'].join('\n'),
      ],
      [name],
      { name, marked: name, kind: 'settings' },
    );
  },
};

/** An overrider of a class: `leyyo generate overrider MyPriceService --target PriceService`. */
const overrider: Kind = {
  description:
    'A class that replaces another one (@Overrider): --target <Class in src> or --target <Class> --package <name>',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const name = pascalOf(words);
    const target = input.options['target'];
    if (target === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-target',
        'An overrider needs the class it replaces: --target PriceService',
        {
          hint: 'An @Overrider replaces one class of the container, so the generator must know which one.',
          fix: `Name the class: leyyo generate overrider ${name} --target PriceService (with --package <name> when it is not in src).`,
        },
      );
    }
    const base = baseWordsOf(input.name, 'service');
    const fileName =
      base.length < words.length ? `${kebabOf(base)}.service.ts` : `${kebabOf(words)}.ts`;
    const file = path.join(folderOf(input), fileName);
    const from =
      input.options['package'] ?? input.workspace.specifier(file, findClass(input, target));
    emit(
      input,
      file,
      [
        `import { Overrider } from '@leyyo/core';`,
        `import { ${target} } from '${from}';`,
        '',
        `/** Replaces \`${target}\`; only its \`@Overridable()\` members are written again. */`,
        `@Overrider(${target})`,
        `export class ${name} extends ${target} {}`,
      ],
      [name],
      { name, marked: name, kind: 'overrider' },
    );
  },
};

/** A unit of the catalog: `leyyo generate unit Reports`. */
const unit: Kind = {
  description: 'A unit of the catalog, loaded on demand (defineUnit) in src/units',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'unit');
    const type = `${pascalOf(words)}Unit`;
    const name = `${camelOf(words)}Unit`;
    const file = path.join(folderOf(input, 'units'), `${kebabOf(words)}.unit.ts`);
    emit(
      input,
      file,
      [
        `import { defineUnit } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        `/** ${docOf(input, [...words, 'unit']).replace(/\.$/, '')}: \`await ${name}.load(...)\`. */`,
        `export const ${name} = defineUnit(FQN.of('${type}'), {`,
        "  // By the FQN of each target: 'velo.sales.ReportService': () => import('./report.service.ts').",
        '  entries: {},',
        '});',
      ],
      [name],
      { name, marked: name, kind: 'unit' },
    );
  },
};

/**
 * A command of the application's command line:
 * `leyyo generate command import-users --fields file:text,batchSize:integer=100,dryRun:boolean?`.
 */
const command: Kind = {
  description:
    'A command of the application\'s command line (@Command) in src/commands, run as node dist/main.js <name>: [--fields a:text,b:integer=3,c:boolean?] [--doc "<description>"]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'command');
    const name = `${pascalOf(words)}Command`;
    const options = `${pascalOf(words)}Options`;
    const commandName = kebabOf(words);
    const fields = parseFields(input.options['fields']);
    const file = path.join(folderOf(input, 'commands'), `${commandName}.command.ts`);
    const description = (input.options['doc'] ?? sentenceOf(words)).replace(/\.$/, '');
    const imported = [
      'Command',
      'DeveloperError',
      ...(fields.length === 0 ? [] : ['Dto', 'Field']),
      'type CommandHandler',
    ];
    const sample = fields
      .filter((f) => !f.isOptional && f.initializer === undefined)
      .map((f) =>
        f.tsType === 'boolean'
          ? ` --${kebabOf(wordsOf(f.name))}`
          : ` --${kebabOf(wordsOf(f.name))} <${f.name}>`,
      )
      .join('');
    emit(
      input,
      file,
      [
        `import { ${imported.join(', ')} } from '@leyyo/core';`,
        ...(fields.length === 0
          ? []
          : [
              '',
              `/** The options of \`${commandName}\`: each field is an option, \`--dry-run\` for \`dryRun\`. */`,
              '@Dto()',
              `export class ${options} {`,
              ...fields.map((f) => fieldLine(f)),
              '}',
            ]),
        '',
        `/** ${description}: \`node dist/main.js ${commandName}${sample}\`. */`,
        '@Command({',
        `  name: '${commandName}',`,
        `  description: '${description.replaceAll("'", "\\'")}',`,
        ...(fields.length === 0 ? [] : [`  options: ${options},`]),
        '})',
        `export class ${name} implements CommandHandler${fields.length === 0 ? '' : `<${options}>`} {`,
        `  /** Does the work, with the config and the connections of the application open: \`run(${fields.length === 0 ? '' : `options: ${options}, `}args: readonly string[])\`. */`,
        '  run(): Promise<void> {',
        '    return Promise.reject(',
        `      new DeveloperError('${input.workspace.fqnPrefix(input.draft)}.${kebabOf(wordsOf(name))}.not-implemented', '${name}.run is not written yet'),`,
        '    );',
        '  }',
        '}',
      ],
      fields.length === 0 ? [name] : [name, options],
      { name, marked: name, kind: 'command' },
    );
    input.notes.push(
      `import the command from the entry, so the start sees it: import '${input.workspace.specifier(input.workspace.src('main.ts'), file)}'; in src/main.ts; then node dist/main.js ${commandName} --help`,
    );
  },
};

/** The area of providers: `leyyo generate area Storage` (prv). */
const area: Kind = {
  description: 'A provider area: <Area>Provider, <Area>Setup and provider.defineArea (prv)',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'provider');
    const pascal = pascalOf(words);
    const areaName = kebabOf(words);
    const base = `${pascal}Provider`;
    const setup = `${pascal}Setup`;
    const file = path.join(folderOf(input), `${areaName}.provider.ts`);
    input.draft.create(
      file,
      [
        `import { provider, Provider, ProviderSetup } from '@leyyo/core';`,
        '',
        `/** The setup of a ${words.join(' ')} provider; each technology adds its own method. */`,
        `export class ${setup}<P extends ${base}, O extends object = object> extends ProviderSetup<P, O> {}`,
        '',
        `/** A provider of the \`${areaName}\` area; one technology each (prv). */`,
        `export abstract class ${base}<N = unknown> extends Provider<N> {`,
        `  readonly area = '${areaName}';`,
        '}',
        '',
        `provider.defineArea<${base}>({ area: '${areaName}', base: ${base} });`,
        '',
      ].join('\n'),
    );
    input.workspace.addExport(input.draft, file, [base, setup]);
    addTest(
      input,
      file,
      base,
      [
        `import { afterEach } from 'vitest';`,
        `import { provider, stereotypes } from '@leyyo/core';`,
        `import { ${base}, ${setup} } from '<self>';`,
      ],
      [
        [
          'takes a provider of its area',
          [
            'const attached = FakeProvider.create().attach();',
            `testMatch.like(stereotypes.of(attached), { kind: 'provider', sub: '${areaName}' });`,
          ],
        ],
      ],
      [
        `class FakeProvider extends ${base}<undefined> {`,
        '  readonly native = undefined;',
        '',
        `  static create(): ${setup}<FakeProvider> {`,
        `    return new ${setup}(undefined, (_options, name) => new FakeProvider(name));`,
        '  }',
        '',
        '  protected constructor(name: string | undefined) {',
        "    super('fake', name);",
        '  }',
        '}',
        '',
        `afterEach(() => {`,
        `  provider.$testClear('${areaName}');`,
        '});',
      ],
    );
  },
};

/** A provider of an area: `leyyo generate provider S3 --area storage` (prv). */
const providerKind: Kind = {
  description:
    'A provider of an area: --area storage (its <Area>Provider in src, or with --package <name>); prv',
  /**
   *
   */
  run: (input) => {
    const areaName = input.options['area'];
    if (areaName === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-area',
        'A provider needs its area: --area storage',
        {
          hint: 'A provider extends the <Area>Provider class of its area, so the generator must know the area.',
          fix: `Name the area: leyyo generate provider ${input.name} --area storage (with --package <name> when <Area>Provider is not in src).`,
        },
      );
    }
    const areaWords = wordsOf(areaName);
    const base = `${pascalOf(areaWords)}Provider`;
    const setup = `${pascalOf(areaWords)}Setup`;
    const tech = baseWordsOf(input.name, `${kebabOf(areaWords)}-provider`);
    const techName = kebabOf(tech);
    const name = `${pascalOf(tech)}${base}`;
    const file = path.join(folderOf(input), `${techName}-${kebabOf(areaWords)}.provider.ts`);
    const from =
      input.options['package'] ?? input.workspace.specifier(file, findClass(input, base));
    emit(
      input,
      file,
      [
        `import { ${base}, ${setup} } from '${from}';`,
        '',
        `/** The \`${techName}\` provider of the \`${kebabOf(areaWords)}\` area: \`${name}.create()\`, attached at the start. */`,
        `export class ${name} extends ${base}<undefined> {`,
        '  /** The client of the library it wraps. */',
        '  readonly native = undefined;',
        '',
        `  /** The setup; \`attach()\` adds the provider to the pool. */`,
        `  static create(name?: string): ${setup}<${name}> {`,
        `    return new ${setup}(name, (_options, given) => new ${name}(given));`,
        '  }',
        '',
        '  protected constructor(name: string | undefined) {',
        `    super('${techName}', name);`,
        '  }',
        '}',
      ],
      [name],
      { name, marked: `${name}.create().attach()`, kind: 'provider' },
    );
  },
};

/** The kinds of definitions: enums, types, decorators, rules, middleware, DI, units, providers. */
export const defineKinds: Readonly<Record<string, Kind>> = {
  enum: enumKind,
  type,
  view: ruleSetKind('view'),
  group: ruleSetKind('group'),
  decorator,
  pipe,
  rule,
  preset,
  middleware,
  service,
  settings,
  overrider,
  unit,
  command,
  area,
  provider: providerKind,
};
