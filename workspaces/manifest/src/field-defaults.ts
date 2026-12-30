import { ts } from 'ts-morph';
import type { ManifestEntry, ManifestField } from './manifest.ts';

/** What may be said of the default of a field. */
export type FieldDefault =
  /** A plain value, sent as it is. */
  | { readonly kind: 'value'; readonly value: unknown }
  /** Code (`os.tmpdir()`, `new RetryConfig()`): there is one, its value is not known here. */
  | { readonly kind: 'code' }
  /** It looks like a credential: that there is one is said, never what it is. */
  | { readonly kind: 'hidden' };

/** Reads the default of a field from its initializer, as it is written, and tells a credential. */
export interface FieldDefaults {
  /** The default `initial` gives the field `field` of the environment key `env`. */
  of(field: string, env: string, initial: string): FieldDefault;
  /** Whether a field of this name holds a credential: `dbPassword`. */
  isSecretName(name: string): boolean;
  /** Whether a value is, or holds, what looks like a credential. */
  isSecret(value: unknown): boolean;
  /**
   * The entries as a manifest may hold them: `isInitialHidden` in the place of the initializer of
   * a secret, and of one that holds what looks like a credential. A manifest leaves the machine
   * with the package, so a value written into the code by mistake must not be in it.
   */
  hide(entries: readonly ManifestEntry[]): ManifestEntry[];
}

/** The last word of a name whose value is a credential: `dbPassword`, `S3_ACCESS_KEY`. */
const SECRET_NAME =
  /(token|password|passwd|pwd|passphrase|secret|credentials?|authorization|cookie|api_?key|(private|access|secret|signing|encryption|master|shared|account)_?key|connection_?string|dsn|access_?key_?id)$/i;
/** Texts that are, or hold, a credential whatever the field is called. */
const SECRET_TEXTS: readonly RegExp[] = [
  // The user part of an address: `postgres://app:pw@db`, `https://token@host`.
  /:\/\/[^/?#\s]*@/,
  /\b(bearer|basic)\s+\S+/i,
  /\beyJ[\w-]*\.[\w-]+\.[\w-]*/,
  /-----BEGIN /,
  /\b(password|passwd|pwd|secret|token|accountkey|sharedaccesskey|api_?key|access_?key)\s*[=:]\s*\S/i,
  /\b(AKIA|ASIA|ghp_|gho_|ghs_|github_pat_|glpat-|npm_|xox[abposr]-|sk[-_]|rk_|AIza)[\w-]{8,}/,
];
/** One word long enough for a key. */
const LONG_WORD = /^[\w+/=-]{24,}$/;

class FieldDefaultsImpl implements FieldDefaults {
  of(field: string, env: string, initial: string): FieldDefault {
    if (this.isSecretName(field) || this.isSecretName(env)) {
      return { kind: 'hidden' };
    }
    const source = ts.createSourceFile('a.ts', `(${initial})`, ts.ScriptTarget.Latest, false);
    const [statement] = source.statements;
    const read =
      statement !== undefined && ts.isExpressionStatement(statement)
        ? this._read(statement.expression, source)
        : undefined;
    if (read === undefined) {
      return { kind: 'code' };
    }
    return this.isSecret(read.value) ? { kind: 'hidden' } : { kind: 'value', value: read.value };
  }

  isSecretName(name: string): boolean {
    return SECRET_NAME.test(name);
  }

  hide(entries: readonly ManifestEntry[]): ManifestEntry[] {
    return entries.map((e) =>
      e.fields?.some((f) => this._isHidden(f)) === true
        ? { ...e, fields: e.fields.map((f) => (this._isHidden(f) ? this._hidden(f) : f)) }
        : e,
    );
  }

  private _hidden(field: ManifestField): ManifestField {
    return { ...field, initial: undefined, isInitialHidden: true };
  }

  private _isHidden({ name, initial, isSecret }: ManifestField): boolean {
    if (initial === undefined || /^undefined\b/.test(initial)) {
      return false;
    }
    // Code is looked at as it is written: `new Key('...')`, `build({ password: '...' })`.
    return (
      isSecret ||
      SECRET_TEXTS.some((t) => t.test(initial)) ||
      this._textsOf(initial).some((t) => this.isSecret(t) || (t !== '' && this.isSecretName(name)))
    );
  }

  /** The texts written in an initializer. */
  private _textsOf(initial: string): string[] {
    const texts: string[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddleOrTemplateTail(node)
      ) {
        texts.push(node.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile('a.ts', `(${initial})`, ts.ScriptTarget.Latest, false));
    return texts;
  }

  /** The value of a literal expression; `undefined` for code. */
  private _read(
    node: ts.Expression,
    source: ts.SourceFile,
  ): { readonly value: unknown } | undefined {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node)
    ) {
      return this._read(node.expression, source);
    }
    if (ts.isStringLiteralLike(node)) {
      return { value: node.text };
    }
    if (ts.isNumericLiteral(node)) {
      return { value: Number(node.text) };
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      return { value: node.kind === ts.SyntaxKind.TrueKeyword };
    }
    if (node.kind === ts.SyntaxKind.NullKeyword) {
      return { value: null };
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
      const value = this._read(node.operand, source)?.value;
      return typeof value === 'number' ? { value: -value } : undefined;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) {
      // `30 * 60 * 1000`.
      const left = this._read(node.left, source)?.value;
      const right = this._read(node.right, source)?.value;
      return typeof left === 'number' && typeof right === 'number'
        ? { value: left * right }
        : undefined;
    }
    if (ts.isArrayLiteralExpression(node)) {
      const items = node.elements.map((e) => this._read(e, source));
      return items.every((i) => i !== undefined) ? { value: items.map((i) => i.value) } : undefined;
    }
    if (ts.isObjectLiteralExpression(node)) {
      const parts: [string, unknown][] = [];
      for (const p of node.properties) {
        const value = ts.isPropertyAssignment(p) ? this._read(p.initializer, source) : undefined;
        if (value === undefined || p.name === undefined || ts.isComputedPropertyName(p.name)) {
          return undefined;
        }
        parts.push([p.name.text, value.value]);
      }
      return { value: Object.fromEntries(parts) };
    }
    return undefined;
  }

  isSecret(value: unknown): boolean {
    if (typeof value === 'string') {
      return (
        SECRET_TEXTS.some((t) => t.test(value)) ||
        (LONG_WORD.test(value) && /\d/.test(value) && /[a-z]/i.test(value))
      );
    }
    if (Array.isArray(value)) {
      return value.some((v) => this.isSecret(v));
    }
    return (
      typeof value === 'object' &&
      value !== null &&
      Object.entries(value).some(([key, v]) => SECRET_NAME.test(key) || this.isSecret(v))
    );
  }
}

/** Reads what may be said of a default. */
export const fieldDefaults: FieldDefaults = new FieldDefaultsImpl();
