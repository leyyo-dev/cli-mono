import path from 'node:path';
import { formatType, parseType, type TypeNode } from '@leyyo/core';
import { Node, Project, SyntaxKind, type SourceFile } from 'ts-morph';

/** One type expression a codemod changes, or would change. */
export interface CodemodChange {
  /** The file, relative to the package. */
  readonly file: string;
  readonly line: number;
  readonly before: string;
  readonly after: string;
}

/** What a codemod found in a package. */
export interface CodemodResult {
  readonly changes: readonly CodemodChange[];
  /** The files written, absolute; empty without `isWrite`. */
  readonly files: readonly string[];
}

/** The built-ins that became formats, with the format each became. */
const FORMATS: Readonly<Record<string, string>> = {
  text: 'leyyo.core.PlainText',
  integer: 'leyyo.core.Integer',
};

/** The source and test files of a package; a codemod rewrites both. */
function filesOf(dir: string): readonly SourceFile[] {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
  });
  project.addSourceFilesAtPaths([
    `${dir}/src/**/*.ts`,
    `${dir}/test/**/*.ts`,
    `!${dir}/**/*.d.ts`,
    `!${dir}/src/assets/**`,
  ]);
  return project.getSourceFiles();
}

/** The decorators whose first argument is a type expression. */
const TYPE_DECORATORS: ReadonlySet<string> = new Set(['Field', 'Input', 'Output']);

/** The node with the built-ins `text` and `integer` written as their formats, at every level. */
function rewrite(node: TypeNode): TypeNode {
  switch (node.kind) {
    case 'ref': {
      const name = node.args.length === 0 ? (FORMATS[node.name] ?? node.name) : node.name;
      return { ...node, name, args: node.args.map((a) => rewrite(a)) };
    }
    case 'array':
      return { ...node, item: rewrite(node.item) };
    case 'tuple':
    case 'union':
    case 'intersection':
      return { ...node, items: node.items.map((i) => rewrite(i)) };
    case 'literal':
      return node;
  }
}

/** A string literal of a type expression: single quotes unless it holds one. */
function quoted(expression: string): string {
  return expression.includes("'") ? JSON.stringify(expression) : `'${expression}'`;
}

/**
 * The `formats` codemod (leyyo/cli-mono [15]): writes the built-ins `text` and `integer` of the
 * type expressions of `@Field`, `@Input` and `@Output` as the formats `leyyo.core.PlainText` and
 * `leyyo.core.Integer` (`'List<leyyo.core.PlainText>'` → `'List<leyyo.core.PlainText>'`), which cast the same way,
 * in the sources and the tests of the package. Other places that name them (`cast(x, 'leyyo.core.Integer')`) are left for the developer.
 */
export function rewriteFormats(
  dir: string,
  options: { readonly isWrite?: boolean } = {},
): CodemodResult {
  const changes: CodemodChange[] = [];
  const touched = new Set<SourceFile>();
  for (const file of filesOf(dir)) {
    for (const decorator of file.getDescendantsOfKind(SyntaxKind.Decorator)) {
      if (!TYPE_DECORATORS.has(decorator.getName())) {
        continue;
      }
      const [arg] = decorator.getArguments();
      if (
        arg === undefined ||
        !(Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))
      ) {
        continue;
      }
      const before = arg.getLiteralText();
      let after: string;
      try {
        after = formatType(rewrite(parseType(before)));
      } catch {
        continue; // not a type expression the core reads; leyyo fill reports it
      }
      if (after === formatType(parseType(before))) {
        continue;
      }
      changes.push({
        file: path.relative(dir, file.getFilePath()).split(path.sep).join('/'),
        line: decorator.getStartLineNumber(),
        before,
        after,
      });
      if (options.isWrite === true) {
        arg.replaceWithText(quoted(after));
        touched.add(file);
      }
    }
  }
  for (const file of touched) {
    file.saveSync();
  }
  return { changes, files: [...touched].map((f) => f.getFilePath()) };
}
