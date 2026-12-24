// Starts `leyyo mcp` of the project's own @leyyo/cli-runner, so the tools answer for the versions
// installed there. Nothing is downloaded: a project without it gets a message, not a package.
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

// Claude Code names the project in CLAUDE_PROJECT_DIR; it promises no working directory.
const project = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());

/** The bin of the runner in the nearest node_modules, from the project upwards. */
function findBin() {
  for (let dir = project; ; dir = path.dirname(dir)) {
    const bin = path.join(dir, 'node_modules', '@leyyo', 'cli-runner', 'bin', 'leyyo.js');
    if (existsSync(bin)) {
      return bin;
    }
    if (dir === path.dirname(dir)) {
      return undefined;
    }
  }
}

const bin = findBin();
if (bin === undefined) {
  process.stderr.write(
    `No @leyyo/cli-runner in ${project}: run npm install, or npm install --save-dev @leyyo/cli-runner in a Leyyo project.\n`,
  );
  process.exitCode = 1;
} else {
  process.chdir(project);
  process.argv = [process.execPath, bin, 'mcp'];
  await import(pathToFileURL(bin).href);
}
