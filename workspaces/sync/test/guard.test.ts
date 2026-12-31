import { guardSuite } from '@leyyo/test/vitest';

guardSuite(3, '@leyyo/cli-sync', () => import('@leyyo/cli-sync'));
