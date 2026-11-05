import path from 'node:path';
import type { Draft } from './draft.ts';
import type { Workspace } from './workspace.ts';

/** What a kind of `leyyo generate` gets: where to write, the name and the flags. */
export interface KindInput {
  readonly workspace: Workspace;
  readonly draft: Draft;
  /** The name as typed: `order-locked`, `OrderLocked`, `OrderLockedError`. */
  readonly name: string;
  /** The flags: `--parent conflict` → `parent: 'conflict'`, `--partial` → `partial: 'true'`. */
  readonly options: Readonly<Record<string, string | undefined>>;
  /** Notes for the developer, e.g. a dependency the new code needs. */
  readonly notes: string[];
}

/** A kind of `leyyo generate`: `error`, `dto`, `config`... */
export interface Kind {
  readonly description: string;
  /** Drafts its files; nothing is written until every kind of the run is done. */
  run(input: KindInput): void;
}

/** The folder a file goes to: `--dir <folder in src>`, otherwise `fallback` inside `src`. */
export function folderOf(input: KindInput, ...fallback: string[]): string {
  const dir = input.options['dir'];
  return dir === undefined ? input.workspace.src(...fallback) : input.workspace.src(dir);
}

/** Notes a package the generated code imports when the workspace does not depend on it. */
export function needs(input: KindInput, name: string): void {
  if (!input.workspace.uses(name) && !input.notes.some((n) => n.includes(name))) {
    input.notes.push(`add the dependency ${name}: npm i ${name} -w ${input.workspace.name}`);
  }
}

/**
 * Drafts the test of a generated file, `test/<file>.test.ts`, as one suite with the next free
 * number: `cases` are `[title, body lines]`.
 */
export function addTest(
  input: KindInput,
  file: string,
  title: string,
  imports: readonly string[],
  cases: readonly (readonly [string, readonly string[]])[],
  preamble: readonly string[] = [],
): void {
  const { workspace, draft } = input;
  const number = String(workspace.nextTestNumber(draft));
  const test = path.join(workspace.dir, 'test', `${path.basename(file, '.ts')}.test.ts`);
  const body = cases.map(([name, lines], index) =>
    [
      `  it('[${number}.1.${String(index + 1)}] ${name}', () => {`,
      ...lines.map((l) => `    ${l}`),
      '  });',
    ].join('\n'),
  );
  const lines = [
    `import { describe, expect, it } from 'vitest';`,
    ...imports.map((i) => i.replace('<self>', workspace.testSpecifier(test, file))),
    '',
    ...(preamble.length > 0 ? [...preamble, ''] : []),
    `describe('[${number}.1] ${title}', () => {`,
    body.join('\n\n'),
    '});',
    '',
  ];
  draft.create(test, lines.join('\n'));
}
