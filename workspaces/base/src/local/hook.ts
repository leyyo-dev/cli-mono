import fs from 'node:fs';
import path from 'node:path';
import type { Shell } from '../shell.ts';
import { tryGit } from './git.ts';

/** The pre-commit hook every leyyo project has (leyyo rule `ver`). */
export const PRE_COMMIT = '#!/bin/sh\nexec leyyo guard\n';

/**
 * Sets up the commit guard of a project: writes `.githooks/pre-commit` when it is missing or
 * old, and points git to `.githooks`. Outside a git checkout nothing happens. Answers whether it
 * wrote the hook.
 */
export function installGuard(shell: Shell, root: string): boolean {
  if (tryGit(shell, root, 'rev-parse', '--is-inside-work-tree') !== 'true') {
    return false;
  }
  const file = path.join(root, '.githooks', 'pre-commit');
  const isOld = !fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== PRE_COMMIT;
  if (isOld) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, PRE_COMMIT, { mode: 0o755 });
  }
  shell.run('git', ['config', 'core.hooksPath', '.githooks'], root);
  return isOld;
}
