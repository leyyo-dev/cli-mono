import './leyyo/guard.ts';
import { logger } from '@leyyo/core';
import { cli } from '@leyyo/cli';

const log = logger.named('leyyo.cli.Create');
let isFormatSet = false;

/**
 * Runs `npm create @leyyo <name> [flags]`: `leyyo new` of the leyyo command line, which creates
 * the application `<name>` in `pwd` (with `--mono` the monorepo `<name>-mono`). Answers the exit
 * code.
 */
export async function create(
  args: readonly string[] = process.argv.slice(2),
  pwd: string = process.cwd(),
): Promise<number> {
  if (!isFormatSet) {
    // A command line is read by a person: text lines, set once per process.
    logger.setFormat('text');
    isFormatSet = true;
  }
  try {
    await cli.one(['new', ...args], pwd);
    return 0;
  } catch (e) {
    log.error('create failed', e);
    return 1;
  }
}
