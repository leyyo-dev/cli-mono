import { enableCompileCache } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// Node.js keeps the compiled code of the CLI (TypeScript is most of it) for the next command, in
// the folder every tool the CLI starts uses (`cacheTool.compileCacheDir` of @leyyo/cli, not
// importable here: it would load what is to be cached). A NODE_COMPILE_CACHE set by the developer
// wins, since Node.js has turned it on by then; NODE_DISABLE_COMPILE_CACHE=1 turns it off.
const home = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
enableCompileCache(path.join(home, 'leyyo', 'node-compile-cache'));
