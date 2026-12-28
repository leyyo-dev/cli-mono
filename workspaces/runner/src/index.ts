import './leyyo/guard.ts';
import { logger } from '@leyyo/core';
import { cli } from '@leyyo/cli';
import { FetchProvider } from '@leyyo/http-fetch';
import pkg from '../package.json' with { type: 'json' };
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('Runner'));
let isFormatSet = false;
let isHttpAttached = false;

/**
 * Runs `leyyo` (`one`, the project of the current folder) or `leyyo-all` (`all`, every project
 * of the cluster) with the command line words; `help` lists the commands, `--version` alone prints the
 * version of this package, the installed one. Answers the exit code.
 */
export async function run(
  kind: 'one' | 'all',
  args: readonly string[] = process.argv.slice(2),
  pwd: string = process.cwd(),
): Promise<number> {
  // Alone only: after a command it is a flag of that command, which refuses one it does not know.
  if (args.length === 1 && args[0] === '--version') {
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }
  if (!isFormatSet) {
    // A command line is read by a person: text lines, set once per process.
    logger.setFormat('text');
    isFormatSet = true;
  }
  if (!isHttpAttached) {
    // The engine calls HTTP services (`leyyo sync`) through HttpClient of @leyyo/http; as the
    // application, the bin picks its provider: the fetch of Node.js, without a library.
    FetchProvider.create().attach();
    isHttpAttached = true;
  }
  try {
    await (kind === 'one' ? cli.one(args, pwd) : cli.all(args, pwd));
    return 0;
  } catch (e) {
    log.error('command failed', e);
    return 1;
  }
}
