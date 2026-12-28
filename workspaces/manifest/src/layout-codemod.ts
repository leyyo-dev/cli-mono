import fs from 'node:fs';
import path from 'node:path';
import { ts } from 'ts-morph';
import type { CodemodChange, CodemodResult } from './codemod.ts';
import { FQN_CALLEES, sourceNames } from './names.ts';
import { packageNamespace } from './package-namespace.ts';
import { projectLayout } from './project-layout.ts';

/** The class decorators whose FQN is `FQN` alone when the class has the name (`leyyo/fqn-short-form`). */
const CLASS_NAMERS: ReadonlySet<string> = new Set(['Fqn', 'Config', 'Settings', 'Entity']);
/** Other calls that name something by its FQN, by the last part of the callee, with the argument. */
const NAMED_CALLS: Readonly<Record<string, number>> = { named: 0, setFqn: 1 };
/** An FQN of a class or a definition: lowercase groups, then a PascalCase name. */
const FQN_TEXT = /^([a-z][\w-]*(?:\.[a-z][\w-]*)+)\.([A-Z][\w$]*)$/;
/** The key of a developer error or warning: its groups say the namespace too. */
const KEY_TEXT = /^([a-z][\w]*(?:\.[a-z][\w]*)+)\.[a-z][a-z0-9-]*$/;

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** A source file of the package with its new text. */
interface Draft {
  /** Relative to the package, with `/`. */
  readonly file: string;
  readonly source: ts.SourceFile;
  readonly edits: Edit[];
  needsFqn: boolean;
}

/** A place where an FQN is typed as a string. */
interface Typed {
  readonly node: ts.StringLiteralLike;
  /** The class a decorator names with it. */
  readonly className: string | undefined;
  /** Whether it surely names something of this package: a decorator or a `define...` call. */
  readonly isDefinition: boolean;
}

/**
 * The `layout` codemod (cli-1085, `fil.2`): moves what leyyo itself reads or writes in a package to
 * `src/leyyo/` (`namespace.ts`, `guard.ts`, the generated modules in `gen/`) and points every
 * relative import to the new places, in the sources and the tests; writes the namespace file of a
 * package that uses the core and has none; and writes the FQNs typed by hand in the sources as
 * `FQN.of('Name')` (`FQN` alone on the class of that name).
 *
 * No FQN changes: a missing namespace takes the prefix the package's own FQNs have already, then
 * the one of its error keys, and only a package without any gets one of its name. FQNs of other
 * packages and of `@leyyo/core` itself, type expressions (`@Field('leyyo.core.PlainText')`) and error keys stay strings. A second run
 * finds nothing.
 */
export function moveLayout(
  dir: string,
  options: { readonly isWrite?: boolean } = {},
): CodemodResult {
  if (!usesCore(dir)) {
    return { changes: [], files: [] };
  }
  const moves = movesOf(dir);
  const drafts = draftsOf(dir);
  const changes: CodemodChange[] = [];
  for (const [from, to] of moves) {
    changes.push({ file: from, line: 1, before: from, after: to });
  }
  const target = projectLayout.current.namespace;
  const current = packageNamespace.of(dir);
  const currentFile = packageNamespace.fileOf(dir);
  const prefix = current?.prefix ?? prefixOf(dir, drafts);
  // A package with several namespace files is left as it is: leyyo doctor names them.
  const isMissing = currentFile === undefined && packageNamespace.filesOf(dir).length === 0;
  if (prefix !== undefined && isMissing) {
    changes.push({ file: target, line: 1, before: '', after: `defineNamespace('${prefix}')` });
  }
  // The core builds the namespaces: its modules load before its own FQN exists, so they keep texts.
  const isCore = isCorePackage(dir);
  if (!isCore && prefix !== undefined && (isMissing || currentFile !== undefined)) {
    for (const draft of drafts) {
      if (draft.file.startsWith('src/') && draft.file !== currentFile) {
        writeFqns(draft, prefix, changes);
      }
    }
  }
  const namespaceFile = isMissing
    ? target
    : currentFile === undefined
      ? undefined
      : (moves.get(currentFile) ?? currentFile);
  const texts = new Map<string, string>();
  for (const draft of drafts) {
    const to = moves.get(draft.file) ?? draft.file;
    pointImports(dir, draft, to, moves);
    if (draft.needsFqn && namespaceFile !== undefined) {
      importFqn(draft, to, namespaceFile);
    }
    if (draft.edits.length > 0 || to !== draft.file) {
      texts.set(to, applied(draft));
    }
  }
  if (prefix !== undefined && isMissing) {
    texts.set(target, namespaceText(prefix));
  }
  if (options.isWrite !== true) {
    return { changes, files: [] };
  }
  for (const from of moves.keys()) {
    fs.rmSync(path.join(dir, from));
  }
  const files: string[] = [];
  for (const [file, text] of texts) {
    const absolute = path.join(dir, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, text);
    files.push(absolute);
  }
  return { changes, files };
}

/** Whether the package is built on the core; a types-only package has no namespace file. */
function usesCore(dir: string): boolean {
  const file = path.join(dir, 'package.json');
  if (!fs.existsSync(file) || !fs.existsSync(path.join(dir, 'src'))) {
    return false;
  }
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    name?: string;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
  return (
    json.name === '@leyyo/core' ||
    json.dependencies?.['@leyyo/core'] !== undefined ||
    json.peerDependencies?.['@leyyo/core'] !== undefined
  );
}

/** Whether `dir` is `@leyyo/core` itself. */
function isCorePackage(dir: string): boolean {
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
    name?: string;
  };
  return json.name === '@leyyo/core';
}

/** The files to move, each with its new place. */
function movesOf(dir: string): Map<string, string> {
  return new Map(projectLayout.pending(dir).map((l) => [l.file, l.target]));
}

/** The sources and tests of the package, parsed. */
function draftsOf(dir: string): Draft[] {
  const drafts: Draft[] = [];
  for (const root of ['src', 'test']) {
    const base = path.join(dir, root);
    if (!fs.existsSync(base)) {
      continue;
    }
    for (const name of fs.readdirSync(base, { recursive: true, encoding: 'utf8' }).sort()) {
      const file = `${root}/${name.split(path.sep).join('/')}`;
      if (!/\.[cm]?ts$/.test(file) || file.startsWith('src/assets/')) {
        continue;
      }
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      drafts.push({ file, source, edits: [], needsFqn: false });
    }
  }
  return drafts;
}

/** Calls `visit` for every node below `node`. */
function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  ts.forEachChild(node, (child) => {
    visit(child);
    walk(child, visit);
  });
}

/** The strings of a file that give an FQN: where the lint rule looks, and the places beside them. */
function typedOf(source: ts.SourceFile): Typed[] {
  const found: Typed[] = [];
  walk(source, (node) => {
    if (ts.isCallExpression(node)) {
      const { expression } = node;
      const isNamed = ts.isPropertyAccessExpression(expression) || ts.isIdentifier(expression);
      const name = ts.isPropertyAccessExpression(expression)
        ? expression.name.text
        : ts.isIdentifier(expression)
          ? expression.text
          : '';
      const at = isNamed && Object.hasOwn(NAMED_CALLS, name) ? NAMED_CALLS[name] : undefined;
      const isCallee = ts.isIdentifier(expression) && FQN_CALLEES.has(name);
      for (const [index, arg] of node.arguments.entries()) {
        if (ts.isStringLiteralLike(arg) && (isCallee || index === at)) {
          found.push({
            node: arg,
            className: decoratedClass(node, name),
            isDefinition:
              ts.isDecorator(node.parent) || /^(?:define[A-Z]|builtin$|setFqn$)/.test(name),
          });
        }
      }
    } else if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      node.name.text === 'fqn' &&
      ts.isStringLiteralLike(node.initializer)
    ) {
      found.push({ node: node.initializer, className: undefined, isDefinition: false });
    } else if (
      // `export const LEGACY_FTP_CONFIG = 'leyyo.legacy.ftp.LegacyFtpConfig'`: the token of a config.
      ts.isVariableDeclaration(node) &&
      node.type === undefined &&
      node.initializer !== undefined &&
      ts.isStringLiteralLike(node.initializer) &&
      ts.isSourceFile(node.parent.parent.parent)
    ) {
      found.push({ node: node.initializer, className: undefined, isDefinition: false });
    }
  });
  return found;
}

/** The name of the class `call` decorates with an FQN of its own. */
function decoratedClass(call: ts.CallExpression, name: string): string | undefined {
  const { parent } = call;
  return CLASS_NAMERS.has(name) &&
    call.arguments.length === 1 &&
    ts.isDecorator(parent) &&
    ts.isClassDeclaration(parent.parent)
    ? parent.parent.name?.text
    : undefined;
}

/** The prefix of a package without a namespace file. */
function prefixOf(dir: string, drafts: readonly Draft[]): string | undefined {
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
    name?: string;
  };
  const name = json.name ?? path.basename(dir);
  const scope = name.startsWith('@') ? name.slice(1).split('/')[0] : undefined;
  // `@leyyo/llm-ai-sdk`: the monorepo, then the rest as it is (`leyyo.llm.ai-sdk`).
  const named = name.replace(/^@/, '').replace('/', '.').replace('-', '.');
  const fqns = new Map<string, number>();
  const keys = new Map<string, number>();
  const count = (to: Map<string, number>, prefix: string | undefined): void => {
    // Another scope's prefix is a name the package only uses.
    if (prefix !== undefined && (scope === undefined || prefix.startsWith(`${scope}.`))) {
      to.set(prefix, (to.get(prefix) ?? 0) + 1);
    }
  };
  for (const draft of drafts) {
    if (!draft.file.startsWith('src/')) {
      continue;
    }
    for (const { node, isDefinition } of typedOf(draft.source)) {
      const prefix = FQN_TEXT.exec(node.text)?.[1];
      // Elsewhere a package may use another one's name; only a name of its own monorepo counts.
      if (isDefinition || prefix?.split('.')[1] === named.split('.')[1]) {
        count(fqns, prefix);
      }
    }
    walk(draft.source, (node) => {
      const [first] = ts.isNewExpression(node) ? (node.arguments ?? []) : [];
      if (first !== undefined && ts.isStringLiteralLike(first)) {
        count(keys, KEY_TEXT.exec(first.text)?.[1]);
      }
    });
  }
  // The core is every package's dependency: its names say nothing of this one.
  for (const found of [fqns, keys]) {
    found.delete('leyyo.core');
    const names = [...found].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'));
    if (names.length > 0) {
      return found.has(named) ? named : names[0]?.[0];
    }
  }
  return scope !== undefined && /^[a-z]\w*(?:\.[a-z][\w-]*)+$/.test(named)
    ? named
    : sourceNames.derivedNamespaceOf(name);
}

/** Writes the FQNs of the package's own prefix as `FQN.of('Name')`. */
function writeFqns(draft: Draft, prefix: string, changes: CodemodChange[]): void {
  for (const { node, className } of typedOf(draft.source)) {
    const rest = sourceNames.fqnRestOf(node.text, prefix);
    if (rest === undefined) {
      continue;
    }
    const after = rest === className ? 'FQN' : `FQN.of('${rest}')`;
    const start = node.getStart(draft.source);
    draft.edits.push({ start, end: node.end, text: after });
    draft.needsFqn = true;
    changes.push({
      file: draft.file,
      line: draft.source.getLineAndCharacterOfPosition(start).line + 1,
      before: node.getText(draft.source),
      after,
    });
  }
}

/** Points the relative specifiers of a file to where it and the files it names stand now. */
function pointImports(
  dir: string,
  draft: Draft,
  to: string,
  moves: ReadonlyMap<string, string>,
): void {
  const from = path.posix.dirname(draft.file);
  const next = path.posix.dirname(to);
  walk(draft.source, (node) => {
    if (!ts.isStringLiteralLike(node) || !/^\.\.?\//.test(node.text)) {
      return;
    }
    // `./guard.ts?again` names another copy of a module: the query stays.
    const [written = '', ...query] = node.text.split(/(?=\?)/);
    const named = path.posix.join(from, written);
    // TypeScript sources may be named with .ts, .js or no extension.
    const source = [named, named.replace(/\.([cm]?)js$/, '.$1ts'), `${named}.ts`].find((f) =>
      moves.has(f),
    );
    const isMoved = source !== undefined;
    if (!isMoved && (from === next || !isSpecifier(node, dir, named))) {
      return;
    }
    const target = isMoved ? (moves.get(source) ?? source) : named;
    const extension = isMoved ? path.posix.extname(written) : '';
    const place = isMoved && extension !== '.ts' ? target.replace(/\.ts$/, extension) : target;
    const relative = path.posix.relative(next, place);
    const text = (relative.startsWith('.') ? relative : `./${relative}`) + query.join('');
    if (text !== node.text) {
      draft.edits.push({ start: node.getStart(draft.source) + 1, end: node.end - 1, text });
    }
  });
}

/** Whether a relative string of a moved file names a file: an import, or a path that exists. */
function isSpecifier(node: ts.StringLiteralLike, dir: string, named: string): boolean {
  const { parent } = node;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    fs.existsSync(path.join(dir, named))
  );
}

/** Adds the import of `FQN` after the last import, unless the file has one. */
function importFqn(draft: Draft, to: string, namespaceFile: string): void {
  const imports = draft.source.statements.filter((s) => ts.isImportDeclaration(s));
  const hasFqn = imports.some((s) => {
    const bindings = s.importClause?.namedBindings;
    return (
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some((e) => e.name.text === 'FQN')
    );
  });
  if (hasFqn) {
    return;
  }
  const relative = path.posix.relative(path.posix.dirname(to), namespaceFile);
  const specifier = relative.startsWith('.') ? relative : `./${relative}`;
  const line = `import { FQN } from '${specifier}';`;
  const last = imports.at(-1);
  draft.edits.push(
    last === undefined
      ? { start: 0, end: 0, text: `${line}\n` }
      : { start: last.end, end: last.end, text: `\n${line}` },
  );
}

/** The text of a draft with its edits. */
function applied(draft: Draft): string {
  let { text } = draft.source;
  for (const edit of draft.edits.toSorted((a, b) => b.start - a.start)) {
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  }
  return text;
}

/** The namespace file, as `leyyo generate` writes it. */
function namespaceText(prefix: string): string {
  return [
    "import { defineNamespace } from '@leyyo/core';",
    '',
    '/** The FQN prefix of this package; never exported from it. */',
    `export const FQN = defineNamespace('${prefix}');`,
    '',
  ].join('\n');
}
