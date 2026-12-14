import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import type { Shell } from '../shell.ts';
import type { Draft } from './draft.ts';
import { sentenceOf } from './names.ts';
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
  /** Runs a tool the kind reads from (`buf build` of a `.proto`); none in some tests. */
  readonly shell?: Shell;
  /** A run that writes nothing (`--dry-run`): test ids never move the counter of the org. */
  readonly isDryRun?: boolean;
}

/** A kind of `leyyo generate`: `error`, `dto`, `config`... */
export interface Kind {
  readonly description: string;
  /** Writes into the root of a monorepo (a new workspace), not into a package. */
  readonly isRoot?: boolean;
  /** Drafts its files; nothing is written until every kind of the run is done. */
  run(input: KindInput): void;
}

/**
 * The folder a file goes to: `--dir <folder in src>`, otherwise `fallback` inside `src`.
 * @throws {DeveloperError} `leyyo.cli.generate.dir-outside` when `--dir` leads out of `src`, by
 * `..`, an absolute path or a symbolic link of a folder that exists.
 */
export function folderOf(input: KindInput, ...fallback: string[]): string {
  const dir = input.options['dir'];
  if (dir === undefined) {
    return input.workspace.src(...fallback);
  }
  const src = input.workspace.src();
  const folder = path.resolve(src, dir);
  if (!isInside(src, folder) || !isInside(realPathOf(src), realPathOf(folder))) {
    throw new DeveloperError('leyyo.cli.generate.dir-outside', `--dir ${dir} is outside src`, {
      dir,
      src,
      hint: 'Generated files go into the src folder of the workspace; a --dir that climbs out of it (.., an absolute path, a symbolic link) would write them anywhere.',
      fix: 'Give a folder relative to src: --dir orders/errors.',
    });
  }
  return folder;
}

/** Whether `child` is `parent` or a path below it. */
function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** The real path of `file`: of its deepest folder that exists, with the rest joined on. */
function realPathOf(file: string): string {
  const missing: string[] = [];
  let current = file;
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      return file;
    }
    missing.unshift(path.basename(current));
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...missing);
}

/** Notes a package the generated code imports when the workspace does not depend on it. */
export function needs(input: KindInput, name: string): void {
  if (!input.workspace.uses(name) && !input.notes.some((n) => n.includes(name))) {
    input.notes.push(`add the dependency ${name}: ${input.workspace.installOf(name)}`);
  }
}

/**
 * Drafts the test of a generated file, `test/<file>.test.ts`, as one suite titled without an id,
 * each case with the next free test id (`[velo-t2] ...`, `testIds`): `cases` are
 * `[title, body lines]`. In `imports`, `<self>` is where the test imports
 * the file from (the package name or its path) and `<rel:/abs/path>` the path of another file.
 */
export function addTest(
  input: KindInput,
  file: string,
  title: string,
  imports: readonly string[],
  cases: readonly (readonly [string, readonly string[]])[],
  preamble: readonly string[] = [],
  testName = path.basename(file, '.ts'),
): void {
  const { workspace, draft } = input;
  const ids = workspace.nextTestIds(draft, cases.length, input.isDryRun === true);
  const test = path.join(workspace.dir, 'test', `${testName}.test.ts`);
  const allLines = cases.flatMap(([, lines]) => lines);
  const body = cases.map(([name, lines], index) =>
    [
      `  test('[${ids[index] ?? ''}] ${name}', ${lines.some((l) => l.includes('await ')) ? 'async ' : ''}() => {`,
      ...lines.map((l) => `    ${l}`),
      '  });',
    ].join('\n'),
  );
  const lines = [
    // Tests assert with node:assert and testMatch of @leyyo/core/testing (the leyyo `tst` rule);
    // only a file snapshot, which node:assert has no form of, keeps Vitest's expect.
    `import { describe, ${allLines.some((l) => l.includes('expect(')) ? 'expect, ' : ''}test } from 'vitest';`,
    `import { strict as assert } from 'node:assert';`,
    ...(allLines.some((l) => l.includes('testMatch.'))
      ? [`import { testMatch } from '@leyyo/core/testing';`]
      : []),
    ...imports.map((i) =>
      i
        .replace('<self>', workspace.testSpecifier(test, file))
        .replace(/<rel:([^>]+)>/, (_, target: string) => workspace.specifier(test, target)),
    ),
    '',
    ...(preamble.length > 0 ? [...preamble, ''] : []),
    `describe('${title}', () => {`,
    body.join('\n\n'),
    '});',
    '',
  ];
  draft.create(test, lines.join('\n'));
}

/** The import of `src/namespace.ts` in a file. */
export function fqnImport(input: KindInput, file: string): string {
  return `import { FQN } from '${input.workspace.specifier(file, input.workspace.src('namespace.ts'))}';`;
}

/**
 * Names the classes of a generated file from the namespace of the package: `@Fqn(FQN)` right above
 * each `export class` line that has none, so the FQN is set before the stereotype decorator reads
 * it. `Fqn` joins the import of `@leyyo/core`, and the import of `src/namespace.ts` follows the
 * other imports.
 * @throws {DeveloperError} `leyyo.cli.generate.no-fqn` when the package has no `src/namespace.ts`.
 */
export function withFqn(input: KindInput, file: string, lines: readonly string[]): string[] {
  if (!lines.some((l) => l.startsWith('export class '))) {
    return [...lines];
  }
  input.workspace.fqnPrefix(input.draft);
  const out: string[] = [];
  for (const line of lines) {
    if (line.startsWith('export class ') && !isNamed(out)) {
      out.push('@Fqn(FQN)');
    }
    out.push(line);
  }
  if (!out.includes('@Fqn(FQN)')) {
    return out;
  }
  const core = out.findIndex((l) => l.endsWith(" from '@leyyo/core';"));
  const coreLine = out[core];
  if (coreLine === undefined) {
    out.unshift(`import { Fqn } from '@leyyo/core';`);
  } else if (!/[{ ,]Fqn[ ,}]/.test(coreLine)) {
    const names = /^import \{ (.*) \} from/.exec(coreLine)?.[1]?.split(', ') ?? [];
    out[core] = `import { ${[...names, 'Fqn'].sort().join(', ')} } from '@leyyo/core';`;
  }
  const namespaceImport = fqnImport(input, file);
  if (!out.includes(namespaceImport)) {
    out.splice(out.findLastIndex((l) => l.startsWith('import ')) + 1, 0, namespaceImport);
  }
  return out;
}

/** Whether the decorators right above the end of `lines` name the class already (`@Settings(FQN)`). */
function isNamed(lines: readonly string[]): boolean {
  for (
    let index = lines.length - 1;
    index >= 0 && lines[index]?.startsWith('@') === true;
    index--
  ) {
    if (NAMING.test(lines[index] ?? '')) {
      return true;
    }
  }
  return false;
}

/** The class decorators that take the namespace and name the class themselves. */
const NAMING = /^@(?:Fqn|Config|Settings|ErrorDef|Entity)\(FQN\b/;

/** A JSDoc line: the given text, or a sentence made of the words. */
export function docOf(input: KindInput, words: readonly string[]): string {
  return input.options['doc'] ?? `${sentenceOf(words)}.`;
}

/** The root key of the error texts of the package (`txt.1.2`): `<prefix>.error`. */
export function errorRoot(input: KindInput): string {
  return `${input.workspace.fqnPrefix(input.draft)}.error`;
}
