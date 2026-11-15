import { vitestKit } from '@leyyo/test/vitest';

// Test workers write nothing to stdout. The default log writer of leyyo/core writes there, and
// Vitest captures only console output, not stdout; its own reports come from the main process,
// so they are not affected. Tests of a writer give it a stream of their own.
process.stdout.write = () => true;

// Every test file gets a temp folder of its own as `os.tmpdir()` (it reads TMPDIR at each call),
// so the folders its tests make (`fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-...'))`,
// `testKit.tempFolder`) are inside it, and it is removed with all of them when the file ends; a
// run cut short leaves its folder, swept a day later (`vitestKit.useTempRoot` of @leyyo/test).
// The commands the tests run through the shell of the CLI get NODE_COMPILE_CACHE inside it;
// without it they would fill the developer's own folder (~/.cache/leyyo/node-compile-cache).
vitestKit.useTempRoot(import.meta.url, { NODE_COMPILE_CACHE: 'node-compile-cache' });
