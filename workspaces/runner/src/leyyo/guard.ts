import { packageGuard } from '@leyyo/core';

// Imported first by the entry point, so a second copy fails before @leyyo/cli loads again.
packageGuard.register('@leyyo/cli-runner');
