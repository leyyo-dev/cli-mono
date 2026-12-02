import fs from 'node:fs';
import path from 'node:path';

/**
 * The warning of `leyyo-build manifest` on known defects (common-1598): an open `hot` item of the
 * shared to-do list names the package being built, and the package has no `limits.md` (nor
 * `docs/limits.md`) that tells its users what the defect breaks. The list lives in another
 * repository (leyyo/common-mono `docs/todo.md`), so it is read only from the path the build is
 * given (`LEYYO_BUILD_TODO_FILE`); without one the check is skipped, and a published package
 * never depends on that repository being next to it. A warning never fails the build.
 */
export interface LimitWarnings {
  /**
   * The warning lines for the package in `dir` against the to-do list in `todoFile`: none when no
   * file is given, the package has no name or has a `limits.md`, or no open `hot` item names it;
   * one line naming the ids of the items otherwise, and one line when `todoFile` does not exist.
   */
  of(dir: string, todoFile: string | undefined): readonly string[];

  /**
   * The ids of the open `hot` items of the to-do list `text` that name `packageName`: in its
   * scoped form (`@leyyo/graphql`) or its full name without `@` (`leyyo/graphql`), never as part
   * of a longer name (`@leyyo/graphql-ws`); an unscoped name counts only in backticks. An item is
   * its line `- [id][hot] ...` with the indented lines below it.
   */
  itemsOf(text: string, packageName: string): readonly string[];
}

/** The first line of an item of the to-do list: `- [common-1598][hot] ...`. */
const ITEM_HEAD = /^- \[([a-z][a-z0-9]*-\d+)\]\[([a-z]+)\]/;

/** The files a package writes its known limits to, as `llms.md` reads them. */
const LIMIT_FILES: readonly string[] = ['limits.md', 'docs/limits.md'];

class LimitWarningsImpl implements LimitWarnings {
  of(dir: string, todoFile: string | undefined): readonly string[] {
    if (todoFile === undefined || todoFile === '') {
      return [];
    }
    const name = this._nameOf(dir);
    if (name === undefined || LIMIT_FILES.some((f) => fs.existsSync(path.join(dir, f)))) {
      return [];
    }
    if (!fs.existsSync(todoFile)) {
      return [
        `warning: LEYYO_BUILD_TODO_FILE names ${todoFile}, which does not exist; the check of hot to-do items against limits.md is skipped.`,
      ];
    }
    const ids = this.itemsOf(fs.readFileSync(todoFile, 'utf8'), name);
    if (ids.length === 0) {
      return [];
    }
    return [
      `warning: open hot to-do item${ids.length === 1 ? '' : 's'} ${ids.join(', ')} of ${todoFile} name${ids.length === 1 ? 's' : ''} ${name}, which has no limits.md; write what the known defect breaks into limits.md until it is fixed.`,
    ];
  }

  itemsOf(text: string, packageName: string): readonly string[] {
    const pattern = this._patternOf(packageName);
    const ids: string[] = [];
    let current: { id: string; isHot: boolean; lines: string[] } | undefined;
    const close = (): void => {
      if (current?.isHot === true && pattern.test(current.lines.join('\n'))) {
        ids.push(current.id);
      }
      current = undefined;
    };
    for (const line of text.split('\n')) {
      const head = ITEM_HEAD.exec(line);
      if (head !== null) {
        close();
        current = { id: head[1] ?? '', isHot: head[2] === 'hot', lines: [line] };
      } else if (current !== undefined && /^\s+\S/.test(line)) {
        current.lines.push(line);
      } else if (line.trim() !== '') {
        // A heading, a paragraph or a line of no item ends the item.
        close();
      }
    }
    close();
    return ids;
  }

  /** The `name` of the package.json in `dir`, if it has one. */
  private _nameOf(dir: string): string | undefined {
    try {
      const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as unknown;
      const name =
        typeof json === 'object' && json !== null
          ? (json as Record<string, unknown>)['name']
          : undefined;
      return typeof name === 'string' && name !== '' ? name : undefined;
    } catch {
      return undefined;
    }
  }

  /** The pattern of a mention of `packageName` in the to-do list. */
  private _patternOf(packageName: string): RegExp {
    const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    if (!packageName.startsWith('@')) {
      return new RegExp(`\`${escape(packageName)}\``);
    }
    return new RegExp(`(?<![\\w/@.-])@?${escape(packageName.slice(1))}(?![\\w-])`);
  }
}

/** The known-defect warnings of the build: `limitWarnings.of(dir, todoFile)`. */
export const limitWarnings: LimitWarnings = new LimitWarningsImpl();
