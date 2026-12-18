import { CronerProvider } from '@leyyo/scheduler-croner';

// The jobs are timed in this process by croner. Their runs are kept in memory: enough for one pod
// while you work and in the tests, refused at a start in production. A service of several pods
// keeps them in a shared store; README.md, "Production", shows the lines.
CronerProvider.create().attach();
