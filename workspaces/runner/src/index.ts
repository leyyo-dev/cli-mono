import './leyyo/guard.ts';
import { logger } from '@leyyo/core';
import { cli } from '@leyyo/cli';
import { FetchProvider } from '@leyyo/http-fetch';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('Runner'));
let isFormatSet = false;
let isHttpAttached = false;

/**
 * Runs `leyyo` (`one`, the project of the current folder) or `leyyo-all` (`all`, every project
 * of the cluster) with the command line words; `help` lists the commands. Answers the exit code.
 */
export async function run(
  kind: 'one' | 'all',
  args: readonly string[] = process.argv.slice(2),
  pwd: string = process.cwd(),
): Promise<number> {
  if (!isFormatSet) {
    // A command line is read by a person: text lines, set once per process.
    logger.setFormat('text');
    isFormatSet = true;
  }
  if (!isHttpAttached) {
    // The engine calls HTTP services (the text server) through HttpClient of @leyyo/http; as the
    // application, the bin picks its provider: the fetch of Node.js, without a library.
    FetchProvider.create().attach();
    isHttpAttached = true;
  }
  const [first] = args;
  if (first === 'help' || first === '--help' || first === '-h') {
    log.info(kind === 'one' ? 'leyyo <command>' : 'leyyo-all <command>');
    for (const [command, description] of Object.entries(cli.help(kind))) {
      log.info(command, { description });
    }
    return 0;
  }
  try {
    await (kind === 'one' ? cli.one(args, pwd) : cli.all(args, pwd));
    return 0;
  } catch (e) {
    log.error('command failed', e);
    return 1;
  }
}
