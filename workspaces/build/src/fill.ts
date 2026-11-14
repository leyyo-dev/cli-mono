import path from 'node:path';
import {
  arrayType,
  formatType,
  intersectionType,
  literalType,
  parseType,
  refType,
  tupleType,
  unionType,
  type TypeNode,
} from '@leyyo/core';
import {
  type ClassDeclaration,
  type Decorator,
  Node,
  Project,
  type PropertyDeclaration,
  type SourceFile,
  SyntaxKind,
  type TypeNode as TsTypeNode,
} from 'ts-morph';
import { readManifest } from './extract.ts';
import type { Manifest } from './manifest.ts';

/** One decorator argument `leyyo fill` writes, or would write. */
export interface FillChange {
  /** The file, relative to the package (`src/orders/order.dto.ts`). */
  readonly file: string;
  readonly line: number;
  readonly class: string;
  /** The field; `undefined` for a class decorator (`@Dto`). */
  readonly member: string | undefined;
  /** `Field` or `Dto`. */
  readonly decorator: string;
  /** The argument as written; `undefined` when it was empty. */
  readonly before: string | undefined;
  /** The argument from the TypeScript source. */
  readonly after: string;
}

/** A place `leyyo fill` cannot fill: the TypeScript type has no type expression. */
export interface FillProblem {
  readonly file: string;
  readonly line: number;
  readonly class: string;
  readonly member: string | undefined;
  readonly message: string;
}

/** What `fillTypes` found in a package. */
export interface FillResult {
  /** Empty arguments filled from the TypeScript source. */
  readonly changes: readonly FillChange[];
  /**
   * Written arguments that do not fit the TypeScript type (neither the same nor narrower: `text`
   * for `string`, `integer` for `number`, `List<T>` for `T[]`, a short name for its FQN), with
   * the argument from the source; replaced only with `isUpdate`.
   */
  readonly mismatches: readonly FillChange[];
  readonly problems: readonly FillProblem[];
  /** The files written, absolute; empty without `isWrite`. */
  readonly files: readonly string[];
}

/** Options of `fillTypes`. */
export interface FillOptions {
  /** Writes the changes into the files; without it nothing is written (a check, a dry run). */
  readonly isWrite?: boolean;
  /** Replaces the mismatches too. */
  readonly isUpdate?: boolean;
}

/** TypeScript names that are the same built-in of a type expression. */
const GENERICS: Readonly<Record<string, string>> = {
  Array: 'Array',
  ReadonlyArray: 'Array',
  Record: 'Record',
  Map: 'Map',
  ReadonlyMap: 'Map',
  Set: 'Set',
  ReadonlySet: 'Set',
};

/** TypeScript keywords that are a built-in of a type expression with the same name. */
const KEYWORDS: Readonly<Partial<Record<SyntaxKind, string>>> = {
  [SyntaxKind.StringKeyword]: 'string',
  [SyntaxKind.NumberKeyword]: 'number',
  [SyntaxKind.BooleanKeyword]: 'boolean',
  [SyntaxKind.UnknownKeyword]: 'unknown',
  [SyntaxKind.AnyKeyword]: 'any',
  [SyntaxKind.ObjectKeyword]: 'object',
  [SyntaxKind.UndefinedKeyword]: 'undefined',
};

/** Built-ins of a type expression that narrow a TypeScript built-in. */
const NARROWS: Readonly<Record<string, string>> = {
  text: 'string',
  integer: 'number',
  List: 'Array',
};

/** The package a name of a file is imported from, with its name there. */
interface Imported {
  readonly name: string;
  readonly from: string;
}

/** Where a type is converted: its file and the type parameters of its class. */
interface Scope {
  readonly file: SourceFile;
  readonly params: ReadonlySet<string>;
  readonly problems: string[];
}

/**
 * Converts TypeScript types into type expressions of `@leyyo/core`: the type as written, with
 * the names of the package and of its dependencies replaced by their FQNs.
 */
class TypeWriter {
  private readonly _own: Manifest;
  private readonly _deps: readonly Manifest[];
  private readonly _imports = new Map<SourceFile, ReadonlyMap<string, Imported>>();

  constructor(own: Manifest, deps: readonly Manifest[]) {
    this._own = own;
    this._deps = deps;
  }

  /** The type node of a TypeScript type; `undefined` with a problem in the scope. */
  convert(node: TsTypeNode, scope: Scope): TypeNode | undefined {
    const keyword = KEYWORDS[node.getKind()];
    if (keyword !== undefined) {
      return refType(keyword);
    }
    if (Node.isParenthesizedTypeNode(node)) {
      return this.convert(node.getTypeNode(), scope);
    }
    if (Node.isTypeOperatorTypeNode(node) && node.getOperator() === SyntaxKind.ReadonlyKeyword) {
      return this.convert(node.getTypeNode(), scope);
    }
    if (Node.isArrayTypeNode(node)) {
      const item = this.convert(node.getElementTypeNode(), scope);
      return item === undefined ? undefined : arrayType(item);
    }
    if (Node.isUnionTypeNode(node) || Node.isIntersectionTypeNode(node)) {
      const items = this._all(node.getTypeNodes(), scope);
      return items === undefined
        ? undefined
        : Node.isUnionTypeNode(node)
          ? unionType(...items)
          : intersectionType(...items);
    }
    if (Node.isTupleTypeNode(node)) {
      const elements = node.getElements();
      if (elements.some((e) => !Node.isNamedTupleMember(e) && isRestOrOptional(e))) {
        this._fail(node, scope, 'optional and rest elements of a tuple');
        return undefined;
      }
      const items = this._all(
        elements.map((e) => (Node.isNamedTupleMember(e) ? e.getTypeNode() : e)),
        scope,
      );
      return items === undefined ? undefined : tupleType(...items);
    }
    if (Node.isLiteralTypeNode(node)) {
      return this._literal(node, scope);
    }
    if (Node.isTypeReference(node)) {
      return this._reference(node, scope);
    }
    this._fail(node, scope, 'this kind of type');
    return undefined;
  }

  /** The type of a field with no type written: from its initializer (`port = 3000`). */
  infer(p: PropertyDeclaration, scope: Scope): TypeNode | undefined {
    const initial = p.getInitializer();
    if (initial === undefined) {
      scope.problems.push(`${p.getName()} has neither a type nor an initializer`);
      return undefined;
    }
    if (Node.isStringLiteral(initial) || Node.isNoSubstitutionTemplateLiteral(initial)) {
      return refType('string');
    }
    if (Node.isNumericLiteral(initial)) {
      return refType('number');
    }
    if (Node.isTrueLiteral(initial) || Node.isFalseLiteral(initial)) {
      return refType('boolean');
    }
    scope.problems.push(
      `the type of ${p.getName()} cannot be read from its initializer; write its TypeScript type`,
    );
    return undefined;
  }

  private _all(nodes: readonly TsTypeNode[], scope: Scope): TypeNode[] | undefined {
    const items = nodes.map((n) => this.convert(n, scope));
    return items.every((i) => i !== undefined) ? items : undefined;
  }

  private _literal(node: TsTypeNode, scope: Scope): TypeNode | undefined {
    const literal = node.asKindOrThrow(SyntaxKind.LiteralType).getLiteral();
    if (Node.isStringLiteral(literal) || Node.isNoSubstitutionTemplateLiteral(literal)) {
      return literalType(literal.getLiteralValue());
    }
    if (Node.isNumericLiteral(literal)) {
      return literalType(literal.getLiteralValue());
    }
    if (Node.isPrefixUnaryExpression(literal) && /^-\d+(\.\d+)?$/.test(literal.getText())) {
      return literalType(Number(literal.getText()));
    }
    if (Node.isTrueLiteral(literal) || Node.isFalseLiteral(literal)) {
      return literalType(literal.getLiteralValue());
    }
    if (Node.isNullLiteral(literal)) {
      return literalType(null);
    }
    this._fail(node, scope, 'this literal');
    return undefined;
  }

  private _reference(node: TsTypeNode, scope: Scope): TypeNode | undefined {
    const reference = node.asKindOrThrow(SyntaxKind.TypeReference);
    const typeName = reference.getTypeName();
    if (!Node.isIdentifier(typeName)) {
      this._fail(node, scope, 'a qualified name');
      return undefined;
    }
    const name = typeName.getText();
    const args = this._all(reference.getTypeArguments(), scope);
    if (args === undefined) {
      return undefined;
    }
    if (scope.params.has(name) && args.length === 0) {
      return refType(name);
    }
    const generic = GENERICS[name];
    if (generic !== undefined) {
      return refType(generic, ...args);
    }
    if (name === 'Readonly' && args.length === 1 && args[0] !== undefined) {
      return args[0];
    }
    if (name === 'Date' && args.length === 0) {
      return refType('date');
    }
    const fqn = this._fqnOf(name, scope);
    return fqn === undefined ? undefined : refType(fqn, ...args);
  }

  /** The FQN of a name of a file: from the package's manifest, or the one it is imported from. */
  private _fqnOf(name: string, scope: Scope): string | undefined {
    const imported = this._importsOf(scope.file).get(name);
    const from = imported?.from;
    const manifest =
      from === undefined || from.startsWith('.')
        ? this._own
        : this._deps.find((m) => from === m.package.name || from.startsWith(`${m.package.name}/`));
    if (manifest === undefined) {
      scope.problems.push(`${name} comes from ${String(from)}, which has no leyyo manifest`);
      return undefined;
    }
    const original = imported?.name ?? name;
    const fqns = [
      ...new Set(
        manifest.entries
          .filter((e) => e.name === original && e.fqn !== undefined)
          .map((e) => e.fqn),
      ),
    ];
    const [fqn] = fqns;
    if (fqns.length === 1 && fqn !== undefined) {
      return fqn;
    }
    scope.problems.push(
      fqns.length === 0
        ? `${original} has no FQN in ${manifest.package.name}; give it one (@Fqn(FQN), defineLiteral(..., FQN.of('${original}')))`
        : `${original} has several FQNs in ${manifest.package.name}: ${fqns.join(', ')}`,
    );
    return undefined;
  }

  private _importsOf(file: SourceFile): ReadonlyMap<string, Imported> {
    let imports = this._imports.get(file);
    if (imports === undefined) {
      const map = new Map<string, Imported>();
      for (const declaration of file.getImportDeclarations()) {
        const from = declaration.getModuleSpecifierValue();
        for (const named of declaration.getNamedImports()) {
          map.set(named.getAliasNode()?.getText() ?? named.getName(), {
            name: named.getName(),
            from,
          });
        }
      }
      imports = map;
      this._imports.set(file, imports);
    }
    return imports;
  }

  private _fail(node: TsTypeNode, scope: Scope, what: string): void {
    scope.problems.push(`${node.getText()}: ${what} has no type expression; write it yourself`);
  }
}

function isRestOrOptional(node: TsTypeNode): boolean {
  return Node.isRestTypeNode(node) || Node.isOptionalTypeNode(node);
}

/** `undefined` and `null`, which a narrower type must keep or leave out as the wider one does. */
function isNothing(node: TypeNode): boolean {
  return (
    (node.kind === 'ref' && node.name === 'undefined') ||
    (node.kind === 'literal' && node.value === null)
  );
}

/** `T[]` and `List<T>` as `Array<T>`. */
function normalized(node: TypeNode): TypeNode {
  if (node.kind === 'array') {
    return refType('Array', node.item);
  }
  if (node.kind === 'ref' && node.name === 'List') {
    return refType('Array', ...node.args);
  }
  return node;
}

/**
 * Whether the written type `given` is the TypeScript type `wanted` or narrower: `text` for
 * `string`, `integer` for `number`, a literal for its primitive, a short name for its FQN; a
 * union may leave members out but keeps `undefined` and `null` as `wanted` has them.
 */
export function narrowsType(given: TypeNode, wanted: TypeNode): boolean {
  const s = normalized(given);
  const e = normalized(wanted);
  if (e.kind === 'ref' && (e.name === 'unknown' || e.name === 'any') && e.args.length === 0) {
    return true;
  }
  if (s.kind === 'union' || e.kind === 'union') {
    const ss = s.kind === 'union' ? s.items : [s];
    const es = e.kind === 'union' ? e.items : [e];
    const nothing = (items: readonly TypeNode[]): string =>
      items
        .filter((i) => isNothing(i))
        .map((i) => formatType(i))
        .sort()
        .join('|');
    return (
      nothing(ss) === nothing(es) &&
      ss.filter((i) => !isNothing(i)).every((i) => es.some((w) => narrowsType(i, w)))
    );
  }
  if (s.kind === 'literal') {
    if (e.kind === 'literal') {
      return s.value === e.value;
    }
    const primitive = s.value === null ? 'null' : typeof s.value;
    return (
      e.kind === 'ref' &&
      e.args.length === 0 &&
      (e.name === primitive || (primitive === 'number' && e.name === 'integer'))
    );
  }
  if (s.kind === 'ref' && e.kind === 'ref') {
    const isSameName =
      s.name === e.name || NARROWS[s.name] === e.name || e.name.endsWith(`.${s.name}`);
    return (
      isSameName &&
      s.args.length === e.args.length &&
      s.args.every((a, index) => {
        const w = e.args[index];
        return w !== undefined && narrowsType(a, w);
      })
    );
  }
  if (
    (s.kind === 'tuple' && e.kind === 'tuple') ||
    (s.kind === 'intersection' && e.kind === 'intersection')
  ) {
    return (
      s.items.length === e.items.length &&
      s.items.every((a, index) => {
        const w = e.items[index];
        return w !== undefined && narrowsType(a, w);
      })
    );
  }
  return false;
}

/** A string literal of a type expression: single quotes unless it holds one. */
function quoted(expression: string): string {
  return expression.includes("'")
    ? `"${expression.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
    : `'${expression.replaceAll('\\', '\\\\')}'`;
}

/** The name a decorator has in its module (`Field` of `Field as F`). */
function decoratorName(file: SourceFile, decorator: Decorator): string {
  const used = decorator.getName();
  for (const declaration of file.getImportDeclarations()) {
    for (const named of declaration.getNamedImports()) {
      if ((named.getAliasNode()?.getText() ?? named.getName()) === used) {
        return named.getName();
      }
    }
  }
  return used;
}

function decoratorOf(
  file: SourceFile,
  decorators: readonly Decorator[],
  name: string,
): Decorator | undefined {
  return decorators.find((d) => decoratorName(file, d) === name);
}

/** The source files of a package, as `readManifest` reads them. */
function projectOf(dir: string): Project {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
  });
  const src = path.join(dir, 'src');
  project.addSourceFilesAtPaths([
    `${src}/**/*.ts`,
    `!${src}/**/*.test.ts`,
    `!${src}/**/*.d.ts`,
    `!${src}/assets/**`,
  ]);
  return project;
}

function relativeOf(dir: string, file: SourceFile): string {
  return path.relative(dir, file.getFilePath()).split(path.sep).join('/');
}

/**
 * The fields of the package in `dir` whose `@Field()` is still empty, read without its
 * dependencies; `leyyo-build manifest` fails on them, as the classes would when loaded.
 */
export function unfilledFields(dir: string): FillProblem[] {
  const problems: FillProblem[] = [];
  for (const file of projectOf(dir).getSourceFiles()) {
    for (const cls of file.getClasses()) {
      for (const p of cls.getProperties()) {
        const field = decoratorOf(file, p.getDecorators(), 'Field');
        if (field?.getArguments().length === 0) {
          problems.push({
            file: relativeOf(dir, file),
            line: p.getStartLineNumber(),
            class: cls.getName() ?? '(anonymous)',
            member: p.getName(),
            message: `@Field() of ${cls.getName() ?? '(anonymous)'}.${p.getName()} has no type; run leyyo fill`,
          });
        }
      }
    }
  }
  return problems;
}

/**
 * Fills the decorator arguments of the package in `dir` from its TypeScript types: an empty
 * `@Field()` gets the type of its field (`?` adds `| undefined`), the names of the package and of
 * its dependencies (`deps`, their manifests) replaced by their FQNs; an `@Dto()` of a generic
 * class gets its `params`. A written argument is kept when it fits the type (`narrowsType`);
 * one that does not is reported as a mismatch and replaced only with `isUpdate`. Class
 * arguments (`@Field(AddressDto)`) are never touched.
 */
export function fillTypes(
  dir: string,
  deps: readonly Manifest[],
  options: FillOptions = {},
): FillResult {
  const writer = new TypeWriter(readManifest(dir), deps);
  const changes: FillChange[] = [];
  const mismatches: FillChange[] = [];
  const problems: FillProblem[] = [];
  const project = projectOf(dir);
  const touched = new Set<SourceFile>();
  for (const file of project.getSourceFiles()) {
    for (const cls of file.getClasses()) {
      const params = new Set(cls.getTypeParameters().map((t) => t.getName()));
      for (const p of cls.getProperties()) {
        const field = decoratorOf(file, p.getDecorators(), 'Field');
        if (field === undefined) {
          continue;
        }
        const scope: Scope = { file, params, problems: [] };
        const place = {
          file: relativeOf(dir, file),
          line: p.getStartLineNumber(),
          class: cls.getName() ?? '(anonymous)',
          member: p.getName(),
        };
        const [arg] = field.getArguments();
        const before =
          arg === undefined
            ? undefined
            : Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)
              ? arg.getLiteralText()
              : null;
        if (before === null) {
          continue; // a class or a node: written by hand, nothing to compare
        }
        const typeNode = p.getTypeNode();
        let wanted =
          typeNode === undefined ? writer.infer(p, scope) : writer.convert(typeNode, scope);
        if (wanted !== undefined && p.hasQuestionToken()) {
          const items = wanted.kind === 'union' ? wanted.items : [wanted];
          // `unknown` and `any` hold `undefined` already
          const isOpen = items.some(
            (i) => i.kind === 'ref' && ['undefined', 'unknown', 'any'].includes(i.name),
          );
          if (!isOpen) {
            wanted = unionType(...items, refType('undefined'));
          }
        }
        if (wanted === undefined) {
          if (before === undefined) {
            problems.push(...scope.problems.map((message) => ({ ...place, message })));
          }
          continue;
        }
        const after = formatType(wanted);
        if (before === undefined) {
          changes.push({ ...place, decorator: 'Field', before, after });
          if (options.isWrite === true) {
            field.addArgument(quoted(after));
            touched.add(file);
          }
          continue;
        }
        let given: TypeNode | undefined;
        try {
          given = parseType(before);
        } catch {
          given = undefined;
        }
        if (given === undefined || !narrowsType(given, wanted)) {
          mismatches.push({ ...place, decorator: 'Field', before, after });
          if (options.isWrite === true && options.isUpdate === true) {
            field.getArguments()[0]?.replaceWithText(quoted(after));
            touched.add(file);
          }
        }
      }
      fillParams(dir, file, cls, params, changes, options.isWrite === true ? touched : undefined);
    }
  }
  if (options.isWrite === true) {
    for (const file of touched) {
      file.saveSync();
    }
  }
  return {
    changes,
    mismatches,
    problems,
    files: [...touched].map((f) => f.getFilePath()),
  };
}

/** Fills `params` of the `@Dto()` of a generic class with `@Field`s from its type parameters. */
function fillParams(
  dir: string,
  file: SourceFile,
  cls: ClassDeclaration,
  params: ReadonlySet<string>,
  changes: FillChange[],
  touched: Set<SourceFile> | undefined,
): void {
  const dto = decoratorOf(file, cls.getDecorators(), 'Dto');
  if (params.size === 0 || dto === undefined) {
    return;
  }
  const [arg] = dto.getArguments();
  const after = `[${[...params].map((p) => quoted(p)).join(', ')}]`;
  const place = {
    file: relativeOf(dir, file),
    line: cls.getStartLineNumber(),
    class: cls.getName() ?? '(anonymous)',
    member: undefined,
    decorator: 'Dto',
  };
  if (arg === undefined) {
    changes.push({ ...place, before: undefined, after: `{ params: ${after} }` });
    if (touched !== undefined) {
      dto.addArgument(`{ params: ${after} }`);
      touched.add(file);
    }
  } else if (Node.isObjectLiteralExpression(arg) && arg.getProperty('params') === undefined) {
    changes.push({ ...place, before: arg.getText(), after: `params: ${after}` });
    if (touched !== undefined) {
      arg.addPropertyAssignment({ name: 'params', initializer: after });
      touched.add(file);
    }
  }
}
