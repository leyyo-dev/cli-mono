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
 * - `once` as "as soon as" (`once the connection is back`, `only once the signature is enabled`)
 *   and `at once` as "at the same time" (`100 at once per connection`);
 * - advice in the imperative, at the start of a sentence or of a clause after `;` or `:`
 *   (`Use a Redis that keeps its data, never the cache's Redis`, `...; run it from a command,
 *   never on connect`) and a `Relied on:` line, which cites the documentation of a vendor;
 * - the rule of the `request` scope for `native` (`belongs to the request that reads it and is
 *   never kept in a field or across requests`), which tells the reader how to hold it.
 *
 * - `never` as a frequency or an answer, at the end of a clause (`some once a week, some never`,
 *   `or never`), a past event told (`it never did`, `the week never fell`), `never` in a condition
 *   or a relative clause (`a process that never goes idle`, `although the rows never run`), and the
 *   rules of a repository's own method (`numbers never change`, `never published`);
 * - `once more`, which counts nothing.
 *
 * `e.g.` and `i.e.` never end a sentence, so the subject before them stays with the clause.
 */
export interface ReadmeGuarantees {
  /** The guarantee sentences of a Markdown text that carry no test id, in their order. */
  find(text: string): ReadmeGuarantee[];
  /** The same for `README.md` of `dir`; none when it has no README. */
  findIn(dir: string): ReadmeGuarantee[];
}

/** A promise in a sentence: `never`, `always`, or something done once. */
const PROMISE =
  /\b(?:never|always)\b|\b(?:exactly|at most|at least|only|runs?|ran|delivers?|delivered|handles?|handled)\s+once\b(?!\s+(?:the|its|their|this|that|a|an|it|they|more)\b)|(?<!\bat\s)\bonce\s+(?:per|across|within)\b/i;
/** An instruction to the reader, not a promise of the package: `Never ...`, `Fix: ...`. */
const INSTRUCTION =
  /^(?:[-*]\s+|\d+\.\s+)?(?:\*\*)?(?:(?:never|always)\b|fix\b(?:\*\*)?:|relied on\b)/i;
/**
 * Advice in the imperative at the start of a sentence or of a clause: `Use ...`, `Keep ...`,
 * `run it from a command, never on connect`. The third person (`Runs once`, `Uses`) still promises.
 */
const IMPERATIVE =
  /^(?:[-*]\s+|\d+\.\s+)?(?:\*\*)?(?:use|run|keep|give|pass|register|close|put|call|install|import|read)\s+(?:it|them|both|a|an|the|one|its|your|keys|their|this|\uE001)/i;
/**
 * `never` that promises nothing of the package: a frequency or an answer at the end of a clause, a
 * past event, a condition or a relative clause, and the rules of a repository's own method.
 */
const NO_PROMISE_NEVER = [
  /\bnever(?=\s*(?:[,.;:)]|$))/gi,
  /\bnever\s+(?:did|was|were|had|fell|happened|came|went|got|showed|ran)\b/gi,
  /\b(?:although|though|if|when|whenever|unless|until|while|why)\s+(?:[\w\uE001'-]+\s+){0,3}?never\b/gi,
  /\b(?:a|an|any)\s+(?:\S+\s+){1,2}?that\s+(?:is\s+|are\s+)?never\b/gi,
  /\b(?:numbers|ids)\s+never\s+change\b/gi,
  /\bnever\s+(?:published|idle)\b/gi,
  /\bnever\s+an?\s+\w+\s+row\s+against\b/gi,
  // A state, not a behavior: `a store never opened finds ...`, `uploads never completed, ...`.
  /\bnever\s+\w+ed(?:\s+(?:nor|or)\s+\w+ed)?\b(?=\s*[,.;:)]|\s+(?:\w+s|is|are|has|have)\b)/gi,
  /\b\w+s\s+that\s+never\b/gi,
  /\b(?:would|could|might)\s+never\b/gi,
];
/**
 * What another system does, up to the end of its clause: Node.js, a standard, an SDK or a
 * library (`Node.js ends a process ...`, `JSON Schema has ... never ...`); no promise of the package.
 */
const THIRD_PARTY =
  /\b(?:Node(?:\.js|'s)|JSON Schema|the SDK|(?:the|its) library|KafkaJS|TypeORM|BullMQ|librdkafka|Stripe|Vonage)\b[^.;:]*?\b(?:never|always)\b/gi;
/** A signed request (SigV4 and the like): the protocol keeps the secret, not the package. */
const SIGNED_REQUEST = /\bsigned\b[^.;:]*?\bsecret(?: key)? never travels\b/gi;
/** The rule of the `request` scope for `native`: how the reader holds it, no promise. */
const REQUEST_SCOPE_RULE =
  /\bbelongs to the request that reads it and is never kept in a field or across requests\b/gi;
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
  /(?:^[\s*-]*|\b(?:so|and|then)\s+)(?:an application|a service|applications|services|you)(?:\s*\/\s*(?:applications|services))?\s+(?:\([^)]*\)\s*)?(?:(?:never|always|only)\s+)?(?:reads?|takes?|imports?|installs?|uses?)\b/i;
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
/** Where a sentence ends: `.`, `!` or `?` (after a closing mark) before whitespace, never after `e.g.` or `i.e.`. */
const SENTENCE_END = /(?<=[.!?][)`*"']?)(?<!\b(?:e\.g|i\.e)\.)\s+/;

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
    let text = prose
      .replace(DEVELOPER_ERROR_DEFINITION, '')
      .replace(TEST_PACKAGE_DEFINITION, '')
      .replace(REQUEST_SCOPE_RULE, '')
      .replace(SIGNED_REQUEST, '')
      .replace(THIRD_PARTY, (phrase) => phrase.replace(/\b(?:never|always)$/i, ''));
    for (const pattern of NO_PROMISE_NEVER) {
      text = text.replace(pattern, '');
    }
    if (TEST_MENTION.test(sentence)) {
      text = text.replace(TEST_RUN_ALWAYS, '');
    }
    return text.split(CLAUSE_END).some((clause, index) => {
      if ((index > 0 && INSTRUCTION_CLAUSE.test(clause)) || IMPERATIVE.test(clause.trim())) {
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
