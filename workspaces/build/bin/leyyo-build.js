#!/usr/bin/env node
import { runBuild } from '../dist/index.js';

process.exitCode = runBuild(process.argv.slice(2), process.cwd());
