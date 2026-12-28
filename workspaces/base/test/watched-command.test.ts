import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { spawnGuarded } from '../src/local/watched-command.ts';

/** Whether the process `pid` is still there. */
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits until `check` holds, up to `timeoutMs`; answers whether it held. */
const waitFor = async (check: () => boolean, timeoutMs = 10_000): Promise<boolean> => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (check()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
};

describe('the guard of leyyo extract --watch --run (cli-460)', () => {
  test(
    '[cli-t533] a watch gone without a stop takes its server with it; a command that ends ends the guard with its code',
    { timeout: 30_000 },
    async () => {
      const dir = testKit.tempFolder({
        // A server that ignores SIGTERM and never ends on its own, started by a shell that stays.
        'server.cjs': `process.on('SIGTERM', () => undefined);
require('node:fs').writeFileSync(require('node:path').join(__dirname, 'pid'), String(process.pid));
setInterval(() => undefined, 1000);
`,
      }).path;
      const pidFile = path.join(dir, 'pid');
      const guard = spawnGuarded(`node server.cjs && true`, dir, process.env);
      assert.ok(
        await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== ''),
      );
      const server = Number(fs.readFileSync(pidFile, 'utf8'));
      assert.ok(isAlive(server));
      // The watch killed with SIGKILL: its end of the pipe closes, as here.
      guard.stdio[3]?.destroy();
      assert.ok(await waitFor(() => !isAlive(server)), 'the server outlived the watch');

      const ended = spawnGuarded('exit 3', dir, process.env);
      const code = await new Promise<number | null>((resolve) => ended.on('exit', resolve));
      assert.equal(code, 3);
      ended.stdio[3]?.destroy();
    },
  );
});
