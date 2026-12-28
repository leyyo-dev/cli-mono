#!/usr/bin/env node
import { config, envSource } from '@leyyo/core';
import { projectLint, runBuild } from '../dist/index.js';

// The settings of the build come from the environment only (`LEYYO_BUILD_*`): the `.env` and
// `config/` files of the folder belong to the package being built, never to its build.
// The config only serves an optional warning (`LEYYO_BUILD_TODO_FILE`): a key of the environment that
// does not load (another tool's log level, say) never fails a build; the check is then skipped.
try {
  config.load({ sources: [envSource()] });
} catch {
  // left unloaded: runBuild skips the checks that read the config
}
const [command, ...rest] = process.argv.slice(2);
// `lint` waits for processes of its own; an argument it does not know falls to the usage.
process.exitCode =
  command === 'lint' && rest.every((arg) => arg === '--fix')
    ? await projectLint.run(process.cwd(), { isFix: rest.length > 0 })
    : runBuild(process.argv.slice(2), process.cwd());
