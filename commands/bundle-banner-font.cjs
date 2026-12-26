'use strict';
// Replaces dist/local/banner-font.js, which imports `figlet`, with one module that holds figlet's
// engine and the Terrace font: `figlet` is a development dependency of the package (nvl-1063).
const path = require('node:path');
const esbuild = require('esbuild');

// Run in the folder of leyyo/cli (workspaces/base), by its build.
const file = path.join(process.cwd(), 'dist', 'local', 'banner-font.js');
esbuild.buildSync({
  entryPoints: [file],
  outfile: file,
  allowOverwrite: true,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  legalComments: 'inline',
  logLevel: 'warning',
});
