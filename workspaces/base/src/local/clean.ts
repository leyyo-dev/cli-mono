import fs from 'node:fs';
import path from 'node:path';
import { projectWorkspaces } from '@leyyo/cli-manifest';

/**
 * Deletes the folder `name` (`dist`, `node_modules`) of the root and of every workspace of the
 * root package.json; answers the ones that were there, relative to `root`. With `isDryRun` nothing
 * is deleted.
 */
export function cleanFolders(
  root: string,
  name: 'dist' | 'node_modules',
  isDryRun = false,
): string[] {
  return [...new Set([root, ...projectWorkspaces.dirsOf(root)])]
    .map((dir) => path.join(dir, name))
    .filter((dir) => fs.existsSync(dir))
    .map((dir) => {
      if (!isDryRun) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return path.relative(root, dir);
    });
}
