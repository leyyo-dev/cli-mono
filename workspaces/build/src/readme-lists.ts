import fs from 'node:fs';
import path from 'node:path';
import {
  configSections,
  dependencyManifests,
  manifestRef,
  packageReading,
  packageReference,
  readManifest,
  type ConfigSection,
  type ConfigSectionKey,
  type DeveloperErrorNote,
  type Manifest,
  type ManifestEntry,
} from '@leyyo/cli-manifest';
import { markdownTable } from './markdown-table.ts';

/** The marker before the lists in a README, on a line of its own. */
export const LISTS_START = '<!-- lists:start -->';
/** The marker after them. */
export const LISTS_END = '<!-- lists:end -->';

/** What `readmeLists` found or did for the README of a package. */
export interface ReadmeListsResult {
  /** The README, absolute. */
  readonly file: string;
  /**
   * - `none`: no README, or one without the markers, which is left alone;
   * - `broken`: the markers do not make one block (`reason`); left alone;
   * - `current`: the block is what the command writes;
   * - `stale`: it is not.
   */
  readonly state: 'none' | 'broken' | 'current' | 'stale';
  /** Why the markers are `broken`. */
  readonly reason?: string;
  /** The whole README with the block as it should be; missing without a block. */
  readonly text?: string;
  /** The rows that come, go and change, one line each: `+ KEY`, `- KEY`, `~ KEY Type: a -> b`. */
  readonly changes: readonly string[];
  /** The first line of every text a person wrote inside a generated section, which stays. */
  readonly kept: readonly string[];
  /** What the reader cannot tell, one line each: its rows are missing from the block. */
  readonly unread: readonly string[];
}

/**
 * The lists of a package in its README, between `<!-- lists:start -->` and `<!-- lists:end -->`:
 * the environment keys of its config sections, its error classes, the keys of the developer
 * errors it makes and its literals, all from the manifest and the readers of
 * `@leyyo/cli-manifest`, so `llms.md`, `leyyo list` and the README say the same.
 *
 * It writes the tables and the sentences that belong to them. Everything else inside the block
 * is a person's and is never lost: a section of its own (`## Notifications`) and the text before the
 * first section stay where they are, a paragraph, a list or a table inside a generated section
 * goes below what is generated there.
 */
export interface ReadmeLists {
  /**
   * The block of the package in `dir` compared with what it should be; nothing is written. With
   * `isInit` a README without the markers gets an empty block at its end first.
   */
  of(dir: string, isInit?: boolean): ReadmeListsResult;
}

/** The titles of the generated sections, in their order. */
const TITLES = ['Environment variables', 'Errors', 'Developer error codes', 'Literals'] as const;
type Title = (typeof TITLES)[number];

/** The tables of a generated section by their columns, of today and of the blocks before it. */
const GENERATED_TABLES: Readonly<Record<Title, readonly string[]>> = {
  'Environment variables': ['Key|Type|Default|Secret|Aliases'],
  Errors: ['Error|Status|Extends|Message', 'Error|Extends|Message'],
  'Developer error codes': ['Code|Message'],
  Literals: ['Type|List|Values', 'Literal|Values', 'Literal|Values|FQN'],
};

const NO_KEYS = 'None: the package reads no environment variable.';
const ON_DEMAND =
  'Read only when an instance is configured with the config of the driver (on demand)';
const ON_DEMAND_NAMED = `${ON_DEMAND}; an instance named other than \`main\` reads the same keys with its name after the prefix.`;
const NO_ERRORS = 'The package defines no error classes.';
const ERRORS = 'The error classes the package defines.';
const NO_CODES = 'The package defines no developer error codes.';
const CODES =
  'The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.';
const NO_LITERALS = 'The package defines no literals.';
/** The sentences the command writes: a paragraph that is one of them is not a person's. */
const SENTENCES: ReadonlySet<string> = new Set([
  NO_KEYS,
  ON_DEMAND_NAMED,
  NO_ERRORS,
  ERRORS,
  NO_CODES,
  CODES,
  NO_LITERALS,
]);
/** The sentence of a config section read on demand by something else than a named driver. */
const ON_DEMAND_SECTION =
  /^(?:`\w+`(?:, | and )?)+ (?:is|are) read only when something asks for (?:it|them) \(on demand\)\.$/;

/** The columns of the core's scalar types, as the blocks name them. */
const SCALARS: Readonly<Record<string, string>> = { PlainText: 'text', Integer: 'integer' };

/** The status of an error without one of its own: handlers answer a hidden 500. */
const DEFAULT_STATUS = '500';
/** The core's error of several errors: it takes its status from them. */
const MULTIPLE_ERROR = 'MultipleError';

/** How many messages of one developer error are written out. */
const MAX_MESSAGES = 3;
/** How many base classes of an error are followed. */
const MAX_PARENTS = 10;

/** A heading of the block with the lines below it; the text before the first has no title. */
interface Section {
  readonly title: string | undefined;
  readonly lines: readonly string[];
}

/** A generated section: its table, if it has rows, and the sentences around it. */
interface Generated {
  readonly intro?: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly note?: string;
  /** The start of a person's sentence that says what `intro` or `note` says, and more. */
  readonly replacedBy?: string;
}

class ReadmeListsImpl implements ReadmeLists {
  of(dir: string, isInit = false): ReadmeListsResult {
    const file = path.join(dir, 'README.md');
    const nothing = { file, changes: [], kept: [], unread: [] };
    if (!fs.existsSync(file)) {
      return { ...nothing, state: 'none' };
    }
    const old = fs.readFileSync(file, 'utf8');
    let text = old;
    const lines = text.split('\n');
    const starts = this._linesOf(lines, LISTS_START);
    const ends = this._linesOf(lines, LISTS_END);
    if (starts.length === 0 && ends.length === 0) {
      if (!isInit) {
        return { ...nothing, state: 'none' };
      }
      text = `${text.trimEnd()}\n\n${LISTS_START}\n\n${LISTS_END}\n`;
    } else if (starts.length !== 1 || ends.length !== 1 || (starts[0] ?? 0) > (ends[0] ?? 0)) {
      return {
        ...nothing,
        state: 'broken',
        reason: `${String(starts.length)} ${LISTS_START} and ${String(ends.length)} ${LISTS_END}; it needs one of each, the start first`,
      };
    }
    const at = text.split('\n');
    const start = this._linesOf(at, LISTS_START)[0] ?? 0;
    const end = this._linesOf(at, LISTS_END)[0] ?? 0;
    return packageReading.keep(dir, () => {
      const { block, changes, kept, unread } = this._block(dir, at.slice(start + 1, end));
      const next = [...at.slice(0, start + 1), '', ...block, '', ...at.slice(end)].join('\n');
      return {
        file,
        state: next === old ? 'current' : 'stale',
        text: next,
        changes,
        kept,
        unread,
      };
    });
  }

  /** The numbers of the lines that are `marker`, outside code fences. */
  private _linesOf(lines: readonly string[], marker: string): number[] {
    let isFence = false;
    return lines.flatMap((line, index) => {
      if (/^\s*(```|~~~)/.test(line)) {
        isFence = !isFence;
      }
      return !isFence && line.trim() === marker ? [index] : [];
    });
  }

  private _block(
    dir: string,
    lines: readonly string[],
  ): { block: string[] } & Pick<ReadmeListsResult, 'changes' | 'kept' | 'unread'> {
    const changes: string[] = [];
    const kept: string[] = [];
    const unread: string[] = [];
    const generated = this._generated(dir, unread);
    const sections = this._sectionsOf(lines);
    // A generated section the block lacks comes after the one before it.
    TITLES.forEach((title, index) => {
      if (!sections.some((s) => s.title === title)) {
        const before = sections.findIndex((s) => s.title === TITLES[index - 1]);
        const first = sections.findIndex((s) => TITLES.some((t) => t === s.title));
        const at = before !== -1 ? before + 1 : first !== -1 ? first : sections.length;
        sections.splice(at, 0, { title, lines: [] });
      }
    });
    const block = sections.flatMap((s) => {
      const title = TITLES.find((t) => t === s.title);
      if (title === undefined) {
        return [...(s.title === undefined ? [] : [`## ${s.title}`, '']), ...s.lines, ''];
      }
      return [
        `## ${title}`,
        '',
        ...this._write(title, generated[title], s.lines, changes, kept),
        '',
      ];
    });
    while (block.at(-1) === '') {
      block.pop();
    }
    while (block[0] === '') {
      block.shift();
    }
    return { block, changes, kept, unread };
  }

  /** The block cut at its `## ` headings, blank lines around each part removed. */
  private _sectionsOf(lines: readonly string[]): Section[] {
    const sections: { title: string | undefined; lines: string[] }[] = [
      { title: undefined, lines: [] },
    ];
    let isFence = false;
    for (const line of lines) {
      if (/^\s*(```|~~~)/.test(line)) {
        isFence = !isFence;
      }
      const title = isFence ? undefined : /^## (.+?)\s*$/.exec(line)?.[1];
      if (title === undefined) {
        sections.at(-1)?.lines.push(line);
      } else {
        sections.push({ title, lines: [] });
      }
    }
    return sections
      .map((s) => ({
        title: s.title,
        lines: s.lines
          .join('\n')
          .replace(/^\n+|\s+$/g, '')
          .split('\n'),
      }))
      .filter((s) => s.title !== undefined || s.lines.some((l) => l !== ''));
  }

  /** A generated section over what the block has in its place: its rows compared, its texts kept. */
  private _write(
    title: Title,
    generated: Generated,
    old: readonly string[],
    changes: string[],
    kept: string[],
  ): string[] {
    const own: string[] = [];
    const rows: { columns: string[]; cells: string[] }[] = [];
    for (const part of this._partsOf(old)) {
      const table = markdownTable.parse(part);
      if (table !== undefined && GENERATED_TABLES[title].includes(table.columns.join('|'))) {
        rows.push(
          ...table.rows.map((cells) => ({ columns: [...table.columns], cells: [...cells] })),
        );
      } else if (!this._isSentence(part)) {
        own.push(part);
        kept.push(`${title}: ${part.split('\n')[0] ?? ''}`);
      }
    }
    const full = { ...generated, rows: this._withMessages(title, generated, rows, kept) };
    changes.push(...this._changesOf(full, rows));
    const says = (sentence: string | undefined): string[] =>
      sentence === undefined ||
      own.some(
        (o) => generated.replacedBy !== undefined && this._flat(o).startsWith(generated.replacedBy),
      )
        ? []
        : [sentence];
    const parts = [
      ...says(generated.intro),
      ...(generated.rows.length === 0 ? [] : [markdownTable.render(full.columns, full.rows)]),
      ...says(generated.note),
      ...own,
    ];
    return parts.join('\n\n').split('\n');
  }

  /**
   * The rows with the message the block already has where the reader finds none: one that is
   * worked out at run time, which a person described.
   */
  private _withMessages(
    title: Title,
    generated: Generated,
    old: readonly { readonly columns: readonly string[]; readonly cells: readonly string[] }[],
    kept: string[],
  ): readonly (readonly string[])[] {
    const index = generated.columns.indexOf('Message');
    return generated.rows.map((cells) => {
      const before = old.find((o) => o.cells[0] === cells[0]);
      const message = before?.cells[before.columns.indexOf('Message')];
      if (index === -1 || cells[index] !== '' || message === undefined || message === '') {
        return cells;
      }
      kept.push(`${title}: the message of ${cells[0] ?? ''}: ${message}`);
      return cells.map((c, at) => (at === index ? message : c));
    });
  }

  /** The paragraphs, lists, tables and fences of a section: cut at blank lines outside a fence. */
  private _partsOf(lines: readonly string[]): string[] {
    const parts: string[][] = [[]];
    let isFence = false;
    for (const line of lines) {
      if (/^\s*(```|~~~)/.test(line)) {
        isFence = !isFence;
      }
      if (line.trim() === '' && !isFence) {
        parts.push([]);
      } else {
        parts.at(-1)?.push(line);
      }
    }
    return parts.filter((p) => p.length > 0).map((p) => p.join('\n'));
  }

  private _isSentence(part: string): boolean {
    const text = this._flat(part);
    return SENTENCES.has(text) || ON_DEMAND_SECTION.test(text);
  }

  private _flat(part: string): string {
    return part.replace(/\s+/g, ' ').trim();
  }

  /** What changes between the rows of the block and the generated ones, by their first cell. */
  private _changesOf(
    generated: Generated,
    old: readonly { readonly columns: readonly string[]; readonly cells: readonly string[] }[],
  ): string[] {
    const nameOf = (cells: readonly string[]): string => (cells[0] ?? '').replaceAll('`', '');
    const out: string[] = [];
    for (const cells of generated.rows) {
      const before = old.find((o) => nameOf(o.cells) === nameOf(cells));
      if (before === undefined) {
        out.push(`+ ${nameOf(cells)}`);
        continue;
      }
      generated.columns.forEach((column, index) => {
        // Rows of a table with other columns are compared by the columns both have.
        const from = before.columns.indexOf(column);
        const [a, b] = [before.cells[from], cells[index]];
        if (index > 0 && from !== -1 && a !== b) {
          out.push(
            `~ ${nameOf(cells)} ${column}: ${a === '' ? '(empty)' : (a ?? '')} -> ${b === '' ? '(empty)' : (b ?? '')}`,
          );
        }
      });
    }
    for (const { cells } of old) {
      if (!generated.rows.some((r) => nameOf(r) === nameOf(cells))) {
        out.push(`- ${cells.join(' | ')}`);
      }
    }
    return out;
  }

  private _generated(dir: string, unread: string[]): Readonly<Record<Title, Generated>> {
    const manifest = readManifest(dir);
    const others = dependencyManifests(dir);
    const exported = packageReference.exports(dir);
    return {
      'Environment variables': this._keys(dir, manifest, unread),
      Errors: this._errors(manifest, others, exported, unread),
      'Developer error codes': this._codes(dir, unread),
      Literals: this._literals(manifest, exported, unread),
    };
  }

  private _keys(dir: string, manifest: Manifest, unread: string[]): Generated {
    const columns = ['Key', 'Type', 'Default', 'Secret', 'Aliases'];
    const sections = configSections.of(dir, manifest);
    for (const s of sections) {
      unread.push(
        ...s.unread.map((base) => `the keys ${s.entry.name} takes from ${base} (${s.entry.file})`),
      );
    }
    const rows = sections.flatMap((s) =>
      s.keys.map((k) => [
        `\`${k.key}\``,
        this._typeOf(k),
        this._defaultOf(k),
        k.isSecret ? 'secret' : '',
        k.aliases.map((a) => `\`${a}\``).join(', '),
      ]),
    );
    if (rows.length === 0) {
      return { intro: NO_KEYS, columns, rows, replacedBy: NO_KEYS.slice(0, -1) };
    }
    const note = this._onDemandNote(sections, manifest);
    return { columns, rows, ...(note === undefined ? {} : { note, replacedBy: ON_DEMAND }) };
  }

  /** When the keys are read: a driver's per named instance, any other on-demand section's by itself. */
  private _onDemandNote(
    sections: readonly ConfigSection[],
    manifest: Manifest,
  ): string | undefined {
    const names = sections.filter((s) => s.entry.isOnDemand === true).map((s) => s.entry.name);
    if (names.length === 0) {
      return undefined;
    }
    if (names.length === sections.length && manifest.entries.some((e) => e.kind === 'driver')) {
      return ON_DEMAND_NAMED;
    }
    const list = names.map((n) => `\`${n}\``);
    const text = [list.slice(0, -1).join(', '), list.at(-1)].filter((t) => t !== '').join(' and ');
    return `${text} ${names.length === 1 ? 'is' : 'are'} read only when something asks for ${names.length === 1 ? 'it' : 'them'} (on demand).`;
  }

  /** `text | undefined`; a literal by its values, a string written in the type as it is read. */
  private _typeOf(key: ConfigSectionKey): string {
    const written = key.type ?? 'unknown';
    return written.replace(
      /'([^']*)'|[A-Za-z_@][\w./@#-]*/g,
      (word, literal: string | undefined) => {
        if (literal !== undefined) {
          return `\`${literal}\``;
        }
        const parsed = manifestRef.parse(word);
        const name = parsed.kind === 'expression' ? word : parsed.name;
        if (parsed.kind === 'fqn' && word === `leyyo.core.${name}` && SCALARS[name] !== undefined) {
          return SCALARS[name];
        }
        const entry =
          parsed.kind === 'expression'
            ? undefined
            : manifestRef.resolve(word, key.home, key.others)?.entry;
        return entry?.values !== undefined && ['literal', 'enum'].includes(entry.kind)
          ? entry.values.map((v) => `\`${v}\``).join(' | ')
          : name;
      },
    );
  }

  /** The default, or whether the key must be given; then the key it falls back to. */
  private _defaultOf(key: ConfigSectionKey): string {
    const own =
      key.isInitialHidden === true
        ? '(not shown)'
        : key.initial !== undefined
          ? `\`${this._valueOf(key.initial)}\``
          : key.isOptional
            ? '(optional)'
            : '(required)';
    return key.fallback === undefined ? own : `${own}, else \`${key.fallback}\``;
  }

  /** The value an initializer writes: `'tr'` as `tr`, `60_000` as `60000`; else as written. */
  private _valueOf(initial: string): string {
    const text = /^(['"`])((?:(?!\1)[^\\$])+)\1$/.exec(initial)?.[2];
    return (
      text ??
      (/^-?[\d_.]+$/.test(initial) ? initial.replaceAll('_', '') : initial.replace(/\s+/g, ' '))
    );
  }

  private _errors(
    manifest: Manifest,
    others: readonly Manifest[],
    exported: ReadonlyMap<string, readonly string[]>,
    unread: string[],
  ): Generated {
    const rows = this._public(manifest, 'error', exported).map((e) => {
      const parent = manifestRef.resolve(e.parent, manifest, others);
      const isForeign =
        parent?.package !== undefined &&
        parent.package !== manifest.package.name &&
        parent.package !== '@leyyo/core';
      const status = this._statusOf(e, manifest, others);
      if (status === undefined) {
        unread.push(`the status of ${e.name}: ${e.parent ?? 'its base class'} is not in reach`);
      }
      return [
        this._nameOf(e, manifest, exported),
        status ?? '',
        `\`${parent?.name ?? e.parent ?? ''}\`${isForeign ? ` (\`${parent.package}\`)` : ''}`,
        markdownTable.escape(e.message ?? ''),
      ];
    });
    return {
      intro: rows.length === 0 ? NO_ERRORS : ERRORS,
      columns: ['Error', 'Status', 'Extends', 'Message'],
      rows,
      ...(rows.length === 0 ? { replacedBy: NO_ERRORS.slice(0, -1) } : {}),
    };
  }

  /** The status of an error: its own, or the nearest of its bases; `undefined` when one is unknown. */
  private _statusOf(
    e: ManifestEntry,
    home: Manifest,
    others: readonly Manifest[],
    depth = 0,
  ): string | undefined {
    if (e.status !== undefined) {
      return String(e.status);
    }
    const parent = manifestRef.resolve(e.parent, home, others);
    if (parent?.name === 'BaseError') {
      return DEFAULT_STATUS;
    }
    if (parent?.name === MULTIPLE_ERROR) {
      return 'of its errors';
    }
    if (parent?.entry !== undefined && parent.manifest !== undefined) {
      return depth > MAX_PARENTS
        ? undefined
        : this._statusOf(parent.entry, parent.manifest, others, depth + 1);
    }
    // Manifests before the references of 2026-12-23 name a class of another package by its name.
    const named = others.flatMap((m) =>
      m.entries.filter((o) => o.kind === 'error' && o.isExported && o.name === e.parent),
    );
    return named.length === 1 && named[0]?.status !== undefined
      ? String(named[0].status)
      : undefined;
  }

  private _codes(dir: string, unread: string[]): Generated {
    unread.push(
      ...packageReference
        .unreadDeveloperErrors(dir)
        .map((u) => `the developer error code ${u.text} (${u.file}:${String(u.line)})`),
    );
    const rows = packageReference
      .developerErrors(dir)
      .map((e) => [`\`${e.key}\``, markdownTable.escape(this._messagesOf(e))]);
    return {
      intro: rows.length === 0 ? NO_CODES : CODES,
      columns: ['Code', 'Message'],
      rows,
      ...(rows.length === 0 ? { replacedBy: NO_CODES.slice(0, -1) } : {}),
    };
  }

  /** The messages of a key: a check of several options has one per option. */
  private _messagesOf(e: DeveloperErrorNote): string {
    const all = [e.message, ...(e.otherMessages ?? [])].filter((m) => m !== undefined);
    const more = all.length - MAX_MESSAGES;
    return [...all.slice(0, MAX_MESSAGES), ...(more > 0 ? [`${String(more)} more`] : [])].join(
      ' / ',
    );
  }

  private _literals(
    manifest: Manifest,
    exported: ReadonlyMap<string, readonly string[]>,
    unread: string[],
  ): Generated {
    const rows = this._public(manifest, 'literal', exported).map((e) => {
      if (e.values === undefined) {
        unread.push(`the values of ${e.name} (${e.file})`);
      }
      return [
        this._nameOf(e, manifest, exported),
        `\`${e.name}Items\``,
        (e.values ?? []).map((v) => `\`${v}\``).join(', '),
      ];
    });
    return {
      ...(rows.length === 0 ? { intro: NO_LITERALS, replacedBy: NO_LITERALS.slice(0, -1) } : {}),
      columns: ['Type', 'List', 'Values'],
      rows,
    };
  }

  /** The entries of a kind that an entry point of the package exports, in the manifest's order. */
  private _public(
    manifest: Manifest,
    kind: string,
    exported: ReadonlyMap<string, readonly string[]>,
  ): ManifestEntry[] {
    return manifest.entries.filter(
      (e) =>
        e.kind === kind &&
        e.isExported &&
        (exported.size === 0 || exported.has(e.name) || exported.has(`${e.name}Items`)),
    );
  }

  /** The name of an entry, with its module when the main entry point does not export it. */
  private _nameOf(
    e: ManifestEntry,
    manifest: Manifest,
    exported: ReadonlyMap<string, readonly string[]>,
  ): string {
    const modules = exported.get(e.name) ?? exported.get(`${e.name}Items`) ?? [];
    const [first] = modules;
    return first === undefined || modules.includes(manifest.package.name)
      ? `\`${e.name}\``
      : `\`${e.name}\` (from \`${first}\`)`;
  }
}

/** The lists of a package in its README. */
export const readmeLists: ReadmeLists = new ReadmeListsImpl();
