// The module `leyyo explain` and the catalog of `leyyo mcp` put before the entry of the
// application (`node --import`): it defines the task the run asked for (`cli.explain`,
// `cli.catalog`) in the application's core and does nothing in any other process.
import { catalogTask } from './catalog-task.ts';
import { explainTask } from './explain-task.ts';

await explainTask.install(process.env, process.argv, process.cwd());
await catalogTask.install(process.env, process.argv, process.cwd());
