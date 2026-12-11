import { DeveloperError } from '@leyyo/core';
import { parseFields } from './fields.ts';
import { addTest, docOf, fqnImport, type Kind, type KindInput } from './kind.ts';
import { baseWordsOf, camelOf, kebabOf, pascalOf, sentenceOf, wordsOf } from './names.ts';

const MARKER = '// leyyo-define:literal';
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The values of `--values`, checked to be kebab-case (`lit.2.4`). */
function valuesOf(input: KindInput): string[] {
  const values = (input.options['values'] ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '');
  if (values.length === 0) {
    throw new DeveloperError(
      'leyyo.cli.generate.no-values',
      'A literal needs its values: --values draft,active',
      {
        hint: 'A literal is a fixed list of values (leyyo lit); the generator writes them from --values.',
        fix: `Give them comma-separated: leyyo generate literal ${input.name} --values draft,active.`,
      },
    );
  }
  const wrong = values.filter((v) => !KEBAB.test(v));
  if (wrong.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.generate.invalid-value',
      `Literal values are kebab-case: ${wrong.join(', ')}`,
      {
        values: wrong,
        hint: 'Literal values are kebab-case strings, never all caps (leyyo lit.2.4).',
        fix: 'Write them in lowercase words joined by dashes: --values in-progress,on-hold.',
      },
    );
  }
  return values;
}

/**
 * Registers a list in `src/literals.ts` with `defineLiteral`, which gives it its FQN (its texts
 * are under it) and its stereotype; a published package imports the file from `src/index.ts`.
 */
function register(input: KindInput, items: string, file: string, fqnName: string): void {
  const { workspace, draft } = input;
  const literals = workspace.src('literals.ts');
  const isNew = !draft.exists(literals);
  const importLine = `import { ${items} } from '${workspace.specifier(literals, file)}';`;
  draft.edit(literals, (current) => {
    const eol = (current ?? '').includes('\r\n') ? '\r\n' : '\n';
    const lines = (
      current ??
      [
        '// The literals of the package get their FQNs here (the literal files hold only their',
        '// lists): their texts are under these FQNs, and they are `literal` stereotypes.',
        `import { defineLiteral } from '@leyyo/core';`,
        fqnImport(input, literals),
        '',
      ].join('\n')
    ).split(/\r?\n/);
    if (lines.at(-1) === '') {
      lines.pop();
    }
    const from = `from '${workspace.specifier(literals, file)}';`;
    const same = lines.findIndex((l) => l.startsWith('import {') && l.endsWith(from));
    if (same === -1) {
      lines.splice(lines.findLastIndex((l) => l.startsWith('import ')) + 1, 0, importLine);
    } else {
      const names = (/\{([^}]*)\}/.exec(lines[same] ?? '')?.[1] ?? '').split(',');
      const all = [...new Set([...names.map((n) => n.trim()), items])].filter((n) => n !== '');
      lines[same] = `import { ${all.sort().join(', ')} } ${from}`;
    }
    if (lines.at(-1)?.startsWith('defineLiteral(') !== true) {
      lines.push('');
    }
    lines.push(`defineLiteral(${items}, FQN.of('${fqnName}'));`);
    return `${lines.join(eol)}${eol}`;
  });
  workspace.addSideImport(draft, literals);
  if (isNew && !workspace.isPublished) {
    input.notes.push(`import './literals.ts' once from the entry point of ${workspace.name}`);
  }
}

/** A literal: `leyyo generate literal OrderStatus --values draft,active,closed [--no-type]`. */
const literal: Kind = {
  description:
    'A literal (lit): its own file with the type, or with --no-type only the list in src/constants.ts: --values a,b,c',
  /**
   *
   */
  run: (input) => {
    const words = wordsOf(input.name);
    const type = pascalOf(words);
    const items = `${type}Items`;
    const values = valuesOf(input);
    const quoted = values.map((v) => `'${v}'`).join(', ');
    const doc = docOf(input, words);
    const isTyped = input.options['no-type'] !== 'true';
    let file: string;
    if (isTyped) {
      file = input.workspace.src(input.options['dir'] ?? '', `${kebabOf(words)}.ts`);
      input.draft.create(
        file,
        [
          MARKER,
          `const ITEMS = [${quoted}] as const;`,
          `/** ${doc} */`,
          `export type ${type} = (typeof ITEMS)[number];`,
          `/** Every value of \`${type}\`. */`,
          `export const ${items}: readonly [${type}, ...${type}[]] = ITEMS;`,
          '',
        ].join('\n'),
      );
    } else {
      file = input.workspace.src('constants.ts');
      const current = input.draft.read(file);
      if (current?.includes(`export const ${items} `) === true) {
        throw new DeveloperError('leyyo.cli.generate.exists', `${items} is in ${file} already`, {
          file,
          hint: 'A literal without a type is one export of src/constants.ts; it exists there already.',
          fix: `Pick another name, or edit ${items} in src/constants.ts by hand.`,
        });
      }
      input.draft.edit(file, (text) =>
        [
          ...(text === undefined ? [] : [text.replace(/\n*$/, ''), '']),
          MARKER,
          `/** ${doc} */`,
          `export const ${items} = [${quoted}] as const;`,
          '',
        ].join('\n'),
      );
    }
    input.workspace.addExport(input.draft, file, isTyped ? [`type ${type}`, items] : [items]);
    register(input, items, file, type);
    const fqn = `${input.workspace.fqnPrefix(input.draft)}.${type}`;
    for (const value of values) {
      input.workspace.addText(input.draft, fqn, value, sentenceOf(wordsOf(value)), false);
    }
    const en = input.workspace.src('assets', 'i18n', 'en.json');
    addTest(
      input,
      file,
      type,
      [
        `import { getFqn } from '@leyyo/core';`,
        ...(input.workspace.isPublished
          ? []
          : [`import '<rel:${input.workspace.src('literals.ts')}>';`]),
        `import { ${items} } from '<self>';`,
        `import en from '<rel:${en}>' with { type: 'json' };`,
      ],
      [
        [
          'has its FQN and a text per value',
          [
            `assert.equal(getFqn(${items}), '${fqn}');`,
            `assert.deepEqual(Object.keys(texts['${fqn}'] ?? {}).sort(), [...${items}].sort());`,
          ],
        ],
      ],
      ['const texts = en as Record<string, Record<string, string> | undefined>;'],
      kebabOf(words),
    );
  },
};

/** Call context fields: `leyyo generate asl Sales --fields tenantId,locale=tr --set-once tenantId`. */
const asl: Kind = {
  description:
    'Call context fields (defineAslRules) in src/<name>.ctx.ts: --fields a:text,b:text=tr [--set-once a] [--pii a] [--propagate b]',
  /**
   *
   */
  run: (input) => {
    const words = baseWordsOf(input.name, 'ctx');
    const type = `${pascalOf(words)}Ctx`;
    const name = `${camelOf(words)}Ctx`;
    const fields = parseFields(input.options['fields']);
    if (fields.length === 0) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-fields',
        'Context fields need --fields: --fields tenantId,locale:text=tr',
        {
          hint: 'The generator writes one context field per --fields entry; without one there is nothing to write.',
          fix: `Give them as name:type=default: leyyo generate asl ${input.name} --fields tenantId,locale:text=tr.`,
        },
      );
    }
    const listOf = (key: string): Set<string> =>
      new Set((input.options[key] ?? '').split(',').map((s) => s.trim()));
    const flags = [
      ['setOnce', listOf('set-once')],
      ['pii', listOf('pii')],
      ['propagate', listOf('propagate')],
    ] as const;
    const file = input.workspace.src(input.options['dir'] ?? '', `${kebabOf(words)}.ctx.ts`);
    const rules = fields.map((f) => {
      const parts = [
        `type: '${f.type}'`,
        ...(f.initializer === undefined ? [] : [`default: ${f.initializer}`]),
        ...flags.filter(([, names]) => names.has(f.name)).map(([flag]) => `${flag}: true`),
        // A propagated field needs a bound, so the baggage of the process fits
        // PROPAGATION_MAX_BYTES (the core checks it at start); the developer narrows it.
        ...(flags[2][1].has(f.name) && f.type.includes('PlainText') ? ['maxLength: 64'] : []),
        ...(flags[2][1].has(f.name) && f.type.endsWith('[]') ? ['maxItems: 16'] : []),
      ];
      return parts.length === 1
        ? `  ${f.name}: '${f.type}',`
        : `  ${f.name}: { ${parts.join(', ')} },`;
    });
    input.draft.create(
      file,
      [
        `import { defineAslRules } from '@leyyo/core';`,
        fqnImport(input, file),
        '',
        `/** The call context fields of ${words.join(' ')}. */`,
        `export interface ${type} {`,
        ...fields.map((f) => `  ${f.name}: ${f.tsType};`),
        '}',
        '',
        `/** ${docOf(input, [...words, 'context']).replace(/\.$/, '')}: \`${name}.${fields[0]?.name ?? ''}\` reads, \`${name}.set(...)\` writes. */`,
        `export const ${name} = defineAslRules<${type}>(FQN.of('${type}'), {`,
        ...rules,
        '});',
        '',
      ].join('\n'),
    );
    input.workspace.addExport(input.draft, file, [`type ${type}`, name]);
    addTest(
      input,
      file,
      type,
      [`import { stereotypes } from '@leyyo/core';`, `import { ${name} } from '<self>';`],
      [
        [
          'is a set of context fields',
          [
            `assert.equal(stereotypes.of(${name})?.kind, 'asl');`,
            `assert.deepEqual(${name}.fields.map((f) => f.name), [${fields.map((f) => `'${f.name}'`).join(', ')}]);`,
          ],
        ],
      ],
    );
  },
};

/** The kinds of values: literals and call context fields. */
export const valueKinds: Readonly<Record<string, Kind>> = { literal, asl };
