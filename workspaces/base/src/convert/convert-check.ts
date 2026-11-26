import fs from 'node:fs';
import path from 'node:path';
import {
  CONVERT_JSON,
  CONVERT_MD,
  convertMarkers,
  ERROR_KINDS,
  isOpen,
  NOTE_KINDS,
  readConvertRecord,
  today,
  writeConvertRecord,
  type ConvertItem,
  type ConvertMarker,
  type ConvertRecord,
} from './convert-record.ts';

/** A finding of the check of a conversion. */
export interface ConvertFinding {
  /** The file, relative to the project. */
  readonly file: string;
  readonly line: number;
  readonly message: string;
  /** A warning (review, contract, config, notes left) never fails `leyyo doctor`. */
  readonly isWarning: boolean;
  /** The item, when the finding is about one. */
  readonly id?: number;
}

/** What the check of a conversion found and recorded. */
export interface ConvertCheck {
  readonly findings: readonly ConvertFinding[];
  /** The items it marked closed in `leyyo-convert.json`: their marker is gone. */
  readonly closed: readonly number[];
}

/** What `leyyo convert clear` removed. */
export interface ConvertClear {
  /** The notes removed from the code. */
  readonly removed: readonly {
    readonly file: string;
    readonly line: number;
    readonly id: number;
  }[];
  /** The items marked closed. */
  readonly closed: readonly number[];
  /**
   * Whether `leyyo-convert.json` and `leyyo-convert.md` were deleted: nothing open is left and the
   * run writes (never on a dry run).
   */
  readonly isRecordDeleted: boolean;
  /** The open items left (manual, review, ...), by the developer to close. */
  readonly open: number;
}

/** The packages of `npm rm a b c` (or `leyyo add a b c`) in the fix of the `packages` item. */
function packagesOf(item: ConvertItem, command: 'npm rm' | 'leyyo add'): string[] {
  return (
    new RegExp(`${command} ([^;]+)`)
      .exec(item.fix ?? '')?.[1]
      ?.trim()
      .split(/\s+/) ?? []
  );
}

/** Whether an item without a marker is done: its packages are gone, its import rewritten. */
function isMarkerlessDone(dir: string, item: ConvertItem): boolean {
  if (item.reason === 'packages') {
    const file = path.join(dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    const deps = { ...pkg['dependencies'], ...pkg['devDependencies'] };
    // The converter removes the packages of NestJS itself; the Leyyo ones come with leyyo add.
    return (
      packagesOf(item, 'npm rm').every((p) => deps[p] === undefined) &&
      packagesOf(item, 'leyyo add').every((p) => deps[p] !== undefined)
    );
  }
  if (item.reason === 'outside-import') {
    const file = path.join(dir, item.file);
    return !fs.existsSync(file) || !fs.readFileSync(file, 'utf8').includes(item.was ?? '\0');
  }
  return false;
}

function where(file: string, line: number): string {
  return line > 0 ? `${file}:${String(line)}` : file;
}

/**
 * Checks the markers and the record of a conversion (`leyyo doctor`, `leyyo convert nest
 * --check`): every region has its start and end, every id is used once and is in
 * `leyyo-convert.json`; an item whose marker is gone (or, without a marker, whose work is done)
 * is marked closed there; open manual, unsupported and unknown items are errors, review,
 * contract and config warnings; with nothing open but notes left: "run leyyo convert clear".
 * `undefined` when the project has neither a record nor a marker.
 */
export function checkConvert(dir: string): ConvertCheck | undefined {
  const record = readConvertRecord(dir);
  const markers = convertMarkers.scan(dir);
  if (record === undefined && markers.length === 0) {
    return undefined;
  }
  const findings: ConvertFinding[] = [];
  const byId = new Map<number, ConvertMarker[]>();
  for (const m of markers) {
    const list = byId.get(m.id) ?? [];
    list.push(m);
    byId.set(m.id, list);
  }
  const known = new Map((record?.items ?? []).map((i) => [i.id, i]));
  for (const [id, list] of byId) {
    const starts = list.filter((m) => m.role === 'start');
    const ends = list.filter((m) => m.role === 'end');
    const notes = list.filter((m) => m.role === 'note');
    const first = list[0];
    const at = { file: first?.file ?? '', line: first?.line ?? 0, id };
    if (starts.length + notes.length > 1 || ends.length > 1) {
      findings.push({ ...at, isWarning: false, message: `#${String(id)} is used more than once` });
    } else if (starts.length !== ends.length) {
      findings.push({
        ...at,
        isWarning: false,
        message: `#${String(id)} has a ${starts.length === 0 ? 'end without its start' : 'start without its end'}`,
      });
    } else if (
      starts[0] !== undefined &&
      ends[0] !== undefined &&
      (starts[0].file !== ends[0].file || ends[0].line < starts[0].line)
    ) {
      findings.push({ ...at, isWarning: false, message: `#${String(id)} ends before it starts` });
    }
    if (!known.has(id)) {
      findings.push({
        ...at,
        isWarning: false,
        message: `#${String(id)} is not in ${CONVERT_JSON}; restore its item or remove the marker`,
      });
    }
  }
  const closed: number[] = [];
  const items = (record?.items ?? []).map((item): ConvertItem => {
    if (!isOpen(item)) {
      return item;
    }
    const found = byId.get(item.id)?.[0];
    const isGone = item.isMarked === false ? isMarkerlessDone(dir, item) : found === undefined;
    if (isGone) {
      closed.push(item.id);
      return { ...item, closedAt: today() };
    }
    if (found !== undefined && (found.file !== item.file || found.line !== item.line)) {
      return { ...item, file: found.file, line: found.line };
    }
    return item;
  });
  const open = items.filter((i) => isOpen(i) && !NOTE_KINDS.has(i.kind));
  for (const item of open) {
    findings.push({
      file: item.file,
      line: item.line,
      id: item.id,
      isWarning: !ERROR_KINDS.has(item.kind),
      message: `#${String(item.id)} ${item.kind}${item.reason === undefined ? '' : ` ${item.reason}`} is open: ${item.problem ?? item.why ?? item.clients ?? item.deploy ?? item.fix ?? ''}`,
    });
  }
  if (open.length === 0 && record !== undefined) {
    findings.push({
      file: CONVERT_JSON,
      line: 0,
      isWarning: true,
      message: 'the conversion is done; run leyyo convert clear',
    });
  }
  const isChanged = items.some((item, index) => item !== record?.items[index]);
  if (record !== undefined && isChanged) {
    writeConvertRecord(dir, { ...record, items });
  }
  return { findings, closed };
}

/** The finding as one line: where, then what. */
export function renderConvertFinding(f: ConvertFinding): string {
  return `${where(f.file, f.line)}  ${f.message}`;
}

/**
 * `leyyo convert clear`: removes the notes (replaced, new, moved, redundant) from the code and
 * marks them closed; when no open item is left (manual, unsupported, unknown, review, contract,
 * config) it deletes `leyyo-convert.json` and `leyyo-convert.md` too (git keeps them). The open
 * kinds are never touched. Without `isWrite` nothing is written.
 */
export function clearConvert(
  dir: string,
  options: { readonly isWrite?: boolean } = {},
): ConvertClear {
  const isWrite = options.isWrite === true;
  if (isWrite) {
    // Items whose markers the developer removed are closed first.
    checkConvert(dir);
  }
  const record: ConvertRecord = readConvertRecord(dir) ?? { version: 1, source: 'nest', items: [] };
  const markers = convertMarkers
    .scan(dir)
    .filter((m) => m.role === 'note' && m.kind !== undefined && NOTE_KINDS.has(m.kind));
  const removed = markers.map((m) => ({ file: m.file, line: m.line, id: m.id }));
  if (isWrite) {
    const byFile = new Map<string, Set<number>>();
    for (const m of markers) {
      const lines = byFile.get(m.file) ?? new Set<number>();
      lines.add(m.line);
      byFile.set(m.file, lines);
    }
    for (const [file, lines] of byFile) {
      const full = path.join(dir, file);
      const text = fs.readFileSync(full, 'utf8');
      // The file keeps its own line ending (a CRLF checkout stays CRLF).
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      fs.writeFileSync(
        full,
        text
          .split(/\r?\n/)
          .filter((_, index) => !lines.has(index + 1))
          .join(eol),
      );
    }
  }
  const noted = new Set(markers.map((m) => m.id));
  const closed: number[] = [];
  const items = record.items.map((item): ConvertItem => {
    if (isOpen(item) && (noted.has(item.id) || NOTE_KINDS.has(item.kind))) {
      closed.push(item.id);
      return { ...item, closedAt: today() };
    }
    return item;
  });
  const open = items.filter(isOpen).length;
  // A dry run deletes nothing (cli-33): the record is deleted only by a run that writes.
  const isRecordDeleted = isWrite && open === 0;
  if (isWrite) {
    if (isRecordDeleted) {
      fs.rmSync(path.join(dir, CONVERT_JSON), { force: true });
      fs.rmSync(path.join(dir, CONVERT_MD), { force: true });
    } else if (closed.length > 0) {
      writeConvertRecord(dir, { ...record, items });
    }
  }
  return { removed, closed, isRecordDeleted, open };
}
