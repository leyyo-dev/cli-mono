import { fileURLToPath } from 'node:url';
import { packageAssets } from '@leyyo/core';

// The types `leyyo extract` wrote for the application (src/assets/leyyo/types.json); a test runs no
// src/main.ts, so its assets are named here.
packageAssets.useAppDir(fileURLToPath(new URL('src/assets', import.meta.url)));
