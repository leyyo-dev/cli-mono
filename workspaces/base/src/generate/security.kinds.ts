import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { findClass } from './basic.kinds.ts';
import { addTest, docOf, folderOf, needs, withFqn, type Kind } from './kind.ts';
import { baseWordsOf, camelOf, kebabOf, pascalOf } from './names.ts';

/** The providers of leyyo/security-mono a security provider is built on, by `--base`. */
const BASES: Readonly<
  Record<
    string,
    { readonly cls: string; readonly setup: string; readonly from: string; readonly made: string }
  >
> = {
  jwt: {
    cls: 'JwtSecurityProvider',
    setup: 'JwtSecuritySetup',
    from: '@leyyo/security-jwt',
    made: "given, options, '<tech>'",
  },
  plain: {
    cls: 'PlainSecurityProvider',
    setup: 'SecuritySetup',
    from: '@leyyo/security',
    made: 'given, options.security',
  },
};

/**
 * A policy of a record class: `leyyo generate policy Order --record Order --actions read,update`.
 * Its one rule denies, so nothing is allowed before the developer writes who may act.
 */
const policy: Kind = {
  description:
    'A policy of a record class (@Policy, @Allow), denying until its rule is written: --record <Class> [--actions read,update]',
  /**
   *
   */
  run: (input) => {
    const record = input.options['record'];
    if (record === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-record',
        'A policy needs its record class: --record Order',
        {
          hint: 'A policy says who may act on the records of one class (@Policy(Order)), so the generator must know the class.',
          fix: `Name it: leyyo generate policy ${input.name} --record Order (a class exported in src).`,
        },
      );
    }
    const words = baseWordsOf(input.name, 'policy');
    const cls = `${pascalOf(words)}Policy`;
    const file = path.join(folderOf(input), `${kebabOf(words)}.policy.ts`);
    const actions = (input.options['actions'] ?? 'read')
      .split(',')
      .map((a) => a.trim())
      .filter((a) => a !== '');
    const content = withFqn(input, file, [
      `import { Allow, Policy, type PolicySubject } from '@leyyo/security';`,
      `import { ${record} } from '${input.workspace.specifier(file, findClass(input, record))}';`,
      '',
      `/** ${docOf(input, ['who', 'may', 'act', 'on', ...words])} */`,
      `@Policy(${record})`,
      `export class ${cls} {`,
      '  /** Answers true where the subject may act on the record; no rule that allows means denied. */',
      `  @Allow(${actions.map((a) => `'${a}'`).join(', ')})`,
      `  allowed(_${camelOf(words)}: ${record}, _subject: PolicySubject): boolean {`,
      '    return false;',
      '  }',
      '}',
      '',
    ]).join('\n');
    input.draft.create(file, content);
    needs(input, '@leyyo/security');
    input.workspace.addExport(input.draft, file, [cls]);
    addTest(
      input,
      file,
      cls,
      [`import { stereotypes } from '@leyyo/core';`, `import { ${cls} } from '<self>';`],
      [['is a policy', [`assert.equal(stereotypes.of(${cls})?.kind, 'policy');`]]],
    );
  },
};

/**
 * A security provider of the application: `leyyo generate security-provider Acme`, a subclass of
 * `JwtSecurityProvider` (or of `PlainSecurityProvider` with `--base plain`) that answers the
 * permissions of a call from its own IAM.
 */
const securityProvider: Kind = {
  description:
    'A security provider on a provider of @leyyo/security-* that loads the permissions of a call: [--base jwt|plain] (jwt)',
  /**
   *
   */
  run: (input) => {
    const baseName = input.options['base'] ?? 'jwt';
    const base = BASES[baseName];
    if (base === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.invalid-base',
        `A security provider is built on ${Object.keys(BASES).join(' or ')}, not on ${baseName}`,
        {
          base: baseName,
          bases: Object.keys(BASES),
          hint: 'The generated class extends a provider of leyyo/security-mono: JwtSecurityProvider (tokens of an identity provider) or PlainSecurityProvider (only the schemes of .security({ schemes })).',
          fix: `Pick one: leyyo generate security-provider ${input.name} --base jwt`,
        },
      );
    }
    const words = baseWordsOf(input.name, 'security-provider');
    const tech = kebabOf(words);
    const cls = `${pascalOf(words)}SecurityProvider`;
    const file = path.join(folderOf(input), `${tech}-security.provider.ts`);
    const fromSecurity =
      base.from === '@leyyo/security'
        ? [`import { ${base.cls}, ${base.setup}, type CallerGrants } from '@leyyo/security';`]
        : [
            `import type { CallerGrants } from '@leyyo/security';`,
            `import { ${base.cls}, ${base.setup} } from '${base.from}';`,
          ];
    const content = withFqn(input, file, [
      `import type { HandlerContext } from '@leyyo/core';`,
      ...fromSecurity,
      '',
      `/** ${docOf(input, ['the', 'security', 'provider', 'of', ...words])} Attached at the start: \`${cls}.create()...attach()\`. */`,
      `export class ${cls} extends ${base.cls} {`,
      '  /** The setup; `attach()` makes it the security provider of the application. */',
      `  static override create(name?: string): ${base.setup}<${cls}> {`,
      `    return new ${base.setup}(name, (options, given) => new ${cls}(${base.made.replace('<tech>', tech)}));`,
      '  }',
      '',
      '  /** What the IAM grants the caller of the call (`@LoadPermissions`); nothing until it is written. */',
      '  override loadPermissions(_ctx: HandlerContext): CallerGrants {',
      '    return { permissions: [], roles: [] };',
      '  }',
      '}',
      '',
    ]).join('\n');
    input.draft.create(file, content);
    needs(input, '@leyyo/security');
    if (base.from !== '@leyyo/security') {
      needs(input, base.from);
    }
    input.workspace.addExport(input.draft, file, [cls]);
    addTest(
      input,
      file,
      cls,
      [`import { ${base.cls} } from '${base.from}';`, `import { ${cls} } from '<self>';`],
      [[`is a ${base.cls}`, [`assert.ok(${cls}.prototype instanceof ${base.cls});`]]],
    );
  },
};

/** The kinds of leyyo/security-mono: a policy and a security provider. */
export const securityKinds: Readonly<Record<string, Kind>> = {
  policy,
  'security-provider': securityProvider,
};
