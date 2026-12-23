#!/usr/bin/env node
import './compile-cache.js';

// Imported after the cache is on, so it is read from there.
const { run } = await import('../dist/index.js');

process.exitCode = await run('all');
