import './guard.ts';
import { logger } from '@leyyo/core';
import { cli } from '@leyyo/cli';

const log = logger.named('leyyo.cli');
let isFormatSet = false;

/**
 * Runs `leyyo` (`one`, the project of the current folder) or `leyyo-all` (`all`, every project
 * of the cluster) with the command line words; `help` lists the commands. Answers the exit code.
 */
export function run(
  kind: 'one' | 'all',
  args: readonly string[] = process.argv.slice(2),
  pwd: string = process.cwd(),
): number {
  if (!isFormatSet) {
    // A command line is read by a person: text lines, set once per process.
    logger.setFormat('text');
    isFormatSet = true;
  }
  const [first] = args;
  if (first === 'help' || first === '--help' || first === '-h') {
    log.info(kind === 'one' ? 'leyyo <command>' : 'leyyo-all <command>', cli.help(kind));
    return 0;
  }
  try {
    if (kind === 'one') {
      cli.one(args, pwd);
    } else {
      cli.all(args, pwd);
    }
    return 0;
  } catch (e) {
    log.error('command failed', e);
    return 1;
  }
}
