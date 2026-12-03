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
 * comments), sentences split at `.`, `!` or `?` before a space, and each sentence into clauses at
 * `;` or `:`. No promise of the package (cli-678):
 *
 * - an instruction to the reader: a sentence that starts with `Never`, `Always` or a `Fix:` label,
 *   or a clause after `;` or `:` that starts with `never` or `always` (`...; never edit the
 *   generated file by hand`, `...: \`.native({ ca })\`, never \`rejectUnauthorized: false\``);
 * - advice to the reader after its subject, from there to the end of the clause: applications,
 *   services or you, then reading, taking, importing, installing or using something
 *   (`Applications import it from the /sdk entry and never install it themselves`, `Services read
 *   \`caller\`, never the headers`);
 * - `always` of a test run: a sentence about tests or a suite where `always` is followed by the
 *   databases it runs on `when ... is set` (`Tested with ...: the memory store always, MongoDB
 *   when its variables are set`);
 * - the definition of a `DeveloperError` (`a mistake in the code or its setup, never a runtime
 *   failure`) and of a test package (`never a dependency of production code`);
 * - `once` as "as soon as" (`once the connection is back`).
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
/** An instruction to the reader, not a promise of the package: `Never ...`, `Fix: ...`. */
const INSTRUCTION = /^(?:[-*]\s+|\d+\.\s+)?(?:\*\*)?(?:(?:never|always)\b|fix\b(?:\*\*)?:)/i;
/** Where a clause ends: `;` or `:` before whitespace. */
const CLAUSE_END = /[;:]\s+/;
/**
 * A clause after `;` or `:` that tells the reader what to do, `never` or `always` and a verb in
 * the imperative: `...; never edit it by hand`, `...: always read the stream to its end`. A clause
 * without the verb (`...; never the body of the answer`) still promises.
 */
const INSTRUCTION_CLAUSE =
  /^\s*(?:never|always)\s+(?:add|call|catch|change|drop|edit|give|import|install|keep|pass|put|read|rely|remove|return|set|throw|trust|use|write)\b/i;
/**
 * Advice to the reader after its subject, up to the end of the clause: `Applications import ...
 * and never install it themselves`, `...; applications never install it`, `Services read
 * \`caller\`, never the headers`.
 */
const READER_ADVICE =
  /(?:^[\s*-]*|\b(?:so|and|then)\s+)(?:applications|services|you)(?:\s*\/\s*(?:applications|services))?\s+(?:\([^)]*\)\s*)?(?:(?:never|always|only)\s+)?(?:read|take|import|install|use)\b/i;
/** A sentence about tests: `Tested with ...`, `The shared suite ...`, `webhookStoreSuite`. */
const TEST_MENTION = /\btested\b|\btests?\b|suite|\btest process\b/i;
/** `always` of a test run, beside the servers it runs on when they are set. */
const TEST_RUN_ALWAYS = /\balways\b(?=[^.]*\bwhen\b[^.]*\b(?:is|are)\s+set\b)/gi;
/** The definition of a `DeveloperError`: `a mistake in the code or its setup, never a runtime failure`. */
const DEVELOPER_ERROR_DEFINITION =
  /\ba mistake (?:in|of) the code or its setup,? never a runtime failure\b/gi;
/** The definition of a test package: `never a dependency of production code`. */
const TEST_PACKAGE_DEFINITION = /\bnever a dependency of production code\b/gi;
/** A test id of the leyyo `tst` rule: `core-t123`. */
const TEST_ID = /\b[a-z0-9]+-t\d+\b/;
/** What stands for a code span in the prose of a sentence. */
const CODE_MARK = '\uE001';
/** Where a sentence ends: `.`, `!` or `?` (after a closing mark) before whitespace. */
const SENTENCE_END = /(?<=[.!?][)`*"']?)\s+/;

class ReadmeGuaranteesImpl implements ReadmeGuarantees {
  find(text: string): ReadmeGuarantee[] {
    const found: ReadmeGuarantee[] = [];
    for (const block of this._blocks(text)) {
      for (const sentence of this._sentences(block.text)) {
        // A word inside a code span (`a.never.b`) is a name, not a promise; the mark keeps its
        // place, so a clause that starts with a code span never starts with the word after it.
        const prose = sentence.replace(/`[^`]*`/g, CODE_MARK);
        if (this._isPromise(prose, sentence) && !TEST_ID.test(sentence)) {
          found.push({ line: block.line, sentence });
        }
      }
    }
    return found;
  }

  /**
   * Whether the prose of a sentence (its code spans removed) promises a behavior: the phrases
   * that say `never` or `always` without a promise are removed, then each clause is tested.
   */
  private _isPromise(prose: string, sentence: string): boolean {
    if (INSTRUCTION.test(prose)) {
      return false;
    }
    let text = prose.replace(DEVELOPER_ERROR_DEFINITION, '').replace(TEST_PACKAGE_DEFINITION, '');
    if (TEST_MENTION.test(sentence)) {
      text = text.replace(TEST_RUN_ALWAYS, '');
    }
    return text.split(CLAUSE_END).some((clause, index) => {
      if (index > 0 && INSTRUCTION_CLAUSE.test(clause)) {
        return false;
      }
      const advice = READER_ADVICE.exec(clause);
      return PROMISE.test(advice === null ? clause : clause.slice(0, advice.index));
    });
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
