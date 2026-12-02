import fs from 'node:fs';
import path from 'node:path';

/** A sentence of a README that promises a behavior without naming the test that proves it. */
export interface ReadmeGuarantee {
  /** The line of the README where the sentence starts, from 1. */
  readonly line: number;
  /** The sentence, its whitespace collapsed. */
  readonly sentence: string;
}

/**
 * The guarantees of a README (common-1598, review 2): a sentence that says what a package
 * `never` or `always` does, or that something runs or arrives `once` (`exactly once`, `at most
 * once`, `runs once`, `once per ...`), is a promise a reader and a coding agent build on. Such a
 * sentence names the test that proves it, as a test id in the sentence (`(core-t123)`,
 * `[core-t123]`); `leyyo doctor` warns about the ones that do not, never failing.
 *
 * The check is cheap and textual: prose only (no code fences, tables, headings or HTML
 * comments), sentences split at `.`, `!` or `?` before a space; a sentence that starts with
 * `Never` or `Always` tells the reader what to do and is no promise of the package, and `once`
 * as "as soon as" (`once the connection is back`) is no promise either.
 */
export interface ReadmeGuarantees {
  /** The guarantee sentences of a Markdown text that carry no test id, in their order. */
  find(text: string): ReadmeGuarantee[];
  /** The same for `README.md` of `dir`; none when it has no README. */
  findIn(dir: string): ReadmeGuarantee[];
}

/** A promise in a sentence: `never`, `always`, or something done once. */
const PROMISE =
  /\b(?:never|always)\b|\b(?:exactly|at most|at least|only|runs?|ran|delivers?|delivered|handles?|handled)\s+once\b|\bonce\s+(?:per|across|within)\b/i;
/** An instruction to the reader, not a promise of the package. */
const INSTRUCTION = /^(?:[-*]\s+|\d+\.\s+)?(?:\*\*)?(?:never|always)\b/i;
/** A test id of the leyyo `tst` rule: `core-t123`. */
const TEST_ID = /\b[a-z0-9]+-t\d+\b/;
/** Where a sentence ends: `.`, `!` or `?` (after a closing mark) before whitespace. */
const SENTENCE_END = /(?<=[.!?][)`*"']?)\s+/;

class ReadmeGuaranteesImpl implements ReadmeGuarantees {
  find(text: string): ReadmeGuarantee[] {
    const found: ReadmeGuarantee[] = [];
    for (const block of this._blocks(text)) {
      for (const sentence of this._sentences(block.text)) {
        // A word inside a code span (`a.never.b`) is a name, not a promise.
        const prose = sentence.replace(/`[^`]*`/g, '');
        if (PROMISE.test(prose) && !INSTRUCTION.test(prose) && !TEST_ID.test(sentence)) {
          found.push({ line: block.line, sentence });
        }
      }
    }
    return found;
  }

  findIn(dir: string): ReadmeGuarantee[] {
    const file = path.join(dir, 'README.md');
    return fs.existsSync(file) ? this.find(fs.readFileSync(file, 'utf8')) : [];
  }

  /**
   * The prose of a Markdown text as blocks (a paragraph or a list item), each with the line it
   * starts on; code fences, tables, headings, quotes and HTML comments are left out.
   */
  private _blocks(text: string): { readonly line: number; readonly text: string }[] {
    const blocks: { line: number; text: string }[] = [];
    let current: { line: number; text: string } | undefined;
    let isFence = false;
    let isComment = false;
    const close = (): void => {
      if (current !== undefined) {
        blocks.push(current);
        current = undefined;
      }
    };
    for (const [index, raw] of text.split(/\r?\n/).entries()) {
      const line = raw.trim();
      if (line.startsWith('```') || line.startsWith('~~~')) {
        isFence = !isFence;
        close();
        continue;
      }
      if (isComment) {
        isComment = !line.includes('-->');
        continue;
      }
      if (line.startsWith('<!--')) {
        isComment = !line.includes('-->');
        close();
        continue;
      }
      const isSkipped =
        isFence || line === '' || /^(?:#|\||>|<)/.test(line) || /^[-*_]{3,}$/.test(line);
      if (isSkipped) {
        close();
        continue;
      }
      // A list item starts a block of its own.
      if (/^(?:[-*+]|\d+\.)\s/.test(line)) {
        close();
      }
      if (current === undefined) {
        current = { line: index + 1, text: line };
      } else {
        current.text = `${current.text} ${line}`;
      }
    }
    close();
    return blocks;
  }

  /** The sentences of a block, split where one ends; code spans are kept whole. */
  private _sentences(text: string): string[] {
    const spans: string[] = [];
    // A dot inside a code span (`a.b`, `leyyo.core.X`) never ends a sentence.
    const masked = text.replace(/`[^`]*`/g, (span) => {
      spans.push(span);
      return `\uE000${String(spans.length - 1)}\uE000`;
    });
    return masked
      .split(SENTENCE_END)
      .map((s) => s.replace(/\uE000(\d+)\uE000/g, (_m, i: string) => spans[Number(i)] ?? ''))
      .filter((s) => s !== '');
  }
}

/** The guarantee sentences of READMEs that name no test. */
export const readmeGuarantees: ReadmeGuarantees = new ReadmeGuaranteesImpl();
