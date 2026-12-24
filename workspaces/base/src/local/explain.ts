import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { type Manifest, manifestRef, readManifest } from '@leyyo/cli-manifest';
import type { Shell } from '../shell.ts';
import { appTask } from './app-task.ts';
import { EXPLAIN_OUT, EXPLAIN_TASK } from './explain-task.ts';
import type {
  ExplainDecorator,
  ExplainField,
  ExplainOutcome,
  ExplainRule,
  ExplainStep,
  Explanation,
} from './explain-types.ts';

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
  const { app, answer } = appTask.run(shell, root, options, {
    command: 'explain',
    usage: `explain ${target}`,
    task: EXPLAIN_TASK,
    outVar: EXPLAIN_OUT,
    args: [target],
    reads: 'reads the registry of the built application',
  });
  const outcome = answer as ExplainOutcome;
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
  const isShared = (name: string): boolean =>
    manifest.sameNames?.some((s) => s.name === name && s.ref !== name) === true;
  /**
   * The references of a class and of its parents in the manifest, from their names at runtime. A
   * class with an FQN is found by it: its name may be the one of another class, here or in the
   * package it comes from. A shared name that cannot be told apart gets no place, never the other's.
   */
  const refsOf = (
    name: string,
    fqn: string | undefined,
    parents: readonly string[],
  ): readonly string[] => {
    const named = manifest.entries.filter((e) => e.name === name);
    const byFqn = fqn === undefined ? undefined : named.find((e) => e.fqn === fqn);
    const isOther = fqn !== undefined && named.some((e) => e.fqn !== undefined);
    let at =
      byFqn !== undefined
        ? manifestRef.ofObject(manifest, byFqn)
        : isShared(name) || isOther
          ? undefined
          : name;
    const refs = [at];
    for (const parent of parents) {
      const isAt = (o: { readonly name: string; readonly file: string }): boolean =>
        manifestRef.ofObject(manifest, o) === at;
      const written =
        manifest.entries.find((e) => isAt(e))?.parent ??
        usages.find((u) => isAt({ name: u.class, file: u.file }))?.parent;
      const found = manifestRef.resolve(written, manifest);
      at = !isShared(parent) ? parent : found?.name === parent ? found.ref : undefined;
      refs.push(at);
    }
    return refs.filter((r) => r !== undefined);
  };
  const atOf = (
    classes: readonly string[],
    decorator: string,
    member: string | undefined,
  ): string | undefined => {
    for (const cls of classes) {
      const usage = usages.find(
        (u) =>
          u.decorator === decorator &&
          u.member === member &&
          manifestRef.ofObject(manifest, { name: u.class, file: u.file }) === cls,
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
      const chain = refsOf(explanation.class, explanation.fqn, explanation.parents);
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
                    field(refsOf(t.name.slice(t.name.lastIndexOf('.') + 1), t.fqn, []), f),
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
      const chain = refsOf(explanation.class, explanation.fqn, explanation.parents);
      const [own] = refsOf(explanation.class, explanation.fqn, []);
      // Its entry when the manifest gives the class a role, else its first decorator.
      const entry =
        manifest.entries.find((e) => manifestRef.ofObject(manifest, e) === own) ??
        usages
          .filter(
            (u) =>
              u.member === undefined &&
              manifestRef.ofObject(manifest, { name: u.class, file: u.file }) === own,
          )
          .sort((a, b) => a.line - b.line)[0];
      return {
        ...explanation,
        ...(entry === undefined ? {} : { at: where(entry.file, entry.line) }),
        decorators: explanation.decorators.map(decorator(chain)),
      };
    }
    case 'field':
      return {
        ...explanation,
        field: field(refsOf(explanation.owner, explanation.fqn, []), explanation.field),
      };
  }
}
