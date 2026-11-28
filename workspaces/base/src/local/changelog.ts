import fs from 'node:fs';
import path from 'node:path';

/** The changelog of a package, next to its package.json. */
export const CHANGELOG_FILE = 'CHANGELOG.md';

/** The title a new changelog starts with. */
const TITLE = '# Changelog';

/**
 * The changelog of a package (`docs/release.md` of leyyo/common-mono, "Changelog"): one
 * `CHANGELOG.md` per package, a section per version written from the commit message when the
 * version is raised. A person may edit the file; the tools only add the section of a new version
 * on top and never rewrite the others.
 */
export interface Changelog {
  /**
   * Adds `## <version> (<date>)` with `message` on top of the sections of `CHANGELOG.md` in `dir`
   * (made with the title `# Changelog` when missing); the text above the first section stays
   * above it. Nothing is written when the file has a section of `version` already, so a second
   * run for the same version adds nothing. The date is the local day of `now`, `YYYY-MM-DD`.
   * Answers whether the file changed.
   */
  add(dir: string, version: string, message: string, now?: Date): boolean;
  /**
   * Adds `CHANGELOG.md` to the `files` of the package.json in `dir` when the package lists its
   * `files` and the list does not name it, so npm packs it (npm packs it on its own only without
   * a `files` list). Answers whether the file changed.
   */
  addToFiles(dir: string): boolean;
}

class ChangelogImpl implements Changelog {
  add(dir: string, version: string, message: string, now: Date = new Date()): boolean {
    const file = path.join(dir, CHANGELOG_FILE);
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : `${TITLE}\n`;
    const lines = current.split('\n');
    const heading = `## ${version} `;
    if (lines.some((line) => line === `## ${version}` || line.startsWith(heading))) {
      return false;
    }
    const section = [`## ${version} (${this._dayOf(now)})`, '', ...this._body(message), ''];
    const first = lines.findIndex((line) => line.startsWith('## '));
    const above = first === -1 ? lines : lines.slice(0, first);
    const below = first === -1 ? [] : lines.slice(first);
    while (above.length > 0 && above.at(-1) === '') {
      above.pop();
    }
    const head = above.length === 0 ? [] : [...above, ''];
    const tail = below.length === 0 ? [] : below;
    const next = [...head, ...section, ...tail].join('\n').replace(/\n*$/, '\n');
    fs.writeFileSync(file, next);
    return true;
  }

  addToFiles(dir: string): boolean {
    const file = path.join(dir, 'package.json');
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return false;
    }
    const files = json['files'];
    if (!Array.isArray(files) || files.includes(CHANGELOG_FILE)) {
      return false;
    }
    json['files'] = [...(files as unknown[]), CHANGELOG_FILE];
    fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
    return true;
  }

  /** The lines of a commit message, without trailing spaces and blank lines at its ends. */
  private _body(message: string): string[] {
    const lines = message.split(/\r?\n/).map((line) => line.trimEnd());
    while (lines[0] === '') {
      lines.shift();
    }
    while (lines.length > 0 && lines.at(-1) === '') {
      lines.pop();
    }
    return lines;
  }

  /** The local day of a date, `YYYY-MM-DD`. */
  private _dayOf(date: Date): string {
    const pad = (value: number): string => String(value).padStart(2, '0');
    return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
}

/** The changelog of a package. */
export const changelog: Changelog = new ChangelogImpl();
