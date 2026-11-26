import fs from 'node:fs';
import path from 'node:path';
import { ConvertKeyItems, type ConvertKey } from './convert-key.ts';
import { ConvertKindItems, type ConvertKind } from './convert-kind.ts';
import { ConvertReasonItems, type ConvertReason } from './convert-reason.ts';

/** The tag every marker of `leyyo convert` starts with: one prefix, one search. */
export const CONVERT_TAG = 'leyyo-convert';
/** The record of a conversion, the source of truth, at the root of the converted project. */
export const CONVERT_JSON = 'leyyo-convert.json';
/** The report of a conversion for people, generated from `CONVERT_JSON`. */
export const CONVERT_MD = 'leyyo-convert.md';

/** The `> key: value` fields of an item, the same in the code and in `CONVERT_JSON`. */
export type ConvertFields = Partial<Readonly<Record<ConvertKey, string>>>;

/** One item of a conversion: a marker in the code (or a file that holds no comment) and its record. */
export interface ConvertItem extends ConvertFields {
  /** Unique in the project and never reused; `#N` in the code. */
  readonly id: number;
  readonly kind: ConvertKind;
  readonly reason?: ConvertReason;
  /** The file, relative to the project, where it is now (after a move). */
  readonly file: string;
  /** The line of its marker; for an item without one, the line it is about (`0`: the file). */
  readonly line: number;
  /** `false` for an item of a file that holds no comment (package.json, tsconfig.json). */
  readonly isMarked?: false;
  /** The summary of a `replaced` note (`14 changes: 6 fields, 3 routes, ...`). */
  readonly summary?: string;
  /** The changes a `replaced` note sums up, one per line of the source. */
  readonly changes?: readonly string[];
  /** The day it was closed (`YYYY-MM-DD`); an item without it is open. */
  readonly closedAt?: string;
}

/** `CONVERT_JSON`: every item of the conversions of a project, open and closed. */
export interface ConvertRecord {
  readonly version: 1;
  /** The framework the project came from. */
  readonly source: string;
  readonly items: readonly ConvertItem[];
}

/** A marker found in a file. */
export interface ConvertMarker {
  readonly id: number;
  /** `start` and `end` of a region, `note` of one line. */
  readonly role: 'start' | 'end' | 'note';
  readonly kind?: ConvertKind;
  readonly reason?: ConvertReason;
  readonly fields: ConvertFields;
  readonly summary?: string;
  /** The file, relative to the project. */
  readonly file: string;
  /** The 1-based line of its first line. */
  readonly line: number;
  /** The number of lines it takes (a start with its `>` lines). */
  readonly lines: number;
}

/** The kinds `leyyo convert clear` removes. */
export const NOTE_KINDS: ReadonlySet<ConvertKind> = new Set([
  'replaced',
  'new',
  'moved',
  'redundant',
]);
/** The open kinds in the order of the report. */
const OPEN_ORDER: readonly ConvertKind[] = [
  'manual',
  'review',
  'contract',
  'config',
  'unsupported',
  'unknown',
];
/** The open kinds `leyyo doctor` reports as errors; the others are warnings. */
export const ERROR_KINDS: ReadonlySet<ConvertKind> = new Set(['manual', 'unsupported', 'unknown']);

const KINDS: ReadonlySet<string> = new Set(ConvertKindItems);
const REASONS: ReadonlySet<string> = new Set(ConvertReasonItems);
const KEYS: ReadonlySet<string> = new Set(ConvertKeyItems);
const MARKER = /^[ \t]*(?:\/\/|#)[ \t]*leyyo-convert#(\d+):([a-z]+)(.*)$/;
const FIELD_LINE = /^[ \t]*(?:\/\/|#)[ \t]*>[ \t]*([a-z]+):[ \t]?(.*)$/;
const SKIPPED = new Set(['node_modules', 'dist', '.git', 'coverage', '.angular', '.cache']);
const SCANNED = /\.(?:[cm]?[jt]sx?|ya?ml)$/;

/** A value of a field on one line, without the separator of the one-line form. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').replaceAll(' > ', ' -> ').trim();
}

/** A text on one line, cut to 100 characters (`> was:` in the code; the JSON keeps all of it). */
export function shortText(text: string): string {
  const line = oneLine(text);
  return line.length > 100 ? `${line.slice(0, 97)}...` : line;
}

/** The fields of an item as `> key: value` parts, in the order of the keys. */
function fieldParts(fields: ConvertFields): string[] {
  return ConvertKeyItems.filter((k) => fields[k] !== undefined).map(
    (k) => `${k}: ${k === 'was' ? shortText(fields[k] ?? '') : oneLine(fields[k] ?? '')}`,
  );
}
/**
 * Writes and reads the markers of `leyyo convert`: `leyyo-convert#N:start <kind> [reason]` with
 * `> key: value` lines and `leyyo-convert#N:end` around code, and one-line notes
 * `leyyo-convert#N:<kind> [reason] > key: value > ...`.
 */
export interface ConvertMarkers {
  /** The comment of a file: `#` for YAML and `.env`, `//` for the rest. */
  commentOf(file: string): string;
  /** The lines that open a region, without indentation. */
  start(
    id: number,
    kind: ConvertKind,
    reason: ConvertReason | undefined,
    fields: ConvertFields,
    comment?: unknown,
  ): string[];
  /** The line that closes a region. */
  end(id: number, comment?: unknown): string;
  /** A one-line note. */
  note(
    id: number,
    kind: ConvertKind,
    reason: ConvertReason | undefined,
    fields: ConvertFields,
    summary?: string,
    comment?: unknown,
  ): string;
  /** The markers of a text. */
  parse(text: string, file: string): ConvertMarker[];
  /** The files of a project that may hold markers, relative: code, YAML and `.env` files. */
  files(dir: string): string[];
  /** Every marker of a project. */
  scan(dir: string): ConvertMarker[];
}

class ConvertMarkersImpl implements ConvertMarkers {
  commentOf(file: string): string {
    const base = path.basename(file);
    return /\.ya?ml$/.test(base) || base.startsWith('.env') ? '#' : '//';
  }

  start(
    id: number,
    kind: ConvertKind,
    reason: ConvertReason | undefined,
    fields: ConvertFields,
    comment = '//',
  ): string[] {
    return [
      `${comment} ${CONVERT_TAG}#${String(id)}:start ${kind}${reason === undefined ? '' : ` ${reason}`}`,
      ...fieldParts(fields).map((p) => `${comment} > ${p}`),
    ];
  }

  end(id: number, comment = '//'): string {
    return `${comment} ${CONVERT_TAG}#${String(id)}:end`;
  }

  note(
    id: number,
    kind: ConvertKind,
    reason: ConvertReason | undefined,
    fields: ConvertFields,
    summary?: string,
    comment = '//',
  ): string {
    const parts = [...(summary === undefined ? [] : [oneLine(summary)]), ...fieldParts(fields)];
    return `${comment} ${CONVERT_TAG}#${String(id)}:${kind}${reason === undefined ? '' : ` ${reason}`}${parts.map((p) => ` > ${p}`).join('')}`;
  }

  parse(text: string, file: string): ConvertMarker[] {
    // A file checked out with CRLF keeps `\r` on `split('\n')`, and `(.*)$` stops before it.
    const lines = text.split(/\r?\n/);
    const found: ConvertMarker[] = [];
    for (let index = 0; index < lines.length; index++) {
      const match = MARKER.exec(lines[index] ?? '');
      if (match === null) {
        continue;
      }
      const id = Number(match[1]);
      const tag = match[2] ?? '';
      const rest = match[3] ?? '';
      if (tag === 'end') {
        found.push({ id, role: 'end', fields: {}, file, line: index + 1, lines: 1 });
        continue;
      }
      if (tag !== 'start' && !KINDS.has(tag)) {
        continue;
      }
      const [head = '', ...parts] = rest.split(' > ');
      const words = head
        .trim()
        .split(/\s+/)
        .filter((w) => w !== '');
      const kind = (tag === 'start' ? words.shift() : tag) ?? '';
      if (!KINDS.has(kind)) {
        continue;
      }
      const reason = words[0] !== undefined && REASONS.has(words[0]) ? words[0] : undefined;
      const fields: Partial<Record<ConvertKey, string>> = {};
      let summary: string | undefined;
      for (const part of parts) {
        const field = /^([a-z]+):\s?(.*)$/.exec(part.trim());
        if (field !== null && KEYS.has(field[1] ?? '')) {
          fields[field[1] as ConvertKey] = field[2] ?? '';
        } else {
          summary = summary === undefined ? part.trim() : `${summary} > ${part.trim()}`;
        }
      }
      let taken = 1;
      if (tag === 'start') {
        for (let next = index + 1; next < lines.length; next++) {
          const field = FIELD_LINE.exec(lines[next] ?? '');
          if (field === null || !KEYS.has(field[1] ?? '')) {
            break;
          }
          fields[field[1] as ConvertKey] = field[2] ?? '';
          taken++;
        }
      }
      found.push({
        id,
        role: tag === 'start' ? 'start' : 'note',
        kind: kind as ConvertKind,
        ...(reason === undefined ? {} : { reason: reason as ConvertReason }),
        fields,
        ...(summary === undefined ? {} : { summary }),
        file,
        line: index + 1,
        lines: taken,
      });
    }
    return found;
  }

  files(dir: string): string[] {
    const found: string[] = [];
    const walk = (folder: string): void => {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const file = path.join(folder, entry.name);
        if (entry.isDirectory()) {
          if (!SKIPPED.has(entry.name)) {
            walk(file);
          }
        } else if (SCANNED.test(entry.name) || entry.name.startsWith('.env')) {
          found.push(path.relative(dir, file).split(path.sep).join('/'));
        }
      }
    };
    walk(dir);
    return found.sort();
  }

  scan(dir: string): ConvertMarker[] {
    return this.files(dir).flatMap((f) => {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      return text.includes(CONVERT_TAG) ? this.parse(text, f) : [];
    });
  }
}

/** The markers of `leyyo convert`. */
export const convertMarkers: ConvertMarkers = new ConvertMarkersImpl();

/** Whether an item is still open. */
export function isOpen(item: ConvertItem): boolean {
  return item.closedAt === undefined;
}

/** Reads `CONVERT_JSON` of a project; `undefined` when there is none. */
export function readConvertRecord(dir: string): ConvertRecord | undefined {
  const file = path.join(dir, CONVERT_JSON);
  if (!fs.existsSync(file)) {
    return undefined;
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as ConvertRecord;
}

/** Writes `CONVERT_JSON` and `CONVERT_MD` generated from it; answers both paths. */
export function writeConvertRecord(dir: string, record: ConvertRecord): string[] {
  const json = path.join(dir, CONVERT_JSON);
  const md = path.join(dir, CONVERT_MD);
  fs.writeFileSync(json, `${JSON.stringify(record, undefined, 2)}\n`);
  fs.writeFileSync(md, renderConvertRecord(record));
  return [json, md];
}

/** The day of today as `YYYY-MM-DD`. */
export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function countsOf(items: readonly ConvertItem[], kinds: readonly ConvertKind[]): string {
  return kinds
    .map((k) => [k, items.filter((i) => i.kind === k).length] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k} ${String(n)}`)
    .join(', ');
}

function itemLines(item: ConvertItem): string[] {
  const where = item.line > 0 ? `${item.file}:${String(item.line)}` : item.file;
  const head = `- **#${String(item.id)}** \`${where}\` ${item.kind}${item.reason === undefined ? '' : ` \`${item.reason}\``}${item.summary === undefined ? '' : `: ${item.summary}`}${item.closedAt === undefined ? '' : ` (closed ${item.closedAt})`}`;
  return [
    head,
    ...ConvertKeyItems.filter((k) => item[k] !== undefined).map(
      (k) => `  - ${k}: ${oneLine(item[k] ?? '')}`,
    ),
  ];
}

/**
 * `CONVERT_MD`: the counts per kind and reason, then the open work (manual, review), the
 * sections "Tell your clients" (contract), "Deploy" (config), "Leyyo lacks" (unsupported), "Not
 * understood" (unknown), "Removed" (redundant), the notes and what is closed.
 */
export function renderConvertRecord(record: ConvertRecord): string {
  const open = record.items.filter(isOpen);
  const closed = record.items.filter((i) => !isOpen(i));
  const openWork = open.filter((i) => !NOTE_KINDS.has(i.kind));
  const notes = open.filter((i) => NOTE_KINDS.has(i.kind));
  const lines = [
    '# leyyo convert',
    '',
    `Generated from \`${CONVERT_JSON}\` (the source of truth) by \`leyyo convert ${record.source}\`. Search \`${CONVERT_TAG}\` in the code to see every place. Only the developer closes the open kinds; \`leyyo convert clear\` removes the notes.`,
    '',
    `- Open: ${String(openWork.length)}${openWork.length === 0 ? '' : ` (${countsOf(openWork, OPEN_ORDER)})`}`,
    `- Notes: ${String(notes.length)}${notes.length === 0 ? '' : ` (${countsOf(notes, [...NOTE_KINDS])})`}`,
    `- Closed: ${String(closed.length)}`,
  ];
  const reasons = new Map<string, number>();
  for (const i of open) {
    if (i.reason !== undefined) {
      const key = `${i.kind} \`${i.reason}\``;
      reasons.set(key, (reasons.get(key) ?? 0) + 1);
    }
  }
  if (reasons.size > 0) {
    lines.push(
      '',
      '| Kind and reason | Count |',
      '| --- | --- |',
      ...[...reasons]
        .sort(
          ([a], [b]) =>
            kindRank(a.split(' ')[0] ?? '') - kindRank(b.split(' ')[0] ?? '') ||
            a.localeCompare(b, 'en'),
        )
        .map(([k, n]) => `| ${k} | ${String(n)} |`),
    );
  }
  const section = (title: string, items: readonly ConvertItem[]): void => {
    if (items.length > 0) {
      lines.push('', title, '');
      for (const i of [...items].sort(byPlace)) {
        lines.push(...itemLines(i));
      }
    }
  };
  const ofKind = (k: ConvertKind): ConvertItem[] => open.filter((i) => i.kind === k);
  if (ofKind('manual').length + ofKind('review').length > 0) {
    lines.push('', '## Open work');
    section('### Manual: not converted, the fix is known', ofKind('manual'));
    section('### Review: converted, the meaning may differ', ofKind('review'));
  }
  section('## Tell your clients (contract)', ofKind('contract'));
  section('## Deploy (config)', ofKind('config'));
  section('## Leyyo lacks (unsupported)', ofKind('unsupported'));
  section('## Not understood (unknown)', ofKind('unknown'));
  section('## Removed (redundant)', ofKind('redundant'));
  section(
    '## Notes (replaced, new, moved; `leyyo convert clear` removes them)',
    open.filter((i) => i.kind === 'replaced' || i.kind === 'new' || i.kind === 'moved'),
  );
  section('## Closed', closed);
  lines.push('');
  return lines.join('\n');
}

function kindRank(kind: string): number {
  const open = OPEN_ORDER.indexOf(kind as ConvertKind);
  return open === -1 ? OPEN_ORDER.length + ConvertKindItems.indexOf(kind as ConvertKind) : open;
}

function byPlace(a: ConvertItem, b: ConvertItem): number {
  return a.file.localeCompare(b.file, 'en') || a.line - b.line || a.id - b.id;
}
