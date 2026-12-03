/** A block of variables to write into `.env`: the server they come from and their values. */
export interface EnvBlock {
  /** The header of the block (`ly-postgres (@leyyo/sql-postgres)`), a comment above its keys. */
  readonly title: string;
  readonly values: Readonly<Record<string, string>>;
}

/** What a merge into `.env` did. */
export interface EnvMerge {
  /** The new text of the file. */
  readonly text: string;
  /** The keys written: missing ones, and present ones that were empty. */
  readonly added: readonly string[];
  /** The keys kept although the catalog has another value: the developer set them. */
  readonly kept: readonly string[];
}

/** A line `KEY=value` (or `export KEY=value`) of a `.env` file. */
const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=(.*)$/;

/** The value of a line, without its quotes. */
function valueOf(raw: string): string {
  const text = raw.trim();
  const quote = text[0];
  if ((quote === '"' || quote === "'") && text.length > 1 && text.endsWith(quote)) {
    return text.slice(1, -1);
  }
  return text;
}

/** A value as it is written: in double quotes when it holds a space, `#` or a quote. */
function formatOf(value: string): string {
  return /[\s#"'`]/.test(value) ? `"${value.replace(/["\\]/g, '\\$&')}"` : value;
}

/** A variable of a `.env` file. */
export interface EnvLine {
  readonly key: string;
  /** The value, without its quotes. */
  readonly value: string;
  /** The line it stands on, from 1. */
  readonly line: number;
}

/** The variables of the text of a `.env` file, in their order; comments and blank lines skipped. */
export function readEnv(text: string): EnvLine[] {
  const found: EnvLine[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const match = LINE.exec(raw);
    if (match?.[1] !== undefined && !raw.trimStart().startsWith('#')) {
      found.push({ key: match[1], value: valueOf(match[2] ?? ''), line: index + 1 });
    }
  });
  return found;
}

/**
 * Merges variables into the text of a `.env` file without touching what the developer wrote:
 * comments, blank lines and the order stay; a missing key is appended under a comment of its
 * block, an empty one (`KEY=`) is filled where it stands, a key with another value is kept and
 * reported. A key given by two blocks is written once, by the first.
 */
export function mergeEnv(text: string, blocks: readonly EnvBlock[]): EnvMerge {
  // A CRLF file keeps its line ending; `LINE` ends in `(.*)$`, which stops before a `\r`.
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/);
  const present = new Map<string, { index: number; value: string }>();
  for (const variable of readEnv(text)) {
    present.set(variable.key, { index: variable.line - 1, value: variable.value });
  }
  const added: string[] = [];
  const kept: string[] = [];
  const seen = new Set<string>();
  const appended: string[] = [];
  for (const block of blocks) {
    const own: string[] = [];
    for (const [key, value] of Object.entries(block.values)) {
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const line = present.get(key);
      if (line === undefined) {
        own.push(`${key}=${formatOf(value)}`);
        added.push(key);
      } else if (line.value === '') {
        lines[line.index] = `${key}=${formatOf(value)}`;
        added.push(key);
      } else if (line.value !== value) {
        kept.push(key);
      }
    }
    if (own.length > 0) {
      appended.push('', `# leyyo dev: ${block.title}`, ...own);
    }
  }
  const all = lines.length === 0 ? appended.slice(1) : [...lines, ...appended];
  return { text: all.length === 0 ? '' : `${all.join(eol)}${eol}`, added, kept };
}
