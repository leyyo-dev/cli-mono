import fs from 'node:fs';
import path from 'node:path';
import { projectFiles } from '@leyyo/cli-manifest';
import type { Shell } from '../shell.ts';
import { tryGit } from './git.ts';

/** The hook of the leyyo rule `ver`, relative to the project. */
export const HOOK_FILE = '.githooks/pre-commit';

/** Whether the pre-commit hook of a project is the shared one (`projectFiles.hook`) and runs. */
export function isHookCurrent(root: string): boolean {
  const file = path.join(root, HOOK_FILE);
  return (
    fs.existsSync(file) &&
    fs.readFileSync(file, 'utf8') === projectFiles.hook &&
    (fs.statSync(file).mode & 0o111) !== 0
  );
}

/** Writes the pre-commit hook every leyyo project has. */
export function writeHook(root: string): void {
  const file = path.join(root, HOOK_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, projectFiles.hook);
  fs.chmodSync(file, 0o755);
}

/**
 * Sets up the commit guard of a project: writes `.githooks/pre-commit` when it is missing or
 * old, and points git to `.githooks`. Outside a git checkout nothing happens. Answers whether it
 * wrote the hook.
 */
export function installGuard(shell: Shell, root: string): boolean {
  if (tryGit(shell, root, 'rev-parse', '--is-inside-work-tree') !== 'true') {
    return false;
  }
  const isOld = !isHookCurrent(root);
  if (isOld) {
    writeHook(root);
  }
  shell.run('git', ['config', 'core.hooksPath', '.githooks'], root);
  return isOld;
}
