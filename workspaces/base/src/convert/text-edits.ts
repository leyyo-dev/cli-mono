/** One change of a text: the range `[start, end)` replaced with `text`. */
interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** The order it was added in; equal positions keep it (the ends of regions the other way). */
  readonly rank: number;
}

/**
 * The changes of one source text, collected on the untouched text and applied together from its
 * end, so no position moves while they are collected. A change that overlaps one added before is
 * refused (`replace` answers `false`).
 */
export class TextEdits {
  readonly text: string;
  private readonly _edits: TextEdit[] = [];

  constructor(text: string) {
    this.text = text;
  }

  /** Whether any change was added. */
  get isEmpty(): boolean {
    return this._edits.length === 0;
  }

  /** Replaces `[start, end)`; `false` when it overlaps a change added before. */
  replace(start: number, end: number, text: string): boolean {
    const overlaps = this._edits.some(
      (e) => e.end > e.start && end > start && start < e.end && e.start < end,
    );
    if (overlaps) {
      return false;
    }
    this._edits.push({ start, end, text, rank: this._edits.length });
    return true;
  }

  /**
   * Inserts `text` at `pos`; insertions at one place keep the order they were added in, the ends
   * of regions (`isEnd`) the reverse one and before the others, so regions nest.
   */
  insert(pos: number, text: string, isEnd = false): void {
    const seq = this._edits.length + 1;
    this._edits.push({ start: pos, end: pos, text, rank: isEnd ? -seq : seq });
  }

  /** Removes `[start, end)`, with its line when nothing else stands on it. */
  remove(start: number, end: number): boolean {
    const lineStart = this.lineStartOf(start);
    const lineEnd = this.text.indexOf('\n', end);
    const before = this.text.slice(lineStart, start);
    const after = this.text.slice(end, lineEnd === -1 ? this.text.length : lineEnd);
    if (before.trim() === '' && after.trim() === '') {
      return this.replace(lineStart, lineEnd === -1 ? this.text.length : lineEnd + 1, '');
    }
    const spaces = /^[ \t]*/.exec(after)?.[0].length ?? 0;
    return this.replace(start, end + spaces, '');
  }

  /** Writes `lines` (without indentation) above the line of `pos`, indented like it. */
  above(pos: number, lines: readonly string[]): void {
    const indent = this.indentOf(pos);
    this.insert(this.lineStartOf(pos), lines.map((l) => `${indent}${l}\n`).join(''));
  }

  /**
   * Wraps the lines from the one of `start` to the one of `end` in `open` and `close` (without
   * indentation), indented like the line of `start`.
   */
  wrap(start: number, end: number, open: readonly string[], close: string): void {
    this.above(start, open);
    this.insert(this.lineEndOf(end), `\n${this.indentOf(start)}${close}`, true);
  }

  /** The position where the line of `pos` ends (its newline, or the end of the text). */
  lineEndOf(pos: number): number {
    const at = this.text.indexOf('\n', pos);
    return at === -1 ? this.text.length : at;
  }

  /** The position where the line of `pos` starts. */
  lineStartOf(pos: number): number {
    return this.text.lastIndexOf('\n', pos - 1) + 1;
  }

  /** The 1-based line of `pos`. */
  lineOf(pos: number): number {
    let line = 1;
    for (
      let at = this.text.indexOf('\n');
      at !== -1 && at < pos;
      at = this.text.indexOf('\n', at + 1)
    ) {
      line++;
    }
    return line;
  }

  /** The spaces and tabs the line of `pos` starts with. */
  indentOf(pos: number): string {
    const start = this.lineStartOf(pos);
    return /^[ \t]*/.exec(this.text.slice(start))?.[0] ?? '';
  }

  /** The text with every change applied. */
  apply(): string {
    // An insertion inside a replaced range (a mark on a parameter of a method written again)
    // moves to the line where that range starts, above it.
    const replaced = this._edits.filter((e) => e.end > e.start);
    const placed = this._edits.map((e) => {
      if (e.end !== e.start) {
        return e;
      }
      const outer = replaced.find((r) => r.start < e.start && e.start < r.end);
      if (outer === undefined) {
        return e;
      }
      const at = this.lineStartOf(outer.start);
      return { ...e, start: at, end: at };
    });
    const ordered = placed.sort((a, b) => b.start - a.start || b.end - a.end || b.rank - a.rank);
    let text = this.text;
    for (const edit of ordered) {
      text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    }
    return text;
  }
}
