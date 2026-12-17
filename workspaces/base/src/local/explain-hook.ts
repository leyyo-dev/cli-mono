// The module `leyyo explain` puts before the entry of the application (`node --import`): it
// defines the task `cli.explain` in the application's core and does nothing in any other process.
import { explainTask } from './explain-task.ts';

await explainTask.install(process.env, process.argv, process.cwd());
