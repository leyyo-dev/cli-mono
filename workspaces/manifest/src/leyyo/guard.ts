import { packageGuard } from '@leyyo/core';

// Imported first by the entry point, so a second copy fails before it defines anything.
packageGuard.register('@leyyo/cli-manifest', import.meta.url);
