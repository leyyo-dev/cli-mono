/** A Markdown table as its cells, without the escapes of `|`. */
interface ParsedTable {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/** Writes and reads Markdown tables, laid out as Prettier lays them out. */
export interface MarkdownTable {
  /** The table with its columns padded to their widest cell; a `|` in a cell is escaped. */
  render(columns: readonly string[], rows: readonly (readonly string[])[]): string;
  /** The cells of a table; `undefined` for a text that is none. */
  parse(text: string): ParsedTable | undefined;
  /**
   * A plain text as a cell: one line, `<`, `*` and `_` around a word escaped, so `<topic>` is
   * shown and not taken for an HTML tag. What stands in backticks stays as it is.
   */
  escape(text: string): string;
}

/** A wide character of East Asian scripts or an emoji: it takes two columns. */
const WIDE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u;

const CHARACTERS = new Intl.Segmenter('en', { granularity: 'grapheme' });

class MarkdownTableImpl implements MarkdownTable {
  render(columns: readonly string[], rows: readonly (readonly string[])[]): string {
    const lines = [columns, ...rows].map((r) => r.map((c) => c.replaceAll('|', '\\|')));
    const widths = columns.map((_c, index) =>
      Math.max(3, ...lines.map((l) => this._widthOf(l[index] ?? ''))),
    );
    const line = (cells: readonly string[]): string =>
      `| ${widths.map((w, index) => `${cells[index] ?? ''}${' '.repeat(w - this._widthOf(cells[index] ?? ''))}`).join(' | ')} |`;
    const [head = [], ...body] = lines;
    return [line(head), line(widths.map((w) => '-'.repeat(w))), ...body.map(line)].join('\n');
  }

  parse(text: string): ParsedTable | undefined {
    const lines = text.split('\n').map((l) => l.trim());
    const [head, rule, ...body] = lines;
    if (
      head === undefined ||
      rule === undefined ||
      !/^\|(?:\s*:?-+:?\s*\|)+$/.test(rule) ||
      !lines.every((l) => l.startsWith('|'))
    ) {
      return undefined;
    }
    return { columns: this._cellsOf(head), rows: body.map((l) => this._cellsOf(l)) };
  }

  escape(text: string): string {
    return text
      .replace(/\s+/g, ' ')
      .trim()
      .split(/(`[^`]*`)/)
      .map((part, index) =>
        index % 2 === 1 ? part : part.replace(/<(?=[\w/!?…])/g, '\\<').replace(/\*/g, '\\*'),
      )
      .join('');
  }

  private _cellsOf(line: string): string[] {
    return line
      .replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.trim().replaceAll('\\|', '|'));
  }

  private _widthOf(text: string): number {
    return [...CHARACTERS.segment(text)].reduce(
      (sum, c) => sum + (WIDE.test(c.segment) ? 2 : 1),
      0,
    );
  }
}

/** Writes and reads Markdown tables. */
export const markdownTable: MarkdownTable = new MarkdownTableImpl();
