import { guardSuite } from '@leyyo/test/vitest';

guardSuite(2, '@leyyo/build', () => import('@leyyo/build'));
