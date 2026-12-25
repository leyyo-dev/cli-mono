import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { cli } from '@leyyo/cli';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** The docs of the site, a repository of its own; checked where it is cloned beside this one. */
const SITE = path.join(ROOT, '../site/src/data/cli');
/** Flags every command reads. */
const COMMON = ['registry', 'message', 'help'];

function filesOf(dir: string, isDoc: (file: string) => boolean): string[] {
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => isDoc(f) && !f.includes('node_modules') && !f.includes('dist'))
        .map((f) => path.join(dir, f))
    : [];
}

/** The flags written after `leyyo <command>` in a text, up to the next command or its end. */
function* flagsIn(text: string): Generator<readonly [string, string]> {
  for (const [, command = '', rest = ''] of text.matchAll(
    /\bleyyo ([a-z][a-z:-]*)((?:(?!\bleyyo |\bnp[mx] |&&)[^`\n;"|]){0,160})/g,
  )) {
    for (const [, flag = ''] of (rest.split(' -- ')[0] ?? '').matchAll(
      /(?<![\w-])--([a-z][a-z-]*)/g,
    )) {
      yield [command, flag];
    }
  }
}

describe('documented flags', () => {
  test('[cli-t1039] every flag a README, a fix text or the site gives a command is one it takes', () => {
    const declared = cli.flags('one');
    const unknown: string[] = [];
    let count = 0;
    const check = (command: string, flag: string, file: string): void => {
      const flags = declared[command];
      if (flags === undefined) {
        // Another tool, or a command that reads its flags itself (`generate`, `run`).
        return;
      }
      count++;
      if (!flags.includes(flag) && !COMMON.includes(flag)) {
        unknown.push(`leyyo ${command} --${flag} in ${path.relative(ROOT, file)}`);
      }
    };
    const files = [
      path.join(ROOT, 'README.md'),
      ...filesOf(path.join(ROOT, 'workspaces'), (f) => /README\.md$|\/src\/.*\.ts$/.test(f)),
      ...filesOf(SITE, (f) => f.endsWith('.ts')),
    ];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const [command, flag] of flagsIn(text)) {
        check(command, flag, file);
      }
      // The options of a page of the site: `{ name: '--dev', does: '...' }`.
      const page = file.startsWith(SITE) ? /\n {2}name: '([a-z-]+)'/.exec(text)?.[1] : undefined;
      for (const [, flag = ''] of page === undefined
        ? []
        : text.matchAll(/\{\s*name: '--([a-z][a-z-]*)/g)) {
        check(page ?? '', flag, file);
      }
    }
    assert.deepEqual([...new Set(unknown)], []);
    assert.ok(count > 40, `only ${String(count)} flags found`);
  });
});
