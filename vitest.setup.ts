import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

// Test workers write nothing to stdout. The default log writer of leyyo/core writes there, and
// Vitest captures only console output, not stdout; its own reports come from the main process,
// so they are not affected. Tests of a writer give it a stream of their own.
process.stdout.write = () => true;

// Every test file gets a temp folder of its own as `os.tmpdir()` (it reads TMPDIR at each call),
// so the folders its tests make (`fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-...'))`) are
// inside it, and it is removed with all of them when the file ends. The folder of the machine is
// never cleaned: only what this file made goes.
const outer = os.tmpdir();
const own = fs.mkdtempSync(path.join(outer, 'leyyo-test-'));
process.env['TMPDIR'] = own;

afterAll(() => {
  process.env['TMPDIR'] = outer;
  fs.rmSync(own, { recursive: true, force: true });
});
