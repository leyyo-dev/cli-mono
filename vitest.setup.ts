import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';
import { testTemp } from './vitest.temp.ts';

// Test workers write nothing to stdout. The default log writer of leyyo/core writes there, and
// Vitest captures only console output, not stdout; its own reports come from the main process,
// so they are not affected. Tests of a writer give it a stream of their own.
process.stdout.write = () => true;

// Every test file gets a temp folder of its own as `os.tmpdir()` (it reads TMPDIR at each call),
// so the folders its tests make (`fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-...'))`,
// `testKit.tempFolder`) are inside it, and it is removed with all of them when the file ends. A
// run cut short (Ctrl-C, a crashed worker) skips `afterAll`, so the folders of this repository
// left a day ago or earlier are swept first. Nothing else of the machine's folder is touched.
const outer = os.tmpdir();
testTemp.sweep(outer);
const own = testTemp.create(outer);
process.env['TMPDIR'] = own;
// The commands the tests run through the shell of the CLI get NODE_COMPILE_CACHE; without it they
// would fill the developer's own folder (~/.cache/leyyo/node-compile-cache).
const compileCache = process.env['NODE_COMPILE_CACHE'];
process.env['NODE_COMPILE_CACHE'] = path.join(own, 'node-compile-cache');

afterAll(() => {
  process.env['TMPDIR'] = outer;
  if (compileCache === undefined) {
    delete process.env['NODE_COMPILE_CACHE'];
  } else {
    process.env['NODE_COMPILE_CACHE'] = compileCache;
  }
  fs.rmSync(own, { recursive: true, force: true });
});
