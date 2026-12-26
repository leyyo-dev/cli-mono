// The string and symbol keys of NestJS providers (`@Inject('TIME_ZONE')`, `{ provide: 'X' }`) and
// the typed tokens of `@leyyo/core` that replace them (`token<T>(fqn)`, decided by the user on
// 2026-11-22: all in `src/tokens.ts`).

/** A token the conversion declares for a string key. */
export interface TokenFact {
  /** The constant of `src/tokens.ts` (`TIME_ZONE`). */
  readonly name: string;
  /** The FQN of the token (`velo.rentals.TimeZone`). */
  readonly fqn: string;
  /** Its name in the namespace of the project (`TimeZone`), for `FQN.of('TimeZone')`. */
  readonly local: string;
  /** The type of its value, from an injection or a provided value; `unknown` when none says. */
  type: string;
}

/** The file of the tokens, relative to the project. */
export const TOKENS_FILE = 'src/tokens.ts';

/** The code of the FQN of a token: from the namespace, or the plain FQN without a prefix. */
export function tokenFqnArg(token: TokenFact, hasNamespace: boolean): string {
  return hasNamespace ? `FQN.of('${token.local}')` : `'${token.fqn}'`;
}

/** The words of a key: `TIME_ZONE`, `timeZone`, `time-zone` → `time`, `zone`. */
function wordsOf(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w !== '')
    .map((w) => w.toLowerCase());
}

/** The token of a string key, `undefined` for a key without a letter. */
export function tokenOf(key: string, prefix: string | undefined): TokenFact | undefined {
  const words = wordsOf(key);
  if (words.length === 0 || !/^[a-z]/.test(words[0] ?? '')) {
    return undefined;
  }
  const pascal = words.map((w) => `${w.charAt(0).toUpperCase()}${w.slice(1)}`).join('');
  return {
    name: words.join('_').toUpperCase(),
    fqn: prefix === undefined ? pascal : `${prefix}.${pascal}`,
    local: pascal,
    type: 'unknown',
  };
}

/** The type of a provided value written in the code: `14` → `number`; `undefined` for others. */
export function literalTypeOf(text: string): string | undefined {
  if (/^-?\d[\d_]*(?:\.\d+)?$/.test(text)) {
    return 'number';
  }
  if (/^(['"`]).*\1$/s.test(text)) {
    return 'string';
  }
  if (text === 'true' || text === 'false') {
    return 'boolean';
  }
  return undefined;
}

/**
 * The lines of `src/tokens.ts`: one typed token per key, in the order of the keys; with
 * `namespaceSpec`, the specifier of the namespace file, their FQNs come from it.
 */
export function tokensText(
  tokens: Iterable<TokenFact>,
  note: string,
  namespaceSpec: string | undefined,
): string {
  const list = [...tokens];
  return [
    note,
    "import { token } from '@leyyo/core';",
    ...(namespaceSpec === undefined ? [] : [namespaceImport(namespaceSpec)]),
    '',
    ...list.flatMap((t) => [
      `export const ${t.name} = token<${t.type}>(${tokenFqnArg(t, namespaceSpec !== undefined)});`,
    ]),
    '',
  ].join('\n');
}

/**
 * The import of the namespace of the project (`export const FQN = defineNamespace('<prefix>')`) at
 * `spec`: the converted FQNs are built from it (`FQN.of('TimeZone')`, `@Fqn(FQN)`).
 */
export function namespaceImport(spec: string): string {
  return `import { FQN } from '${spec}';`;
}
