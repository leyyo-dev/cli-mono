import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeveloperError } from '@leyyo/core';
import { type Manifest, readManifest } from '@leyyo/cli-manifest';
import { CliCommandError } from '../cli-command.error.ts';
import type { Shell } from '../shell.ts';
import { EXPLAIN_OUT, EXPLAIN_TASK } from './explain-task.ts';
import type {
  ExplainDecorator,
  ExplainField,
  ExplainOutcome,
  ExplainRule,
  ExplainStep,
  Explanation,
} from './explain-types.ts';
import { pickApp } from './start.ts';

/** How long the application may take to start and answer: 5 minutes. */
const EXPLAIN_TIMEOUT_MS = 300_000;
/** The lines of the application's output a failed run shows. */
const OUTPUT_LINES = 30;

/** What `leyyo explain` was given besides the target. */
export interface ExplainOptions {
  /** The application when the project has several (a folder or package name). */
  readonly workspace?: string;
  /** Builds the application first (its `build` script). */
  readonly isBuild?: boolean;
}

/**
 * What applies to a handler (`Class.method`), a class (`Class`, its name or FQN) or a field
 * (`Type.field`) of the application: its start script runs as the task `cli.explain` (the
 * bootstrap stage, the lock, nothing serves), which reads the registry and the container and
 * writes the answer; the places the decorators are written come from the manifest of its sources.
 * @throws {DeveloperError} `leyyo.cli.explain.no-target`, `leyyo.cli.explain.no-script`,
 * `leyyo.cli.explain.not-built`, `leyyo.cli.explain.no-answer`,
 * `leyyo.cli.explain.unknown-target`, and those of `pickApp`.
 * @throws {CliCommandError} when the application fails to start, with the end of its output.
 */
export function explain(
  shell: Shell,
  root: string,
  target: string,
  options: ExplainOptions = {},
): Explanation {
  if (target.trim() === '') {
    throw new DeveloperError('leyyo.cli.explain.no-target', 'leyyo explain needs a target', {
      hint: 'explain takes a handler (Class.method), a class (its name or FQN) or a field (Type.field).',
      fix: 'Name one: leyyo explain OrdersController.create, leyyo explain OrderService or leyyo explain OrderDto.total.',
    });
  }
  const app = pickApp(root, options.workspace, 'explain');
  const name = app.json.name ?? app.dir;
  const scripts = options.isBuild === true ? ['build', 'start'] : ['start'];
  const missing = scripts.filter((s) => app.json.scripts?.[s] === undefined);
  if (missing.length > 0) {
    throw new DeveloperError(
      'leyyo.cli.explain.no-script',
      `${name} has no ${missing.join(', ')} script`,
      {
        app: app.json.name,
        scripts: missing,
        hint: 'leyyo explain starts the built application with its start script (and builds it first with --build), as leyyo run does.',
        fix: `Add the missing scripts to the package.json of ${name}: start runs the built entry (node dist/main.js), build builds it.`,
      },
    );
  }
  if (options.isBuild !== true && !fs.existsSync(path.join(app.dir, 'dist'))) {
    throw new DeveloperError('leyyo.cli.explain.not-built', `${name} is not built`, {
      app: app.json.name,
      hint: 'leyyo explain reads the registry of the built application, so its dist folder must exist.',
      fix: `Build it first: leyyo explain ${target} --build (or npm run build in ${path.relative(root, app.dir) || '.'}).`,
    });
  }
  if (options.isBuild === true) {
    shell.run('npm', ['run', 'build'], app.dir);
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-explain-'));
  const out = path.join(folder, 'explain.json');
  try {
    try {
      // Captured: the log of the start stays out of the answer (and out of the JSON of --json).
      shell.capture('npm', ['run', 'start'], app.dir, EXPLAIN_TIMEOUT_MS, {
        ...process.env,
        LEYYO_TASK: EXPLAIN_TASK,
        LEYYO_TASK_ARGS: JSON.stringify([target]),
        [EXPLAIN_OUT]: out,
        NODE_OPTIONS: [process.env['NODE_OPTIONS'], `--import=${hookUrl()}`]
          .filter((o) => o !== undefined && o !== '')
          .join(' '),
      });
    } catch (e) {
      // A start that fails (a missing config key, a server that is down) gives no answer; its
      // output goes with the error, since the run was captured.
      // `from` would answer the shell's error as it is; this one names the task and its output.
      throw new CliCommandError({
        command: `npm run start (task ${EXPLAIN_TASK} ${target})`,
        project: app.dir,
        output: outputOf(e),
      });
    }
    if (!fs.existsSync(out)) {
      throw new DeveloperError(
        'leyyo.cli.explain.no-answer',
        `${name} ran but wrote no explanation`,
        {
          app: app.json.name,
          hint: 'The task cli.explain runs once the lifecycle of the application starts (lifecycle.start() of @leyyo/core) after the lock; an entry that never starts it, or a core without tasks, runs no task.',
          fix: 'Start the lifecycle in the entry of the application, update @leyyo/core, and check that the start script runs the entry with node (NODE_OPTIONS reaches it).',
        },
      );
    }
    const outcome = JSON.parse(fs.readFileSync(out, 'utf8')) as ExplainOutcome;
    if (outcome.kind === 'not-found') {
      const matches = outcome.matches.length > 0 ? `; close: ${outcome.matches.join(', ')}` : '';
      throw new DeveloperError(
        'leyyo.cli.explain.unknown-target',
        `${outcome.reason ?? `Nothing named ${target}`}${matches}`,
        {
          target,
          matches: outcome.matches,
          hint: 'explain takes a handler (Class.method, a method with an endpoint decorator), a class (its name or FQN) or a field (Type.field) the application loads; a lazy class is known once a unit loaded it.',
          fix:
            outcome.matches.length > 0
              ? `Use one of them: leyyo explain ${outcome.matches[0] ?? ''}.`
              : 'Check the spelling and that the entry of the application imports the class.',
        },
      );
    }
    return locate(outcome, manifestOf(app.dir), path.relative(root, app.dir));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/** The module `node --import` loads before the entry: the built one beside this file. */
function hookUrl(): string {
  const self = fileURLToPath(import.meta.url);
  const ext = path.extname(self);
  return new URL(`./explain-hook${ext}`, import.meta.url).href;
}

/**
 * The last lines the failed run wrote: the `stdout` and `stderr` of the error of the shell, read
 * also where a wrapping error keeps them (its `sensitive` fields, its causes).
 */
function outputOf(e: unknown, depth = 0): string | undefined {
  if (e === null || typeof e !== 'object' || depth > 4) {
    return undefined;
  }
  const record = e as {
    stdout?: unknown;
    stderr?: unknown;
    sensitive?: unknown;
    $causes?: unknown;
    cause?: unknown;
  };
  const text = [record.stdout, record.stderr]
    .map((v) => (typeof v === 'string' ? v : Buffer.isBuffer(v) ? v.toString('utf8') : ''))
    .join('\n')
    .trim();
  if (text !== '') {
    return text.split('\n').slice(-OUTPUT_LINES).join('\n');
  }
  const nested = [
    record.sensitive,
    ...(Array.isArray(record.$causes) ? (record.$causes as unknown[]) : []),
    record.cause,
  ];
  for (const next of nested) {
    const found = outputOf(next, depth + 1);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** The manifest of the application's sources; `undefined` when it cannot be read. */
function manifestOf(dir: string): Manifest | undefined {
  try {
    return readManifest(dir);
  } catch {
    // The places are an extra; the explanation stands without them.
    return undefined;
  }
}

/** The explanation with the places its decorators and its class are written. */
function locate(
  explanation: Explanation,
  manifest: Manifest | undefined,
  folder: string,
): Explanation {
  if (manifest === undefined) {
    return explanation;
  }
  const usages = manifest.usages ?? [];
  const where = (file: string, line: number): string =>
    `${path.posix.join(folder.split(path.sep).join('/'), file)}:${String(line)}`;
  const atOf = (
    classes: readonly string[],
    decorator: string,
    member: string | undefined,
  ): string | undefined => {
    for (const cls of classes) {
      const usage = usages.find(
        (u) => u.class === cls && u.decorator === decorator && u.member === member,
      );
      if (usage !== undefined) {
        return where(usage.file, usage.line);
      }
    }
    return undefined;
  };
  const decorator =
    (classes: readonly string[]) =>
    (d: ExplainDecorator): ExplainDecorator => {
      const at = atOf(classes, d.name, d.member);
      return at === undefined ? d : { ...d, at };
    };
  const rule =
    (classes: readonly string[], member: string) =>
    (r: ExplainRule): ExplainRule => {
      const at = r.source === 'decorator' ? atOf(classes, r.name, member) : undefined;
      return at === undefined ? r : { ...r, at };
    };
  const field = (classes: readonly string[], f: ExplainField): ExplainField => ({
    ...f,
    rules: f.rules.map(rule(classes, f.name)),
    pipes: f.pipes.map(rule(classes, f.name)),
    views: f.views.map(decorator(classes)),
    others: f.others.map(decorator(classes)),
  });
  switch (explanation.kind) {
    case 'handler': {
      const chain = [explanation.class, ...explanation.parents];
      const step = (s: ExplainStep): ExplainStep => {
        const at =
          s.scope === 'app'
            ? undefined
            : atOf(chain, s.name, s.scope === 'method' ? explanation.member : undefined);
        return at === undefined ? s : { ...s, at };
      };
      const types = (io: Explanation & { kind: 'handler' }, part: 'input' | 'output') => {
        const given = io[part];
        return given === undefined
          ? {}
          : {
              [part]: {
                ...given,
                types: given.types.map((t) => ({
                  ...t,
                  fields: t.fields.map((f) =>
                    field([t.name.slice(t.name.lastIndexOf('.') + 1)], f),
                  ),
                })),
              },
            };
      };
      const pipeline = explanation.pipeline.map(step);
      return {
        ...explanation,
        ...(explanation.host === undefined ? {} : { host: decorator(chain)(explanation.host) }),
        endpoints: explanation.endpoints.map(decorator(chain)),
        pipeline,
        security: {
          ...explanation.security,
          checks: pipeline.filter((s) => s.isSecurity),
          policies: explanation.security.policies.map(decorator(chain)),
        },
        ...types(explanation, 'input'),
        ...types(explanation, 'output'),
        interceptors: explanation.interceptors.map(decorator(chain)),
        decorators: explanation.decorators.map(decorator(chain)),
      };
    }
    case 'class': {
      const chain = [explanation.class, ...explanation.parents];
      // Its entry when the manifest gives the class a role, else its first decorator.
      const entry =
        manifest.entries.find((e) => e.name === explanation.class) ??
        usages
          .filter((u) => u.class === explanation.class && u.member === undefined)
          .sort((a, b) => a.line - b.line)[0];
      return {
        ...explanation,
        ...(entry === undefined ? {} : { at: where(entry.file, entry.line) }),
        decorators: explanation.decorators.map(decorator(chain)),
      };
    }
    case 'field':
      return { ...explanation, field: field([explanation.owner], explanation.field) };
  }
}
