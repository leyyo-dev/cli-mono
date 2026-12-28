import fs from 'node:fs';
import * as core from '@leyyo/core';
import path from 'node:path';
import {
  arrayType,
  formatPrimitiveOf,
  formatType,
  intersectionType,
  literalType,
  parseType,
  refType,
  registry,
  substituteType,
  tupleType,
  type DecoratorFactory,
  unionMembers,
  unionType,
  type TypeNode,
} from '@leyyo/core';
import {
  type ClassDeclaration,
  type ClassExpression,
  type Decorator,
  type ExpressionWithTypeArguments,
  type IndexedAccessTypeNode,
  type InterfaceDeclaration,
  type MappedTypeNode,
  ModuleKind,
  ModuleResolutionKind,
  Node,
  Project,
  type PropertyDeclaration,
  type PropertySignature,
  type SourceFile,
  SyntaxKind,
  type TypeAliasDeclaration,
  type TypeLiteralNode,
  type TypeNode as TsTypeNode,
  ts,
  type TypeReferenceNode,
} from 'ts-morph';
import { builtManifest } from './built-manifest.ts';
import { dependencyFile } from './dependency-file.ts';
import { installedDir } from './installed.ts';
import { readManifest } from './extract.ts';
import { exportedNode } from './exported-node.ts';
import type { Manifest, ManifestRuleRelation } from './manifest.ts';
import { manifestRef } from './manifest-ref.ts';
import { packageClasses, type ClassReader } from './package-classes.ts';
import { packageReading } from './package-reading.ts';

/** One decorator argument `leyyo fill` writes, or would write. */
export interface FillChange {
  /** The file, relative to the package (`src/orders/order.dto.ts`). */
  readonly file: string;
  readonly line: number;
  readonly class: string;
  /** The field or the method; `undefined` for a class decorator (`@Dto`). */
  readonly member: string | undefined;
  /** `Field`, `Input`, `Output` or `Dto`. */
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
  /**
   * What was filled but needs a look: a format type with options (`Iban<{ countries: ['TR'] }>`),
   * whose options `@Field` cannot carry; the validator's decorator takes them.
   */
  readonly warnings: readonly FillProblem[];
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
  // A handler's `(_input: void)` or `: void` / `Promise<void>` return is no value to the core
  // (common-145): recorded as `undefined`, so it gets no input and may return no output.
  [SyntaxKind.VoidKeyword]: 'undefined',
};

/** Built-ins of a type expression that narrow a TypeScript built-in. */
const NARROWS: Readonly<Record<string, string>> = {
  text: 'string',
  integer: 'number',
  'leyyo.core.PlainText': 'string',
  'leyyo.core.Integer': 'number',
  List: 'Array',
};

/** The package a name of a file is imported from, with its name there. */
interface Imported {
  readonly name: string;
  readonly from: string;
  /** The file of the package a relative import names, when it is found. */
  readonly target?: SourceFile;
}

/** Where a type is converted: its file and the type parameters of its class. */
export interface Scope {
  readonly file: SourceFile;
  readonly params: ReadonlySet<string>;
  readonly problems: string[];
  /** Notes on what was converted but needs a look; they never stop a fill. */
  readonly warnings?: string[];
  /** The format FQNs the conversion met, to note a union of formats. */
  formats?: string[];
  /** Set when a type is ignored by the project's `leyyo.fill` settings: the field is left. */
  isIgnored?: boolean;
  /**
   * Records an inline object type (`{ limit: number }`) under the FQN of its path
   * (`velo.scheduler.RunList.pagination`, cli-421). `leyyo gen` sets it; without it an inline
   * object type has no type expression (`leyyo fill`: a `@Field` names a type of its own).
   */
  readonly inline?: (
    node: TypeLiteralNode | InterfaceDeclaration,
    fqn: string,
    params: ReadonlySet<string>,
  ) => void;
  /**
   * Where the problems with types of other packages go (a type that has no FQN or no record
   * there), when the caller keeps them apart: the package cannot fix them itself (`leyyo gen`
   * notes them and still passes). Without it they are problems like any other.
   */
  foreign?: string[];
  /**
   * The marks (`ServerSet<T>`, `Secret<T>`) met where they mark the field, set by `convertField`
   * while it converts: a member of the field's union, a part of its intersection, the items of
   * its array (`Secret<string> | undefined`, `string & leyyo.Trim & Secret<string>`; 04a-01).
   */
  marks?: Set<FieldMark> | undefined;
  /** The mark nodes at those places; a mark elsewhere marks nothing and gets a warning. */
  markable?: ReadonlySet<TsTypeNode> | undefined;
  /** The sources (`InHeader<T>`, `InCookie<T>`) met at those places, as `marks`; `bad` for a bad one. */
  sources?: (FieldSourceMark | 'bad')[] | undefined;
  /**
   * The validator decorators the field's type already implies or covers (`@IsEmail()` on an
   * `Email`), for `leyyo doctor --fix` to remove; set by `redundancies` when given. Never a pipe.
   */
  redundant?: Decorator[];
}

/**
 * A mark of a field's type (`ServerSet<T>`, `Secret<T>`, `InHeader<T>`, `InCookie<T>` of
 * `@leyyo/rule-types`).
 */
type FieldMark = 'ServerSet' | 'Secret' | 'InHeader' | 'InCookie';

/** Where an HTTP input reads a field, by `InHeader<T, 'Name'>` or `InCookie<T, 'name'>`. */
export interface FieldSourceMark {
  readonly from: 'header' | 'cookie';
  /** The header or the cookie; the field's own name when absent. */
  readonly name?: string;
}

/** A header name `InHeader` takes, as `@Header` of `@leyyo/common-http` does. */
const HEADER_NAME = /^[A-Za-z0-9-]+$/;

/**
 * A cookie name `InCookie` takes: an RFC 6265 token, as `@Cookie` of `@leyyo/common-http`.
 * @see RFC 6265
 */
const COOKIE_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** The `leyyo.fill` settings of a project's package.json. */
export interface FillSettings {
  /** Types left as they are (fields not filled, not recorded): an FQN, `package#Export` or a name. */
  readonly ignore?: readonly string[];
  /** Types written as another type expression: `{ "Decimal": "string" }`, by the same keys. */
  readonly replace?: Readonly<Record<string, string>>;
}

/** The `leyyo.fill` settings of the package in `dir`; none when it has none. */
export function fillSettingsOf(dir: string): FillSettings {
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
    leyyo?: { fill?: FillSettings };
  };
  return json.leyyo?.fill ?? {};
}

/** A rule read from a tag of a field's type (`leyyo.MaxLength<200>`). */
export interface ReadRule {
  readonly fqn: string;
  readonly options?: unknown;
}

/** What the TypeScript type of a field says: its type expression and what goes beside it. */
export interface FieldReading {
  /** The type expression; `undefined` when it has none (the problems say why). */
  readonly type: TypeNode | undefined;
  /** The options of its format type (`Iban<{ countries: ['TR'] }>`). */
  readonly options?: unknown;
  /** The rules of its tags, in their written order. */
  readonly rules: readonly ReadRule[];
  /** `ServerSet<T>`: set by the server. */
  readonly serverSet: boolean;
  /** `Secret<T>`: masked in logs and answers. */
  readonly secret: boolean;
  /** `InHeader<T>` or `InCookie<T>`: where an HTTP input reads the field. */
  readonly source?: FieldSourceMark;
  /** `Discriminated<field, map>`: the field and the FQN of each value's member. */
  readonly discriminator?: {
    readonly field: string;
    readonly map: Readonly<Record<string, string>>;
  };
  /** `DiscriminatedKeys<map>`: the FQN of each key's member. */
  readonly discriminatorKeys?: Readonly<Record<string, string>>;
}

/** A segment of an FQN that a type expression reads as part of a name (`started`, `inProgress`). */
const FQN_SEGMENT = /^[A-Za-z_$][\w$]*$/;

/** The pipes that are not idempotent: run twice, they change a value twice. */
const NOT_IDEMPOTENT: ReadonlySet<string> = new Set([
  'leyyo.rule.Multiply',
  'leyyo.rule.Divide',
  'leyyo.rule.Escape',
  'leyyo.rule.Unescape',
  'leyyo.rule.Substring',
  'leyyo.rule.Extract',
]);

/** Utility types of TypeScript kept in the type expression; the core maps them over DTOs. */
const UTILITIES: ReadonlySet<string> = new Set([
  'Partial',
  'Required',
  'Pick',
  'Omit',
  'NonNullable',
]);

/** Wrappers that stand for their type argument. */
const WRAPPERS: ReadonlySet<string> = new Set(['NoInfer', 'Awaited', 'Promise']);

/** The generic types whose first type argument is the FQN of a format's validator. */
const FORMAT_GENERICS: ReadonlySet<string> = new Set(['Format', 'Constrained']);

/**
 * Converts TypeScript types into type expressions of `@leyyo/core`: the type as written, with
 * the names of the package and of its dependencies replaced by their FQNs.
 */
export class TypeWriter {
  /** The classes of the package, told apart where two have one name. */
  readonly classes: ClassReader;
  private readonly _own: Manifest;
  /** The shapes of the package (exported interfaces and type aliases), by name, with their FQN. */
  private _shapes: ReadonlyMap<string, string> = new Map();
  /** The declaration files of packages, to read their format types; with module resolution. */
  private _types: Project | undefined;
  private _isTypesOnly: boolean | undefined;
  private readonly _packageFiles = new Map<string, SourceFile | undefined>();
  private readonly _deps: readonly Manifest[];
  private readonly _imports = new Map<SourceFile, ReadonlyMap<string, Imported>>();
  private readonly _project: Project;
  private readonly _dir: string;

  constructor(own: Manifest, deps: readonly Manifest[], project: Project, dir: string) {
    this.classes = packageClasses.reader(project, dir);
    this._own = own;
    this._deps = deps;
    this._project = project;
    this._dir = dir;
  }

  /** The FQN a bare type name stands for in a file (a class, a literal, a shape). */
  fqnOfName(name: string, scope: Scope): string | undefined {
    return this._fqnOf(name, scope);
  }

  /** The FQN of a class of the package, by its entry in the manifest. */
  fqnOfClass(cls: ClassDeclaration | undefined): string | undefined {
    if (cls === undefined) {
      return undefined;
    }
    const file = relativeOf(this._dir, cls.getSourceFile());
    return this._own.entries.find(
      (e) => e.name === cls.getName() && e.file === file && e.fqn !== undefined,
    )?.fqn;
  }

  /** The packages of the FQN scopes the converted types refer to (`packages` of `types.json`). */
  private readonly _packages = new Map<string, string>();
  /** The `types.json` of other packages, read once, by package name. */
  private readonly _foreign = new Map<string, readonly string[]>();

  /** The packages of the FQN scopes of other packages that converted types refer to. */
  packagesUsed(): ReadonlyMap<string, string> {
    return this._packages;
  }

  /** The project's `leyyo.fill` settings and the keys of them that matched a type. */
  private _settings: FillSettings = {};
  private readonly _matched = new Set<string>();

  /** Uses the project's `leyyo.fill` settings. */
  useSettings(settings: FillSettings): void {
    this._settings = settings;
  }

  /** The keys of the settings that never matched a type, so far. */
  unmatchedSettings(): readonly string[] {
    return [...(this._settings.ignore ?? []), ...Object.keys(this._settings.replace ?? {})].filter(
      (k) => !this._matched.has(k),
    );
  }

  /** Names the shapes of the package, so a type that refers to one writes its FQN. */
  useShapes(shapes: ReadonlyMap<string, string>): void {
    this._shapes = shapes;
  }

  /**
   * The type node of a TypeScript type; `undefined` with a problem in the scope.
   * @param node The TypeScript type.
   * @param scope Where it is converted.
   * @param at The FQN of the path the type sits at (`velo.scheduler.RunList.pagination`): an
   * inline object type there is recorded under it when the scope records them (`Scope.inline`).
   */
  convert(node: TsTypeNode, scope: Scope, at?: string): TypeNode | undefined {
    const keyword = KEYWORDS[node.getKind()];
    if (keyword !== undefined) {
      return refType(keyword);
    }
    if (Node.isParenthesizedTypeNode(node)) {
      return this.convert(node.getTypeNode(), scope, at);
    }
    if (Node.isTypeOperatorTypeNode(node) && node.getOperator() === SyntaxKind.ReadonlyKeyword) {
      return this.convert(node.getTypeNode(), scope, at);
    }
    if (Node.isArrayTypeNode(node)) {
      const item = this.convert(node.getElementTypeNode(), scope, at);
      return item === undefined ? undefined : arrayType(item);
    }
    if (Node.isUnionTypeNode(node)) {
      const items = this.convertMembers(node.getTypeNodes(), scope, at, true);
      return items === undefined ? undefined : unionType(...items);
    }
    if (Node.isIntersectionTypeNode(node)) {
      const items = this._intersection(node.getTypeNodes(), scope, at);
      return items === undefined ? undefined : intersectionType(...items);
    }
    if (Node.isTypeLiteral(node) && at !== undefined && scope.inline !== undefined) {
      scope.inline(node, at, scope.params);
      return refType(at);
    }
    if (Node.isTupleTypeNode(node)) {
      return this._tuple(node, scope);
    }
    if (Node.isLiteralTypeNode(node)) {
      return this._literal(node, scope);
    }
    if (Node.isTypeReference(node)) {
      return this._enumMember(node) ?? this._reference(node, scope, at);
    }
    if (Node.isIndexedAccessTypeNode(node)) {
      return this._indexed(node, scope);
    }
    this._fail(node, scope, 'this kind of type');
    return undefined;
  }

  /**
   * An indexed access (`Order['status']`, `Order['lines'][number]`): the type of that property of
   * an interface, a class or an object type alias of the package, converted in its own file.
   */
  private _indexed(node: IndexedAccessTypeNode, scope: Scope): TypeNode | undefined {
    const object = node.getObjectTypeNode();
    const index = node.getIndexTypeNode();
    if (index.getKind() === SyntaxKind.NumberKeyword) {
      const whole = this.convert(object, scope);
      if (whole?.kind === 'array') {
        return whole.item;
      }
      if (whole !== undefined) {
        this._fail(node, scope, 'an index of a type that is no array');
      }
      return undefined;
    }
    const literal = Node.isLiteralTypeNode(index) ? index.getLiteral() : undefined;
    const key =
      literal !== undefined && Node.isStringLiteral(literal)
        ? literal.getLiteralValue()
        : undefined;
    const member =
      key !== undefined && Node.isTypeReference(object) && Node.isIdentifier(object.getTypeName())
        ? this._memberOf(object.getTypeName().getText(), key, scope)
        : undefined;
    const typeNode = member?.getTypeNode();
    if (member === undefined || typeNode === undefined) {
      this._fail(
        node,
        scope,
        'an indexed access of a type that is not a shape or a class of the package',
      );
      return undefined;
    }
    const inner: Scope = { ...scope, file: member.getSourceFile(), params: new Set() };
    const type = this.convert(typeNode, inner);
    if (inner.isIgnored === true) {
      scope.isIgnored = true;
    }
    return type === undefined || !member.hasQuestionToken() ? type : withUndefined(type);
  }

  /** The property `key` of an interface, a class or an object type alias of the package. */
  private _memberOf(
    name: string,
    key: string,
    scope: Scope,
  ): PropertySignature | PropertyDeclaration | undefined {
    const imported = this._importsOf(scope.file).get(name);
    const file =
      imported === undefined
        ? scope.file
        : imported.from.startsWith('.')
          ? imported.target
          : undefined;
    const original = imported?.name ?? name;
    if (file === undefined) {
      return undefined;
    }
    const iface = file.getInterface(original);
    if (iface !== undefined) {
      return iface.getProperty(key);
    }
    const cls = file.getClass(original);
    if (cls !== undefined) {
      return cls.getProperty(key);
    }
    const aliased = file.getTypeAlias(original)?.getTypeNode();
    if (aliased !== undefined && Node.isTypeLiteral(aliased)) {
      return aliased.getProperty(key);
    }
    return undefined;
  }

  /**
   * A member of an enum used as a type (`type: VehicleKind.Car`): the literal of its value, read
   * with the type checker, so a member of a union names its value of the field.
   */
  private _enumMember(node: TypeReferenceNode): TypeNode | undefined {
    if (!Node.isQualifiedName(node.getTypeName())) {
      return undefined;
    }
    const declaration = node.getType().getSymbol()?.getDeclarations()[0];
    if (declaration === undefined || !Node.isEnumMember(declaration)) {
      return undefined;
    }
    const value = declaration.getValue();
    return value === undefined ? undefined : literalType(value);
  }

  /**
   * Reads the type of a field: `ServerSet<T>` and `Secret<T>` as marks, the tags of an
   * intersection (`string & leyyo.Trim & leyyo.MaxLength<200>`) as rules in their written order,
   * the options of a format type (`Iban<{ countries: ['TR'] }>`), and the rest as the type.
   * @param node The TypeScript type of the field.
   * @param scope Where it is converted.
   * @param at The FQN of the field's path, for its inline object types (`convert`).
   */
  convertField(node: TsTypeNode, scope: Scope, at?: string): FieldReading {
    let current = node;
    let serverSet = false;
    let secret = false;
    // A source mark with a bad name leaves a `bad` entry, so the field gets no type and its
    // problem is reported (a problem of a field with a type is never read).
    const sources: (FieldSourceMark | 'bad')[] = [];
    for (;;) {
      if (Node.isParenthesizedTypeNode(current)) {
        current = current.getTypeNode();
        continue;
      }
      const mark = this._markOf(current, scope);
      const [inner] = Node.isTypeReference(current) ? current.getTypeArguments() : [];
      if (mark === undefined || inner === undefined) {
        break;
      }
      serverSet ||= mark === 'ServerSet';
      secret ||= mark === 'Secret';
      this._noteSource(current, mark, scope, sources);
      current = inner;
    }
    const discriminated = this._discriminatedOf(current, scope);
    if (discriminated !== undefined) {
      const source = this._sourceOf(node, sources, scope);
      return {
        ...discriminated,
        ...(source === 'bad' ? { type: undefined } : {}),
        rules: [],
        serverSet,
        secret,
        ...(source === undefined || source === 'bad' ? {} : { source }),
      };
    }
    const rules: ReadRule[] = [];
    let typeNodes: readonly TsTypeNode[] = [current];
    if (Node.isIntersectionTypeNode(current)) {
      typeNodes = current.getTypeNodes().filter((part) => {
        const tag = this._tagOf(part, scope);
        if (tag !== undefined) {
          rules.push(tag);
          if (NOT_IDEMPOTENT.has(tag.fqn)) {
            scope.warnings?.push(
              `${part.getText()}: ${tag.fqn} changes a value again when it runs twice; check where it runs`,
            );
          }
        }
        return tag === undefined;
      });
      // A mark among the parts (`string & leyyo.Trim & Secret<string>`) marks the field; its
      // type is the part's own, written once.
      const seen = new Set<string>();
      typeNodes = typeNodes
        .map((part) => {
          let peeled = part;
          for (;;) {
            const mark = this._markOf(peeled, scope);
            const [inner] = Node.isTypeReference(peeled) ? peeled.getTypeArguments() : [];
            if (mark === undefined || inner === undefined) {
              return peeled;
            }
            serverSet ||= mark === 'ServerSet';
            secret ||= mark === 'Secret';
            this._noteSource(peeled, mark, scope, sources);
            peeled = inner;
          }
        })
        .filter((part) => {
          const text = part.getText();
          const isNew = !seen.has(text);
          seen.add(text);
          return isNew;
        });
    }
    const tagFqns = rules.map((r) => r.fqn);
    for (const fqn of new Set(tagFqns.filter((f, index) => tagFqns.indexOf(f) !== index))) {
      scope.warnings?.push(`${fqn}: the tag is written twice; keep one`);
    }
    const [single] = typeNodes;
    let options: unknown;
    let type: TypeNode | undefined;
    // Marks inside the field's union or array (`Secret<string> | undefined`) are read while it
    // is converted (`_reference`); they were left out of the record before (04a-01).
    const outer = { marks: scope.marks, markable: scope.markable, sources: scope.sources };
    const marks = new Set<FieldMark>();
    scope.marks = marks;
    scope.markable = this._markPlaces(typeNodes, scope);
    scope.sources = sources;
    try {
      if (typeNodes.length === 1 && single !== undefined) {
        const format = this._formatUse(single, scope);
        if (format !== undefined) {
          type = refType(format.fqn);
          options = format.options;
        } else {
          type = this.convert(single, scope, at);
        }
      } else if (typeNodes.length > 1) {
        const items = this._intersection(typeNodes, scope, at);
        type = items === undefined ? undefined : intersectionType(...items);
      } else {
        scope.problems.push(
          `${node.getText()}: only tags, no type; write the type the tags constrain`,
        );
      }
    } finally {
      scope.marks = outer.marks;
      scope.markable = outer.markable;
      scope.sources = outer.sources;
    }
    serverSet ||= marks.has('ServerSet');
    secret ||= marks.has('Secret');
    const source = this._sourceOf(node, sources, scope);
    if (type?.kind === 'union' && new Set(scope.formats ?? []).size > 1) {
      scope.warnings?.push(
        `${node.getText()}: a union of formats implies none of their rules; check the value yourself`,
      );
    }
    if (type?.kind === 'ref' && rules.some((r) => r.fqn === type.name)) {
      scope.warnings?.push(`${type.name}: the tag is redundant, the format implies its validator`);
    }
    // A member another member holds is never picked (`string | Email`): the core refuses it too.
    const held = type === undefined ? undefined : unionMembers.heldOf(type, formatPrimitiveOf);
    if (held !== undefined) {
      scope.problems.push(
        held.reason === 'format'
          ? `${node.getText()}: ${held.member} is part of ${held.holder}, so the union is ${held.holder}; write ${held.holder} alone, or drop it: ${held.rest}`
          : `${node.getText()}: ${held.member} and ${held.holder} are one type; keep one`,
      );
    }
    return {
      type: held === undefined && source !== 'bad' ? type : undefined,
      ...(options === undefined ? {} : { options }),
      rules,
      serverSet,
      secret,
      ...(source === undefined || source === 'bad' ? {} : { source }),
    };
  }

  /**
   * Notes the source of an `InHeader<T, 'Name'>` or `InCookie<T, 'name'>` mark; a name that is
   * not a string literal, or not a header or cookie name, is a problem.
   */
  private _noteSource(
    node: TsTypeNode,
    mark: FieldMark,
    scope: Scope,
    sources: (FieldSourceMark | 'bad')[],
  ): void {
    if (mark !== 'InHeader' && mark !== 'InCookie') {
      return;
    }
    const from = mark === 'InHeader' ? 'header' : 'cookie';
    const [, nameNode] = Node.isTypeReference(node) ? node.getTypeArguments() : [];
    if (nameNode === undefined) {
      sources.push({ from });
      return;
    }
    const literal = Node.isLiteralTypeNode(nameNode) ? nameNode.getLiteral() : undefined;
    const name =
      literal !== undefined && Node.isStringLiteral(literal)
        ? literal.getLiteralValue()
        : undefined;
    const pattern = from === 'header' ? HEADER_NAME : COOKIE_NAME;
    if (name === undefined || !pattern.test(name)) {
      scope.problems.push(
        from === 'header'
          ? `${node.getText()}: the header is a string literal of letters, digits and dashes ('Tenant-Id')`
          : `${node.getText()}: the cookie is a string literal of an RFC 6265 token ('cart')`,
      );
      sources.push('bad');
      return;
    }
    sources.push({ from, name });
  }

  /** The one source of a field; two different ones are a problem, `bad` as a bad name is. */
  private _sourceOf(
    node: TsTypeNode,
    sources: readonly (FieldSourceMark | 'bad')[],
    scope: Scope,
  ): FieldSourceMark | 'bad' | undefined {
    if (sources.includes('bad')) {
      return 'bad';
    }
    const marks = sources.filter((m): m is FieldSourceMark => m !== 'bad');
    const [first] = marks;
    if (
      marks.some(
        (other) =>
          other.from !== first?.from ||
          (other.name ?? '').toLowerCase() !== (first.name ?? '').toLowerCase(),
      )
    ) {
      scope.problems.push(
        `${node.getText()}: a field is read from one header or one cookie; keep one InHeader or InCookie`,
      );
      return 'bad';
    }
    return first;
  }

  /**
   * `Discriminated<'type', { cr: Car; tr: Truck }>` or `DiscriminatedKeys<{ type: Car }>` of
   * `@leyyo/rule-types`: the union of the members and the map by their FQNs; else `undefined`.
   */
  private _discriminatedOf(
    node: TsTypeNode,
    scope: Scope,
  ): Pick<FieldReading, 'type' | 'discriminator' | 'discriminatorKeys'> | undefined {
    if (!Node.isTypeReference(node)) {
      return undefined;
    }
    const imported = this._importsOf(scope.file).get(node.getTypeName().getText());
    if (
      imported?.from !== '@leyyo/rule-types' ||
      (imported.name !== 'Discriminated' && imported.name !== 'DiscriminatedKeys')
    ) {
      return undefined;
    }
    const args = node.getTypeArguments();
    const isKeys = imported.name === 'DiscriminatedKeys';
    const fieldNode = isKeys ? undefined : args[0];
    const mapNode = isKeys ? args[0] : args[1];
    const literal =
      fieldNode !== undefined && Node.isLiteralTypeNode(fieldNode)
        ? fieldNode.getLiteral()
        : undefined;
    const field =
      literal !== undefined && Node.isStringLiteral(literal)
        ? literal.getLiteralValue()
        : undefined;
    if ((!isKeys && field === undefined) || mapNode === undefined || !Node.isTypeLiteral(mapNode)) {
      scope.problems.push(
        `${node.getText()}: write ${imported.name}<${isKeys ? '' : "'field', "}{ key: Type; ... }> with a literal field name and an object type of named types`,
      );
      return { type: undefined };
    }
    const map: Record<string, string> = {};
    const members: TypeNode[] = [];
    for (const member of mapNode.getMembers()) {
      const typeNode = Node.isPropertySignature(member) ? member.getTypeNode() : undefined;
      const converted = typeNode === undefined ? undefined : this.convert(typeNode, scope);
      if (!Node.isPropertySignature(member) || converted?.kind !== 'ref') {
        scope.problems.push(
          `${member.getText()}: each member of ${imported.name} is a named type with an FQN, not an inline object type`,
        );
        return { type: undefined };
      }
      map[member.getName().replace(/^['"]|['"]$/g, '')] = converted.name;
      members.push(converted);
    }
    const type = unionType(...members);
    return isKeys
      ? { type, discriminatorKeys: map }
      : { type, discriminator: { field: field ?? '', map } };
  }

  /**
   * The mark nodes (`Secret<string>`) where they mark the field: the field's type itself, a
   * member of its union, a part of its intersection, the items of its array, also nested in
   * these (`(Secret<string> | null)[]`), and inside another mark.
   */
  private _markPlaces(nodes: readonly TsTypeNode[], scope: Scope): Set<TsTypeNode> {
    const found = new Set<TsTypeNode>();
    const visit = (node: TsTypeNode): void => {
      if (Node.isParenthesizedTypeNode(node)) {
        visit(node.getTypeNode());
      } else if (
        Node.isTypeOperatorTypeNode(node) &&
        node.getOperator() === SyntaxKind.ReadonlyKeyword
      ) {
        visit(node.getTypeNode());
      } else if (Node.isArrayTypeNode(node)) {
        visit(node.getElementTypeNode());
      } else if (Node.isUnionTypeNode(node) || Node.isIntersectionTypeNode(node)) {
        node.getTypeNodes().forEach(visit);
      } else if (Node.isTypeReference(node) && this._markOf(node, scope) !== undefined) {
        found.add(node);
        node.getTypeArguments().forEach(visit);
      }
    };
    nodes.forEach(visit);
    return found;
  }

  /**
   * `ServerSet` or `Secret` of `@leyyo/rule-types` with one type argument, `InHeader` or
   * `InCookie` with one or two; else `undefined`.
   */
  private _markOf(node: TsTypeNode, scope: Scope): FieldMark | undefined {
    if (!Node.isTypeReference(node)) {
      return undefined;
    }
    const count = node.getTypeArguments().length;
    const name = node.getTypeName().getText();
    const imported = this._importsOf(scope.file).get(name);
    if (imported?.from !== '@leyyo/rule-types') {
      return undefined;
    }
    if (imported.name === 'ServerSet' || imported.name === 'Secret') {
      return count === 1 ? imported.name : undefined;
    }
    if (imported.name === 'InHeader' || imported.name === 'InCookie') {
      return count === 1 || count === 2 ? imported.name : undefined;
    }
    return undefined;
  }

  /** A format type used with its options (`Iban<{ countries: ['TR'] }>`), read as JSON. */
  private _formatUse(
    node: TsTypeNode,
    scope: Scope,
  ): { readonly fqn: string; readonly options?: unknown } | undefined {
    if (!Node.isTypeReference(node)) {
      return undefined;
    }
    const typeName = node.getTypeName();
    const fqn = Node.isIdentifier(typeName) ? this._formatOf(typeName.getText(), scope) : undefined;
    if (fqn === undefined) {
      return undefined;
    }
    (scope.formats ??= []).push(fqn);
    const [arg] = node.getTypeArguments();
    if (arg === undefined) {
      return { fqn };
    }
    const options = literalValueOf(arg);
    if (!options.isLiteral) {
      scope.warnings?.push(
        `${node.getText()}: the options of a format are read only when written as literals`,
      );
      return { fqn };
    }
    return { fqn, options: options.value };
  }

  /**
   * The rule of a tag (`leyyo.MaxLength<200>`): a qualified name whose namespace is imported from
   * a package (`import type { leyyo } from '@leyyo/rule-types'`) and names an interface with the
   * FQN of its rule; the type argument, written as literals, are its options.
   */
  private _tagOf(node: TsTypeNode, scope: Scope): ReadRule | undefined {
    if (!Node.isTypeReference(node)) {
      return undefined;
    }
    const typeName = node.getTypeName();
    const tag = Node.isQualifiedName(typeName)
      ? this._tagByName(
          typeName.getLeft().getText(),
          typeName.getRight().getText(),
          node.getTypeArguments(),
          node.getText(),
          scope,
        )
      : undefined;
    return tag ?? this._ownTag(typeName, node.getTypeArguments(), node.getText(), scope);
  }

  /**
   * The rule of a tag the project declares itself (`foobar.TaxRule<{ rate: 20 }>`, `TaxRule<...>`):
   * the name resolved through the project's imports and namespaces to an interface or a type
   * alias of `RuleTag` of `@leyyo/rule-types` with its FQN; `undefined` for any other type.
   */
  private _ownTag(
    name: Node,
    typeArgs: readonly TsTypeNode[],
    text: string,
    scope: Scope,
  ): ReadRule | undefined {
    const symbol = name.getSymbol();
    const target = symbol?.isAlias() === true ? symbol.getAliasedSymbol() : symbol;
    const fqn = target
      ?.getDeclarations()
      .map((d) =>
        Node.isInterfaceDeclaration(d) || Node.isTypeAliasDeclaration(d) ? tagFqnOf(d) : undefined,
      )
      .find((f) => f !== undefined);
    return fqn === undefined ? undefined : this._withOptions(fqn, typeArgs, text, scope);
  }

  /** A rule of `fqn` with the first type argument, written as literals, as its options. */
  private _withOptions(
    fqn: string,
    typeArgs: readonly TsTypeNode[],
    text: string,
    scope: Scope,
  ): ReadRule {
    const [arg] = typeArgs;
    if (arg === undefined) {
      return { fqn };
    }
    const options = literalValueOf(arg);
    if (!options.isLiteral) {
      scope.warnings?.push(`${text}: the options of a tag are read only as literals`);
      return { fqn };
    }
    return { fqn, options: options.value };
  }

  /**
   * The rule of a tag an interface extends (`interface X extends leyyo.RequiresAny<['a', 'b']>`,
   * `leyyo.Strict`); `undefined` for any other parent.
   */
  heritageTag(node: ExpressionWithTypeArguments, scope: Scope): ReadRule | undefined {
    const expression = node.getExpression();
    const tag = Node.isPropertyAccessExpression(expression)
      ? this._tagByName(
          expression.getExpression().getText(),
          expression.getName(),
          node.getTypeArguments(),
          node.getText(),
          scope,
        )
      : undefined;
    if (tag !== undefined) {
      return tag;
    }
    const name = Node.isPropertyAccessExpression(expression)
      ? expression.getNameNode()
      : expression;
    return this._ownTag(name, node.getTypeArguments(), node.getText(), scope);
  }

  /** The rule a tag `space.name` names, with its type argument read as its options. */
  private _tagByName(
    space: string,
    name: string,
    typeArgs: readonly TsTypeNode[],
    text: string,
    scope: Scope,
  ): ReadRule | undefined {
    const imported = this._importsOf(scope.file).get(space);
    if (imported === undefined || imported.from.startsWith('.')) {
      return undefined;
    }
    const target = this._packageFile(imported.from)
      ?.getExportDeclarations()
      .find((d) => d.getNamespaceExport()?.getName() === imported.name)
      ?.getModuleSpecifierSourceFile();
    const declaration = target?.getInterface(name) ?? target?.getTypeAlias(name);
    const fqn = declaration === undefined ? undefined : tagFqnOf(declaration);
    return fqn === undefined ? undefined : this._withOptions(fqn, typeArgs, text, scope);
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

  /**
   * The members of a union. Its inline object types are named from the path (cli-421), never by
   * a counter, as the core names derived types (`contractNames`): one object type of a field's
   * union takes the field's FQN (`{ ... } | undefined`); several, or those of a union alias, add
   * the value of the field of literal values that tells them apart (`velo.scheduler.Notice.started`
   * for `{ type: 'started' }`, kebab-case values in camelCase). Without such a field they have no
   * stable name: a problem, and they are left without a type expression.
   * @param nodes The members.
   * @param scope Where they are converted.
   * @param at The FQN of the path of the union: the field's, or the alias's.
   * @param isField Whether the union is a field's type; the members of an alias's union always
   * add their value, since the alias's FQN is its own record.
   */
  convertMembers(
    nodes: readonly TsTypeNode[],
    scope: Scope,
    at: string | undefined,
    isField: boolean,
  ): TypeNode[] | undefined {
    const objects = nodes.filter((n) => Node.isTypeLiteral(this._unwrapped(n)));
    let paths = new Map<TsTypeNode, string>();
    if (at !== undefined && scope.inline !== undefined && objects.length > 0) {
      const [single] = objects;
      if (isField && objects.length === 1 && single !== undefined) {
        paths.set(single, at);
      } else {
        const named = this._memberPaths(objects, at, scope);
        if (named === undefined) {
          return undefined;
        }
        paths = named;
      }
    }
    const items = nodes.map((n) => this.convert(n, scope, paths.get(n)));
    return items.every((i) => i !== undefined) ? items : undefined;
  }

  /**
   * The FQN of each inline object type of a union, `{at}.{value}` by the first field (in the order
   * of the first member) that every one of them has, not optional, with a literal of another value
   * in each; `undefined` with a problem when none tells them apart or a value is no FQN segment.
   */
  private _memberPaths(
    objects: readonly TsTypeNode[],
    at: string,
    scope: Scope,
  ): Map<TsTypeNode, string> | undefined {
    const literals = objects.map((o) =>
      this._literalFieldsOf(this._unwrapped(o) as TypeLiteralNode),
    );
    const [first] = literals;
    const field = [...(first?.keys() ?? [])].find((name) => {
      const values = literals.map((l) => l.get(name));
      return (
        values.every((v) => v !== undefined) &&
        new Set(values.map((v) => JSON.stringify(v))).size === values.length
      );
    });
    const text = objects.map((o) => o.getText()).join(' | ');
    if (field === undefined) {
      scope.problems.push(
        `${text}: the object types of the union share no field of literal values that tells them apart, so they have no stable name (${at}.<value>); give it one (a field such as type: 'started' in each) or export an interface for each member`,
      );
      return undefined;
    }
    const paths = new Map<TsTypeNode, string>();
    for (const [index, node] of objects.entries()) {
      const value = literals[index]?.get(field);
      const segment = String(value).replace(/-+([A-Za-z0-9])/g, (_, c: string) => c.toUpperCase());
      if (!FQN_SEGMENT.test(segment)) {
        scope.problems.push(
          `${text}: the value ${JSON.stringify(value)} of ${field} is no segment of an FQN, so the member has no stable name (${at}.<value>); export an interface for each member`,
        );
        return undefined;
      }
      paths.set(node, `${at}.${segment}`);
    }
    return paths;
  }

  /** The type inside parentheses and `readonly`. */
  private _unwrapped(node: TsTypeNode): TsTypeNode {
    if (Node.isParenthesizedTypeNode(node)) {
      return this._unwrapped(node.getTypeNode());
    }
    if (Node.isTypeOperatorTypeNode(node) && node.getOperator() === SyntaxKind.ReadonlyKeyword) {
      return this._unwrapped(node.getTypeNode());
    }
    return node;
  }

  /**
   * The fields of an object type whose type is one literal (`type: 'started'`, `ok: true`), not
   * optional, by name in their written order, with their values.
   */
  private _literalFieldsOf(node: TypeLiteralNode): Map<string, string | number | boolean> {
    const fields = new Map<string, string | number | boolean>();
    for (const member of node.getProperties()) {
      const typeNode = member.getTypeNode();
      const literal =
        typeNode !== undefined && Node.isLiteralTypeNode(typeNode) && !member.hasQuestionToken()
          ? typeNode.getLiteral()
          : undefined;
      if (literal === undefined) {
        continue;
      }
      if (Node.isStringLiteral(literal) || Node.isNoSubstitutionTemplateLiteral(literal)) {
        fields.set(member.getName(), literal.getLiteralValue());
      } else if (Node.isNumericLiteral(literal)) {
        fields.set(member.getName(), literal.getLiteralValue());
      } else if (Node.isTrueLiteral(literal) || Node.isFalseLiteral(literal)) {
        fields.set(member.getName(), Node.isTrueLiteral(literal));
      }
    }
    return fields;
  }

  /** The members of an intersection; its one inline object type, if one, takes the path. */
  private _intersection(
    nodes: readonly TsTypeNode[],
    scope: Scope,
    at: string | undefined,
  ): TypeNode[] | undefined {
    const objects = nodes.filter((n) => Node.isTypeLiteral(this._unwrapped(n)));
    const items = nodes.map((n) =>
      this.convert(n, scope, objects.length === 1 && objects[0] === n ? at : undefined),
    );
    if (!items.every((i) => i !== undefined)) {
      return undefined;
    }
    // `string & Secret<string>` is `string & string` once the mark is read: one is enough.
    const seen = new Set<string>();
    return items.filter((i) => {
      const key = JSON.stringify(i);
      const isNew = !seen.has(key);
      seen.add(key);
      return isNew;
    });
  }

  /**
   * A tuple, named members (`[a: string, b?: number]`) as unnamed ones. A type expression has
   * fixed-length tuples only, so optional members become a union of the lengths they allow
   * (`[string] | [string, number]`; with `exactOptionalPropertyTypes`, as leyyo builds, an
   * optional member holds no `undefined`) and a tuple of one rest member (`[...rest: T[]]`) its
   * array; a rest member next to others has no type expression.
   */
  private _tuple(node: TsTypeNode, scope: Scope): TypeNode | undefined {
    const elements = node.asKindOrThrow(SyntaxKind.TupleType).getElements();
    const members = elements.map((e) => tupleMemberOf(e));
    const rest = members.find((m) => m.isRest);
    if (rest !== undefined) {
      if (members.length === 1) {
        return this.convert(rest.type, scope);
      }
      this._fail(node, scope, 'a rest member of a tuple with other members');
      return undefined;
    }
    const items = this._all(
      members.map((m) => m.type),
      scope,
    );
    if (items === undefined) {
      return undefined;
    }
    const required = members.filter((m) => !m.isOptional).length;
    if (required === items.length) {
      return tupleType(...items);
    }
    const lengths: TypeNode[] = [];
    for (let length = required; length <= items.length; length++) {
      lengths.push(tupleType(...items.slice(0, length)));
    }
    return unionType(...lengths);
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

  private _reference(node: TsTypeNode, scope: Scope, at?: string): TypeNode | undefined {
    const reference = node.asKindOrThrow(SyntaxKind.TypeReference);
    const typeName = reference.getTypeName();
    if (!Node.isIdentifier(typeName)) {
      if (this._tagOf(node, scope) !== undefined) {
        scope.problems.push(
          `${node.getText()}: a tag is read only on the type of a field itself (\`string & leyyo.Trim\`), not inside another type`,
        );
        return undefined;
      }
      this._fail(node, scope, 'a qualified name');
      return undefined;
    }
    const name = typeName.getText();
    const mark = this._markOf(node, scope);
    const [marked] = reference.getTypeArguments();
    if (mark !== undefined && marked !== undefined) {
      // A mark is no type of its own: the type is what it marks. It marks the field only where
      // `convertField` reads it (`_markPlaces`); elsewhere it is noted, never dropped silently.
      if (scope.marks !== undefined && scope.markable?.has(node) === true) {
        scope.marks.add(mark);
        if (scope.sources !== undefined) {
          this._noteSource(node, mark, scope, scope.sources);
        }
      } else {
        scope.warnings?.push(
          `${node.getText()}: ${mark}<T> marks a field only on its type, a member of its union or the items of its array; here it marks nothing`,
        );
      }
      return this.convert(marked, scope);
    }
    const settled = scope.params.has(name) ? undefined : this._setting(name, scope);
    if (settled === 'ignore') {
      scope.isIgnored = true;
      return undefined;
    }
    if (settled !== undefined) {
      return parseType(settled);
    }
    const format = scope.params.has(name) ? undefined : this._formatOf(name, scope);
    if (format !== undefined) {
      (scope.formats ??= []).push(format);
      if (reference.getTypeArguments().length > 0) {
        scope.warnings?.push(
          `${reference.getText()}: the options of a format go to its validator's decorator next to @Field; write it yourself`,
        );
      }
      return refType(format);
    }
    const written = this._all(reference.getTypeArguments(), scope);
    if (written === undefined) {
      return undefined;
    }
    if (scope.params.has(name) && written.length === 0) {
      return refType(name);
    }
    const generic = GENERICS[name];
    if (generic !== undefined) {
      return refType(generic, ...written);
    }
    // A type parameter left out takes its default (`DisplayLookup` is `DisplayLookup<string>`):
    // the record names every argument, the runtime checks their number.
    const args = scope.params.has(name) ? written : this._withDefaults(typeName, written, scope);
    if (args === undefined) {
      return undefined;
    }
    if (UTILITIES.has(name) && args.length > 0 && !this._importsOf(scope.file).has(name)) {
      return refType(name, ...args);
    }
    if (WRAPPERS.has(name) && args.length === 1 && args[0] !== undefined) {
      return args[0];
    }
    if (name === 'Readonly' && args.length === 1 && args[0] !== undefined) {
      return args[0];
    }
    if (name === 'Date' && args.length === 0) {
      return refType('date');
    }
    // The keys of data are texts: JSON has no other (`Record<PropertyKey, unknown>`).
    if (name === 'PropertyKey' && args.length === 0 && !this._importsOf(scope.file).has(name)) {
      return refType('string');
    }
    // A mapped type alias (`StoredValue<JobPause>`) is written out as its form in the expression.
    const mapped = scope.params.has(name) ? undefined : this._mappedOf(name, args, scope, node);
    if (mapped !== undefined) {
      return mapped.node;
    }
    // A literal of a package that registers nothing (a types-only package, `lit.1.4`) has no FQN:
    // its values are written out, and a template literal is a text (cli-465).
    const literal = scope.params.has(name) ? undefined : this._literalAliasOf(name, scope);
    if (literal !== undefined) {
      const probe: Scope = { file: scope.file, params: scope.params, problems: [] };
      const known = this._fqnOf(name, probe);
      if (known === undefined) {
        return literal;
      }
      return refType(known, ...args);
    }
    // A type of a library with no leyyo records (no manifest, no types.json) has no FQN: its
    // fields are written into the record under the field's path, with a note (cli-17).
    const flat =
      scope.params.has(name) || args.length > 0 || at === undefined || scope.inline === undefined
        ? undefined
        : this._flatOf(name, scope);
    if (flat !== undefined && at !== undefined) {
      scope.warnings?.push(
        `${name} of ${flat.from} has no leyyo records; its fields are written into ${at}`,
      );
      scope.inline?.(flat.node, at, new Set());
      return refType(at);
    }
    const fqn = this._fqnOf(name, scope);
    return fqn === undefined ? undefined : refType(fqn, ...args);
  }

  /**
   * The object type of a name a library with no leyyo records declares, to write it into the
   * record that uses it: an interface without parents or type parameters, or a type alias of an
   * object type without type parameters. The name is imported from such a package, or met inside
   * one of its declaration files (a field of a type written in already). `undefined` for any other
   * name: it keeps its FQN, or its problem.
   */
  private _flatOf(
    name: string,
    scope: Scope,
  ): { readonly node: TypeLiteralNode | InterfaceDeclaration; readonly from: string } | undefined {
    const imported = this._importsOf(scope.file).get(name);
    const isLibraryFile = this._types !== undefined && scope.file.getProject() === this._types;
    let declarations: readonly Node[];
    let from: string;
    if (imported !== undefined && !imported.from.startsWith('.')) {
      from = imported.from;
      const hasRecords =
        this._deps.some((m) => from === m.package.name || from.startsWith(`${m.package.name}/`)) ||
        this._foreignFqn(from, imported.name) !== undefined ||
        this._undeclaredWithRecords(from) !== undefined;
      if (hasRecords) {
        return undefined;
      }
      declarations = this._packageFile(from)?.getExportedDeclarations().get(imported.name) ?? [];
    } else if (isLibraryFile) {
      from = packageOfFile(scope.file.getFilePath());
      const file = imported === undefined ? scope.file : imported.target;
      const original = imported?.name ?? name;
      declarations = [file?.getInterface(original), file?.getTypeAlias(original)].filter(
        (d) => d !== undefined,
      );
    } else {
      return undefined;
    }
    for (const declaration of declarations) {
      if (
        Node.isInterfaceDeclaration(declaration) &&
        declaration.getTypeParameters().length === 0 &&
        declaration.getExtends().length === 0
      ) {
        return { node: declaration, from };
      }
      const aliased = Node.isTypeAliasDeclaration(declaration)
        ? declaration.getTypeNode()
        : undefined;
      if (
        Node.isTypeAliasDeclaration(declaration) &&
        declaration.getTypeParameters().length === 0 &&
        aliased !== undefined &&
        Node.isTypeLiteral(aliased)
      ) {
        return { node: aliased, from };
      }
    }
    return undefined;
  }

  /**
   * The type arguments of a generic with the left-out ones filled in by their defaults
   * (`interface DisplayLookup<I = string>`: `DisplayLookup` gives `[string]`). A default is
   * converted where the generic is declared and may name the parameters before it
   * (`<A = number, B = A[]>`). The arguments as written when the name is no generic of the
   * project or its packages, or a left-out parameter has no default (its use is checked elsewhere).
   */
  private _withDefaults(
    name: Node,
    args: readonly TypeNode[],
    scope: Scope,
  ): readonly TypeNode[] | undefined {
    const declaration = (declarationsByPath(name) ?? declarationsOf(name)).find(
      (d) =>
        (Node.isInterfaceDeclaration(d) ||
          Node.isTypeAliasDeclaration(d) ||
          Node.isClassDeclaration(d)) &&
        d.getTypeParameters().length > args.length,
    );
    if (
      declaration === undefined ||
      !(
        Node.isInterfaceDeclaration(declaration) ||
        Node.isTypeAliasDeclaration(declaration) ||
        Node.isClassDeclaration(declaration)
      )
    ) {
      return args;
    }
    const parameters = declaration.getTypeParameters();
    const names = parameters.map((p) => p.getName());
    const filled = [...args];
    const inner: Scope = {
      ...scope,
      file: declaration.getSourceFile(),
      params: new Set(names),
    };
    for (const parameter of parameters.slice(args.length)) {
      const fallback = parameter.getDefault();
      if (fallback === undefined) {
        return args;
      }
      const converted = this.convert(fallback, inner);
      if (converted === undefined) {
        return undefined;
      }
      const bindings = new Map(filled.map((a, index) => [names[index] ?? '', a] as const));
      filled.push(substituteType(converted, bindings));
    }
    return filled;
  }

  /**
   * Whether this package neither depends on nor imports `@leyyo/core`, so it registers nothing
   * (a types-only package, `lit.1.4`).
   */
  private _typesOnly(): boolean {
    if (this._isTypesOnly === undefined) {
      const file = path.join(this._dir, 'package.json');
      const json = fs.existsSync(file)
        ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, string>>)
        : {};
      const dependsOnCore = ['dependencies', 'peerDependencies'].some(
        (k) => json[k]?.['@leyyo/core'] !== undefined,
      );
      const importsCore = this._project
        .getSourceFiles()
        .some((f) =>
          f.getImportDeclarations().some((d) => d.getModuleSpecifierValue() === '@leyyo/core'),
        );
      this._isTypesOnly = !dependsOnCore && !importsCore;
    }
    return this._isTypesOnly;
  }

  /**
   * The values of a type alias that is a literal, read with the type checker, so
   * `(typeof ITEMS)[number]` and its declaration file (`readonly ["a", "b"]`) read alike: one value
   * or a union of strings, numbers or booleans; a template literal (`` `${T}.${string}` ``) is a
   * text. `undefined` for any other alias or name. The alias is found in the file, a module of the
   * package, or another package's declaration files.
   */
  private _literalAliasOf(name: string, scope: Scope): TypeNode | undefined {
    const imported = this._importsOf(scope.file).get(name);
    const alias = this._aliasOf(name, scope);
    // A literal of this package counts only when the package registers nothing; one of a package
    // with @leyyo/core is registered with defineLiteral and named by its FQN.
    if (alias === undefined || (imported?.from.startsWith('.') !== false && !this._typesOnly())) {
      return undefined;
    }
    const type = alias.getType();
    if (type.isTemplateLiteral()) {
      return refType('leyyo.core.PlainText');
    }
    const parts = type.isUnion() ? type.getUnionTypes() : [type];
    const values: (string | number | boolean)[] = [];
    for (const part of parts) {
      const value = part.isBooleanLiteral()
        ? part.getText() === 'true'
        : part.isStringLiteral() || part.isNumberLiteral()
          ? part.getLiteralValue()
          : undefined;
      if (value === undefined || typeof value === 'object') {
        return undefined;
      }
      values.push(value);
    }
    const [only] = values;
    if (only === undefined) {
      return undefined;
    }
    return values.length === 1
      ? literalType(only)
      : unionType(...values.map((v) => literalType(v)));
  }

  /**
   * The type alias a name stands for in a file: declared there, in a module of the package, or in
   * another package's declaration files; `undefined` for any other name.
   */
  private _aliasOf(name: string, scope: Scope): TypeAliasDeclaration | undefined {
    const imported = this._importsOf(scope.file).get(name);
    if (imported === undefined) {
      return scope.file.getTypeAlias(name);
    }
    if (imported.from.startsWith('.')) {
      return imported.target?.getTypeAlias(imported.name);
    }
    const declaration = this._packageFile(imported.from)
      ?.getExportedDeclarations()
      .get(imported.name)
      ?.find((d) => Node.isTypeAliasDeclaration(d));
    return declaration !== undefined && Node.isTypeAliasDeclaration(declaration)
      ? declaration
      : undefined;
  }

  /**
   * The form of a use of a mapped type alias in the type expression (cli-421): over the keys of a
   * type parameter `T`, `{ [K in keyof T]: T[K] }` is `T`, `{ [K in keyof T]: T[K] extends From ?
   * To : T[K] }` is `ReplaceFields<T, From, To>` of `@leyyo/core`; `?` wraps it in `Partial`, `-?`
   * in `Required`, `readonly` changes nothing. `undefined` when the name is no mapped type alias;
   * `{ node: undefined }` with a problem for a mapped type of any other form.
   * @param name The name the use refers to.
   * @param args The use's type arguments, converted.
   * @param scope Where the use is converted.
   * @param use The use, for the text of a problem.
   */
  private _mappedOf(
    name: string,
    args: readonly TypeNode[],
    scope: Scope,
    use: TsTypeNode,
  ): { readonly node: TypeNode | undefined } | undefined {
    const alias = this._aliasOf(name, scope);
    const body = alias?.getTypeNode();
    if (alias === undefined || body === undefined || !Node.isMappedTypeNode(body)) {
      return undefined;
    }
    const params = alias.getTypeParameters().map((p) => p.getName());
    const form = mappedFormOf(body, params);
    if (form === undefined) {
      this._fail(
        use,
        scope,
        'a mapped type other than { [K in keyof T]: T[K] } or { [K in keyof T]: T[K] extends From ? To : T[K] }',
      );
      return { node: undefined };
    }
    const source = args[params.indexOf(form.source)];
    if (source === undefined) {
      this._fail(use, scope, 'a mapped type alias without its type argument');
      return { node: undefined };
    }
    let node: TypeNode = source;
    if (form.from !== undefined && form.to !== undefined) {
      // From and To are converted where the alias is declared; they may not name its parameters.
      const inner: Scope = { ...scope, file: alias.getSourceFile(), params: new Set() };
      const from = this.convert(form.from, inner);
      const to = this.convert(form.to, inner);
      if (from === undefined || to === undefined) {
        return { node: undefined };
      }
      node = refType('ReplaceFields', source, from, to);
    }
    return {
      node:
        form.optional === 'add'
          ? refType('Partial', node)
          : form.optional === 'remove'
            ? refType('Required', node)
            : node,
    };
  }

  /**
   * The FQN of a shape of another package by its export name, from that package's `types.json`
   * (`dist/assets/leyyo/types.json`, or `src/assets` of a linked one); its scope goes into the
   * `packages` map.
   */
  private _foreignFqn(specifier: string, name: string): string | undefined {
    const pkg = specifier.startsWith('@')
      ? specifier.split('/').slice(0, 2).join('/')
      : (specifier.split('/')[0] ?? specifier);
    let fqns = this._foreign.get(pkg);
    if (fqns === undefined) {
      fqns = [];
      const folder = packageFolderOf(this._dir, pkg);
      for (const sub of ['dist', 'src']) {
        const file = path.join(sub, 'assets', 'leyyo', 'types.json');
        if (folder !== undefined && fs.existsSync(path.join(folder, file))) {
          fqns = Object.keys(dependencyFile.read(folder, file)?.['types'] ?? {});
          break;
        }
      }
      this._foreign.set(pkg, fqns);
    }
    const found = fqns.filter((f) => f.endsWith(`.${name}`));
    const [only] = found;
    if (found.length !== 1 || only === undefined) {
      return undefined;
    }
    this._packages.set(only.slice(0, only.lastIndexOf('.')), pkg);
    return only;
  }

  /**
   * What the settings say of a name: `ignore`, the type expression that replaces it, or nothing.
   * A key is the name as written (`Decimal`), `package#Export` or the FQN of the name.
   */
  private _setting(name: string, scope: Scope): string | undefined {
    const { ignore = [], replace = {} } = this._settings;
    if (ignore.length === 0 && Object.keys(replace).length === 0) {
      return undefined;
    }
    const imported = this._importsOf(scope.file).get(name);
    const keys = [name];
    if (imported !== undefined && !imported.from.startsWith('.')) {
      keys.push(`${imported.from}#${imported.name}`);
    }
    for (const key of keys) {
      if (ignore.includes(key)) {
        this._matched.add(key);
        return 'ignore';
      }
      const replacement = replace[key];
      if (replacement !== undefined) {
        this._matched.add(key);
        return replacement;
      }
    }
    // By FQN last: only names with one, read without a problem when there is none.
    const probe: Scope = { file: scope.file, params: scope.params, problems: [] };
    const fqn = this._fqnOf(name, probe);
    if (fqn !== undefined && ignore.includes(fqn)) {
      this._matched.add(fqn);
      return 'ignore';
    }
    if (fqn !== undefined && replace[fqn] !== undefined) {
      this._matched.add(fqn);
      return replace[fqn];
    }
    return undefined;
  }

  /**
   * The FQN of the validator of a format type: the name is a type alias of `Format<'F', ...>` or
   * `Constrained<'F', ...>` (`Iban` of `@leyyo/rule-types`, or one of the project), declared in
   * the file, imported from a module of the package, or from a package's declaration files.
   */
  private _formatOf(name: string, scope: Scope): string | undefined {
    const imported = this._importsOf(scope.file).get(name);
    if (imported === undefined) {
      const alias = scope.file.getTypeAlias(name);
      return alias === undefined ? undefined : formatFqnOf(alias);
    }
    if (imported.from.startsWith('.')) {
      const alias = imported.target?.getTypeAlias(imported.name);
      return alias === undefined ? undefined : formatFqnOf(alias);
    }
    const declaration = this._packageFile(imported.from)
      ?.getExportedDeclarations()
      .get(imported.name)
      ?.find((d) => Node.isTypeAliasDeclaration(d));
    return declaration !== undefined && Node.isTypeAliasDeclaration(declaration)
      ? formatFqnOf(declaration)
      : undefined;
  }

  /** The entry declaration file of a package, found from the package's folder up. */
  private _packageFile(specifier: string): SourceFile | undefined {
    if (this._packageFiles.has(specifier)) {
      return this._packageFiles.get(specifier);
    }
    const dts = declarationFileOf(this._dir, specifier);
    let file: SourceFile | undefined;
    if (dts !== undefined) {
      this._types ??= packageReading.sideProject(
        this._dir,
        'types',
        () =>
          new Project({
            skipAddingFilesFromTsConfig: true,
            compilerOptions: {
              module: ModuleKind.NodeNext,
              moduleResolution: ModuleResolutionKind.NodeNext,
              allowImportingTsExtensions: true,
            },
          }),
      );
      file = this._types.addSourceFileAtPath(dts);
      this._types.resolveSourceFileDependencies();
    }
    this._packageFiles.set(specifier, file);
    return file;
  }

  /**
   * The package of module `from` when the project's package.json does not list it while it is
   * installed with a leyyo manifest (it came in through another dependency); `undefined` else.
   */
  private _undeclaredWithRecords(from: string): string | undefined {
    if (from.startsWith('.') || from.startsWith('node:')) {
      return undefined;
    }
    const pkg = manifestRef.packageOf(from);
    if (this._declared === undefined) {
      const json = dependencyFile.read(this._dir, 'package.json') ?? {};
      this._declared = new Set(
        ['dependencies', 'peerDependencies', 'devDependencies'].flatMap((k) =>
          Object.keys((json[k] as Record<string, unknown> | undefined) ?? {}),
        ),
      );
    }
    if (this._declared.has(pkg)) {
      return undefined;
    }
    const installed = installedDir(this._dir, pkg);
    return installed !== undefined && builtManifest.read(fs.realpathSync(installed)) !== undefined
      ? pkg
      : undefined;
  }

  /** The names of the dependencies in the project's package.json, read once. */
  private _declared: Set<string> | undefined;

  /** The FQN of a name of a file: from the package's manifest, or the one it is imported from. */
  private _fqnOf(name: string, scope: Scope): string | undefined {
    const imported = this._importsOf(scope.file).get(name);
    const from = imported?.from;
    const manifest =
      from === undefined || from.startsWith('.')
        ? this._own
        : this._deps.find((m) => from === m.package.name || from.startsWith(`${m.package.name}/`));
    const original = imported?.name ?? name;
    if (manifest !== undefined && manifest !== this._own && from !== undefined) {
      const known = this._sharedFqnOf(manifest, from, original, scope);
      if (known !== undefined) {
        return known.fqn;
      }
    }
    if (
      manifest === undefined ||
      (manifest !== this._own && !manifest.entries.some((e) => e.name === original))
    ) {
      // A shape of another package (a types-only package too) is found in its types.json.
      const foreign = from === undefined ? undefined : this._foreignFqn(from, original);
      if (foreign !== undefined) {
        return foreign;
      }
    }
    if (manifest === undefined) {
      const undeclared = from === undefined ? undefined : this._undeclaredWithRecords(from);
      if (undeclared !== undefined) {
        // Its records exist but are read only for a dependency: the type would lose its fields
        // without a word (nvl-1081).
        scope.problems.push(
          `${name} comes from ${undeclared}, which is not a dependency of ${this._own.package.name}; add ${undeclared} to its dependencies, so leyyo gen reads its records`,
        );
        return undefined;
      }
      (scope.foreign ?? scope.problems).push(
        `${name} comes from ${String(from)}, which has no leyyo manifest`,
      );
      return undefined;
    }
    let entries = manifest.entries.filter((e) => e.name === original && e.fqn !== undefined);
    if (imported === undefined) {
      // Not imported: the name is declared in this file, never another one of the package.
      if (!isDeclaredIn(scope.file, name)) {
        // A global of the platform (`AbortSignal`, `EventTarget`) is a runtime object, no data.
        if (libGlobals.helpers().has(name)) {
          scope.problems.push(
            `${name} is a type helper of TypeScript and has no type expression here; write the type out, or, for fields, name it in a type alias (type NewOrder = Omit<Order, 'id'> & { note: string }) with Pick, Omit, Partial or Required`,
          );
          return undefined;
        }
        if (libGlobals.names().has(name)) {
          scope.warnings?.push(`${name} is a global of JavaScript or the DOM, no data; left out`);
          return undefined;
        }
        scope.problems.push(
          `${name} is neither imported nor declared in ${path.basename(scope.file.getFilePath())}; import it from the module that declares it`,
        );
        return undefined;
      }
      entries = entries.filter((e) => this._isOf(e.file, scope.file, name));
    } else if (imported.target !== undefined && isDeclaredIn(imported.target, original)) {
      // From a module of the package that declares it: that declaration, not a namesake.
      const target = imported.target;
      entries = entries.filter((e) => this._isOf(e.file, target, original));
    } else if (manifest === this._own) {
      // Through a file that re-exports it, also under another name: the class that file means.
      const cls = this.classes.find(scope.file, name);
      const className = cls?.getName() ?? original;
      if (this.classes.isShared(className)) {
        const fqn = this.fqnOfClass(cls);
        if (fqn === undefined) {
          scope.problems.push(
            cls === undefined
              ? `${original} is a name of several classes of the package, and ${String(from)} does not lead to one of them; import it from the file that declares it`
              : `${className} of ${relativeOf(this._dir, cls.getSourceFile())} has no FQN; give it one (@Fqn(FQN.of('${className}')))`,
          );
        }
        return fqn;
      }
    }
    const fqns = [...new Set(entries.map((e) => e.fqn))];
    const [fqn] = fqns;
    if (fqns.length === 1 && fqn !== undefined) {
      if (manifest !== this._own && manifest.fqnPrefix !== undefined) {
        this._packages.set(manifest.fqnPrefix, manifest.package.name);
      }
      return fqn;
    }
    // A name declared in this file is the shape of that name only when it is exported here; else
    // it is another type, and the exported one is a namesake in another file.
    const isShape =
      manifest === this._own && (imported !== undefined || exportsShape(scope.file, name));
    const shape = isShape ? this._shapes.get(original) : undefined;
    if (fqns.length === 0 && shape !== undefined) {
      return shape;
    }
    const unexported =
      manifest === this._own && fqns.length === 0 && imported === undefined
        ? unexportedShapeOf(scope.file, name)
        : undefined;
    const message =
      unexported !== undefined
        ? `${original} is ${unexported === 'interface' ? 'an interface' : 'a type alias'} that is not exported, so it has no FQN; export it (export ${unexported} ${original}) and it is recorded under the package's prefix`
        : fqns.length === 0
          ? `${original} has no FQN in ${manifest.package.name}; give it one (@Fqn(FQN), defineLiteral(..., FQN.of('${original}')))`
          : `${original} has several FQNs in ${manifest.package.name}: ${fqns.join(', ')}`;
    (manifest === this._own ? scope.problems : (scope.foreign ?? scope.problems)).push(message);
    return undefined;
  }

  /**
   * The FQN of a class another package exports as `name` from `module`, when the name alone does
   * not say which class it is there (`sameNames`); `undefined` when it does. Without an FQN it is
   * a problem.
   */
  private _sharedFqnOf(
    manifest: Manifest,
    module: string,
    name: string,
    scope: Scope,
  ): { readonly fqn: string | undefined } | undefined {
    const spec = manifestRef.ofPackage(module, name);
    const same = (manifest.sameNames ?? []).filter(
      (s) => s.exports?.includes(spec) === true || (s.name === name && s.ref !== name),
    );
    if (same.length === 0) {
      return undefined;
    }
    const found = manifestRef.resolve(spec, manifest);
    if (found?.fqn === undefined) {
      (scope.foreign ?? scope.problems).push(
        found?.isUnclear === true
          ? `${name} is a name of several classes of ${manifest.package.name}, and ${module} exports none of them`
          : `${name} of ${module} has no FQN in ${manifest.package.name}`,
      );
    } else if (manifest.fqnPrefix !== undefined) {
      this._packages.set(manifest.fqnPrefix, manifest.package.name);
    }
    return { fqn: found?.fqn };
  }

  /**
   * Whether a manifest entry of the package (its file, relative to the package) belongs to the
   * declaration of `name` in `file`: it is in `file` (`@Fqn` on a class), or its file imports
   * `name` or `{name}Items` from `file` (`defineLiteral(StatusItems, ...)` in `literals.ts`, with
   * `StatusItems` from `./status`).
   */
  private _isOf(entryFile: string, file: SourceFile, name: string): boolean {
    const absolute = path.join(this._dir, entryFile);
    if (path.resolve(absolute) === path.resolve(file.getFilePath())) {
      return true;
    }
    const definer = this._project.getSourceFile(absolute);
    if (definer === undefined) {
      return false;
    }
    return definer.getImportDeclarations().some((d) => {
      const target = relativeTarget(definer, d) ?? d.getModuleSpecifierSourceFile();
      return (
        target === file &&
        d.getNamedImports().some((n) => [name, `${name}Items`].includes(n.getName()))
      );
    });
  }

  /**
   * Warnings on what a field says twice: a validator its format already implies
   * (`@IsEmail() mail: Email`), `@ServerSet()` / `@Secret()` on a `ServerSet<T>` / `Secret<T>`, and
   * on an `@Infer` class a `@Field(...)` that repeats the TypeScript type.
   */
  redundancies(
    property: PropertyDeclaration,
    reading: FieldReading,
    scope: Scope,
    isInfer: boolean,
  ): void {
    const type = reading.type;
    const members = type === undefined ? [] : type.kind === 'union' ? type.items : [type];
    const formats = new Set(members.flatMap((m) => (m.kind === 'ref' ? [m.name] : [])));
    const decorated = property
      .getDecorators()
      .map((decorator) => ({ decorator, fqn: this._decoratorFqn(decorator, scope.file) }));
    // A covered pipe is noted only when it is safe to drop: the field's only explicit pipe, or the
    // first one written, where the implied pipe runs. Pipes run in order, so dropping one that
    // stands after another may move it; then nothing is said. Tags and decorators have no order
    // between them, so a pipe of one beside pipes of the other is never safe.
    const pipeTags = reading.rules.filter((r) => this._isPipe(r.fqn));
    const pipeDecorators = decorated.filter((d) => d.fqn !== undefined && this._isPipe(d.fqn));
    for (const rule of reading.rules) {
      for (const format of formats) {
        if (
          rule.options === undefined &&
          this._isCovered(format, rule.fqn) &&
          (!this._isPipe(rule.fqn) || (pipeDecorators.length === 0 && pipeTags[0] === rule))
        ) {
          scope.warnings?.push(
            `${rule.fqn}: the format ${format} already covers it; remove the tag`,
          );
        }
        this._sameLimit(format, reading.options, rule.fqn, rule.options, rule.fqn, scope);
      }
    }
    const seen: { readonly fqn: string; readonly written: string }[] = [];
    for (const { decorator, fqn } of decorated) {
      if (fqn === undefined) {
        continue;
      }
      const written = `@${decorator.getName()}()`;
      const args = decorator.getArguments();
      const isPipe = this._isPipe(fqn);
      if (args.length === 0 && formats.has(fqn)) {
        scope.warnings?.push(
          `${written}: the format ${fqn} already implies its validator; remove it`,
        );
        if (!isPipe) {
          scope.redundant?.push(decorator);
        }
      }
      for (const format of formats) {
        if (
          args.length === 0 &&
          format !== fqn &&
          this._isCovered(format, fqn) &&
          (!isPipe || (pipeTags.length === 0 && pipeDecorators[0]?.decorator === decorator))
        ) {
          scope.warnings?.push(`${written}: the format ${format} already covers ${fqn}; remove it`);
          // `leyyo doctor --fix` removes a validator only; a pipe moves the others when it goes.
          if (!isPipe && scope.redundant?.includes(decorator) !== true) {
            scope.redundant?.push(decorator);
          }
        }
        this._sameLimit(format, reading.options, fqn, literalOfExpression(args[0]), written, scope);
      }
      const same = seen.find((e) => e.fqn !== fqn && this._isSame(e.fqn, fqn));
      if (same !== undefined) {
        scope.warnings?.push(`${written}: it is the same rule as ${same.written}; keep one`);
      }
      seen.push({ fqn, written });
      if (
        (fqn === 'leyyo.core.ServerSet' && reading.serverSet) ||
        (fqn === 'leyyo.core.Secret' && reading.secret)
      ) {
        scope.warnings?.push(`${written}: the type already says it; remove it`);
      }
      if (isInfer && fqn === 'leyyo.core.Field' && type !== undefined) {
        const given = this.fieldArgument(decorator, scope);
        const wanted = formatType(
          property.hasQuestionToken() ? unionType(type, refType('undefined')) : type,
        );
        if (given !== undefined && (given === wanted || given === formatType(type))) {
          scope.warnings?.push(
            `@Field(${decorator.getArguments()[0]?.getText() ?? ''}): it repeats the TypeScript type of an @Infer class; remove it`,
          );
        }
      }
    }
  }

  /** Whether a rule is a pipe: by the registry of the process, else by a manifest's entry. */
  private _isPipe(fqn: string): boolean {
    if (registry.findDefinition(fqn)?.category === 'pipe') {
      return true;
    }
    return [this._own, ...this._deps].some((m) =>
      m.entries.some((e) => e.fqn === fqn && e.kind === 'pipe'),
    );
  }

  /** Whether `format` covers `rule`: by the relations of the process and of the manifests. */
  private _isCovered(format: string, rule: string): boolean {
    const covered = new Set(core.ruleRelations.coverOf(format).rules);
    const sameFormats = this._sameOf(format);
    for (const relation of this._relations()) {
      if (relation.kind === 'cover' && sameFormats.has(relation.rule)) {
        for (const r of relation.rules ?? []) {
          covered.add(r);
        }
      }
    }
    return [...covered].some((c) => this._isSame(c, rule));
  }

  /**
   * Warns when a format option and a rule give the same limit (`PlainText<{ max: 200 }>` with
   * `@MaxLength(200)` or `leyyo.MaxLength<200>`).
   */
  private _sameLimit(
    format: string,
    formatOptions: unknown,
    rule: string,
    ruleValue: unknown,
    written: string,
    scope: Scope,
  ): void {
    if (typeof formatOptions !== 'object' || formatOptions === null || ruleValue === undefined) {
      return;
    }
    const sameFormats = this._sameOf(format);
    for (const [option, value] of Object.entries(formatOptions)) {
      const stands =
        core.ruleRelations.coverOf(format).options.get(option) ??
        this._relations()
          .flatMap((r) =>
            r.kind === 'cover' && sameFormats.has(r.rule) ? [r.options?.[option]] : [],
          )
          .find((r) => r !== undefined);
      if (
        stands !== undefined &&
        this._isSame(stands, rule) &&
        JSON.stringify(value) === JSON.stringify(ruleValue)
      ) {
        scope.warnings?.push(`${written}: ${option} of ${format} gives the same limit; keep one`);
      }
    }
  }

  /** Whether two rules are the same, by the relations of the process and of the manifests. */
  private _isSame(rule: string, other: string): boolean {
    return (
      rule === other || core.ruleRelations.isSame(rule, other) || this._sameOf(rule).has(other)
    );
  }

  /** The rules equal to `rule` in the manifests, `rule` included. */
  private _sameOf(rule: string): ReadonlySet<string> {
    const group = new Set([rule]);
    let isGrown = true;
    while (isGrown) {
      isGrown = false;
      for (const relation of this._relations()) {
        if (relation.kind !== 'equate') {
          continue;
        }
        const pair = [relation.rule, relation.other];
        if (pair.some((r) => group.has(r)) && !pair.every((r) => group.has(r))) {
          pair.forEach((r) => group.add(r));
          isGrown = true;
        }
      }
    }
    return group;
  }

  /** The relations of the package's manifest and of its dependencies'. */
  private _relations(): readonly ManifestRuleRelation[] {
    return [this._own, ...this._deps].flatMap((m) => m.ruleRelations ?? []);
  }

  /** Warnings on what a class says twice: `@Dto()` of an `@Infer` class, `@Strict()` with `@Dto({ extra: 'reject' })`. */
  classRedundancies(cls: ClassDeclaration, file: SourceFile, isInfer: boolean): string[] {
    const out: string[] = [];
    const fqns = cls.getDecorators().map((d) => ({ d, fqn: this._decoratorFqn(d, file) }));
    const dto = fqns.find((e) => e.fqn === 'leyyo.core.Dto')?.d;
    if (isInfer && dto?.getArguments().length === 0) {
      out.push('@Dto(): an @Infer class is a DTO already; remove it');
    }
    const extra = dto?.getArguments()[0];
    const isReject =
      extra !== undefined &&
      Node.isObjectLiteralExpression(extra) &&
      extra.getProperty('extra')?.getText().replace(/\s/g, '') === "extra:'reject'";
    if (isReject && fqns.some((e) => e.fqn === 'leyyo.core.Strict')) {
      out.push("@Strict() and @Dto({ extra: 'reject' }) say the same; keep one");
    }
    return out;
  }

  /** The FQN of a decorator: of `@leyyo/core` from its registry, else from a manifest. */
  private _decoratorFqn(decorator: Decorator, file: SourceFile): string | undefined {
    const local = decorator.getName();
    const imported = this._importsOf(file).get(local);
    if (imported?.from === '@leyyo/core') {
      // An export that is no decorator has no definition: `find` answers `undefined` for it.
      const exported = (
        core as unknown as Record<string, DecoratorFactory<{ readonly fqn: string }> | undefined>
      )[imported.name];
      return exported === undefined ? undefined : registry.find(exported)?.fqn;
    }
    const from = imported?.from;
    const manifest =
      from === undefined || from.startsWith('.')
        ? this._own
        : this._deps.find((m) => from === m.package.name || from.startsWith(`${m.package.name}/`));
    return manifest?.entries.find((e) => e.name === (imported?.name ?? local))?.fqn;
  }

  /**
   * The type expression of `@Field(...)`: a string literal as written, a class by its FQN;
   * `undefined` without an argument or when it cannot be read.
   */
  fieldArgument(decorator: Decorator, scope: Scope): string | undefined {
    const [argument] = decorator.getArguments();
    if (argument === undefined) {
      return undefined;
    }
    if (Node.isStringLiteral(argument)) {
      try {
        return formatType(parseType(argument.getLiteralValue()));
      } catch {
        return undefined;
      }
    }
    return Node.isIdentifier(argument) ? this._fqnOf(argument.getText(), scope) : undefined;
  }

  private _importsOf(file: SourceFile): ReadonlyMap<string, Imported> {
    let imports = this._imports.get(file);
    if (imports === undefined) {
      const map = new Map<string, Imported>();
      for (const declaration of file.getImportDeclarations()) {
        const from = declaration.getModuleSpecifierValue();
        const target = from.startsWith('.')
          ? (relativeTarget(file, declaration) ?? declaration.getModuleSpecifierSourceFile())
          : undefined;
        for (const named of declaration.getNamedImports()) {
          map.set(named.getAliasNode()?.getText() ?? named.getName(), {
            name: named.getName(),
            from,
            ...(target === undefined ? {} : { target }),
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

/** What a mapped type alias does with the fields of its type parameter `source`. */
interface MappedForm {
  readonly source: string;
  /** `T[K] extends From ? To : T[K]`: the fields inside `From` get `To`. */
  readonly from?: TsTypeNode;
  readonly to?: TsTypeNode;
  /** `?` makes every field optional, `-?` required. */
  readonly optional?: 'add' | 'remove';
}

/**
 * The form of a mapped type over `keyof T` of a type parameter: `T[K]` as it is, or replaced by a
 * conditional whose false branch is `T[K]`; `undefined` for any other mapped type (an `as` clause,
 * another value, keys of something else).
 */
function mappedFormOf(node: MappedTypeNode, params: readonly string[]): MappedForm | undefined {
  const parameter = node.getTypeParameter();
  const key = parameter.getName();
  const constraint = parameter.getConstraint();
  const value = node.getTypeNode();
  if (
    node.getNameTypeNode() !== undefined ||
    constraint === undefined ||
    !Node.isTypeOperatorTypeNode(constraint) ||
    constraint.getOperator() !== SyntaxKind.KeyOfKeyword ||
    value === undefined
  ) {
    return undefined;
  }
  const keyed = constraint.getTypeNode();
  const source = Node.isTypeReference(keyed) ? keyed.getTypeName().getText() : undefined;
  if (source === undefined || !params.includes(source)) {
    return undefined;
  }
  /** Whether a type is `T[K]`. */
  const isOwn = (n: TsTypeNode): boolean => {
    const inner = Node.isParenthesizedTypeNode(n) ? n.getTypeNode() : n;
    if (!Node.isIndexedAccessTypeNode(inner)) {
      return false;
    }
    const object = inner.getObjectTypeNode();
    const index = inner.getIndexTypeNode();
    return (
      Node.isTypeReference(object) &&
      object.getTypeName().getText() === source &&
      Node.isTypeReference(index) &&
      index.getTypeName().getText() === key
    );
  };
  const token = node.getQuestionToken()?.getKind();
  const optional =
    token === undefined
      ? undefined
      : token === SyntaxKind.MinusToken
        ? ('remove' as const)
        : ('add' as const);
  const base = { source, ...(optional === undefined ? {} : { optional }) };
  if (isOwn(value)) {
    return base;
  }
  if (
    Node.isConditionalTypeNode(value) &&
    isOwn(value.getCheckType()) &&
    isOwn(value.getFalseType())
  ) {
    const from = value.getExtendsType();
    const to = value.getTrueType();
    // The replaced types are fixed: a parameter of the alias in them has no expression.
    const names = new Set([...params, key]);
    const mentions = [from, to].some((t) =>
      [t, ...t.getDescendants()].some(
        (d) => Node.isTypeReference(d) && names.has(d.getTypeName().getText()),
      ),
    );
    return mentions ? undefined : { ...base, from, to };
  }
  return undefined;
}

/** The parts of a namespace: names joined with dots, as the core's FQN check reads them. */
const NAMESPACE_PATTERN = /^[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)*$/;

/**
 * Whether a parent of an interface is the namespace marker `leyyo.Namespace<...>`, with `leyyo`
 * imported from `@leyyo/rule-types` (under any local name).
 */
export function isNamespaceMarker(heritage: ExpressionWithTypeArguments): boolean {
  const expression = heritage.getExpression();
  if (!Node.isPropertyAccessExpression(expression) || expression.getName() !== 'Namespace') {
    return false;
  }
  const space = expression.getExpression().getText();
  return heritage
    .getSourceFile()
    .getImportDeclarations()
    .some(
      (d) =>
        d.getModuleSpecifierValue() === '@leyyo/rule-types' &&
        d
          .getNamedImports()
          .some(
            (n) => n.getName() === 'leyyo' && (n.getAliasNode()?.getText() ?? 'leyyo') === space,
          ),
    );
}

/**
 * The namespace an interface is put in with `extends leyyo.Namespace<'velo.Sales'>` (its FQN is
 * then `velo.Sales.{name}`, not the package's prefix and its name), a problem when the marker is
 * written wrong, or `undefined` without the marker.
 */
export function namespaceMarkerOf(
  declaration: InterfaceDeclaration,
): { readonly namespace: string } | { readonly problem: string } | undefined {
  const markers = declaration.getExtends().filter((h) => isNamespaceMarker(h));
  const [marker] = markers;
  if (marker === undefined) {
    return undefined;
  }
  const [argument] = marker.getTypeArguments();
  const literal =
    argument !== undefined && Node.isLiteralTypeNode(argument) ? argument.getLiteral() : undefined;
  const value =
    literal !== undefined &&
    (Node.isStringLiteral(literal) || Node.isNoSubstitutionTemplateLiteral(literal))
      ? literal.getLiteralValue()
      : undefined;
  if (markers.length > 1 || value === undefined || !NAMESPACE_PATTERN.test(value)) {
    return {
      problem: `${declaration.getName()} needs one namespace written as a string, its names joined with dots: extends leyyo.Namespace<'velo.Sales'>`,
    };
  }
  return { namespace: value };
}

/**
 * The FQN a tag carries: an interface with the member (`readonly [ruleTag]?: { readonly fqn:
 * 'leyyo.rule.Trim' }`), or a project's own tag made with `RuleTag` of `@leyyo/rule-types`, an
 * interface that extends it or a type alias of it (`type TaxRule<O> = RuleTag<'foobar.TaxRule', O>`);
 * `undefined` for any other type.
 */
export function tagFqnOf(
  declaration: InterfaceDeclaration | TypeAliasDeclaration,
): string | undefined {
  if (Node.isTypeAliasDeclaration(declaration)) {
    const node = declaration.getTypeNode();
    return node !== undefined && Node.isTypeReference(node)
      ? ruleTagFqnOf(
          declaration.getSourceFile(),
          node.getTypeName().getText(),
          node.getTypeArguments(),
        )
      : undefined;
  }
  for (const heritage of declaration.getExtends()) {
    const fqn = ruleTagFqnOf(
      declaration.getSourceFile(),
      heritage.getExpression().getText(),
      heritage.getTypeArguments(),
    );
    if (fqn !== undefined) {
      return fqn;
    }
  }
  for (const property of declaration.getProperties()) {
    const typeNode = property.getTypeNode();
    if (typeNode === undefined || !Node.isTypeLiteral(typeNode)) {
      continue;
    }
    const fqnNode = typeNode.getProperty('fqn')?.getTypeNode();
    if (fqnNode !== undefined && Node.isLiteralTypeNode(fqnNode)) {
      const literal = fqnNode.getLiteral();
      if (Node.isStringLiteral(literal)) {
        return literal.getLiteralValue();
      }
    }
  }
  return undefined;
}

/**
 * The FQN of `RuleTag<'foobar.TaxRule', O>` written in `file` as `name` with `typeArgs`: `name` is
 * `RuleTag` of `@leyyo/rule-types` (imported, maybe renamed) and the FQN its first argument, a
 * text literal; `undefined` for any other reference.
 */
function ruleTagFqnOf(
  file: SourceFile,
  name: string,
  typeArgs: readonly TsTypeNode[],
): string | undefined {
  const isRuleTag = file
    .getImportDeclarations()
    .some(
      (d) =>
        d.getModuleSpecifierValue() === '@leyyo/rule-types' &&
        d
          .getNamedImports()
          .some(
            (n) => n.getName() === 'RuleTag' && (n.getAliasNode()?.getText() ?? 'RuleTag') === name,
          ),
    );
  const [fqnNode] = typeArgs;
  if (!isRuleTag || fqnNode === undefined || !Node.isLiteralTypeNode(fqnNode)) {
    return undefined;
  }
  const literal = fqnNode.getLiteral();
  return Node.isStringLiteral(literal) || Node.isNoSubstitutionTemplateLiteral(literal)
    ? literal.getLiteralValue()
    : undefined;
}

/**
 * The JSON value a type written as literals stands for: strings, numbers, booleans, `null`,
 * tuples and object types of them (`{ countries: ['TR'] }`); anything else is no literal.
 */
function literalValueOf(node: TsTypeNode): { isLiteral: boolean; value?: unknown } {
  if (Node.isParenthesizedTypeNode(node)) {
    return literalValueOf(node.getTypeNode());
  }
  if (Node.isTypeOperatorTypeNode(node) && node.getOperator() === SyntaxKind.ReadonlyKeyword) {
    return literalValueOf(node.getTypeNode());
  }
  if (Node.isLiteralTypeNode(node)) {
    const literal = node.getLiteral();
    if (Node.isStringLiteral(literal) || Node.isNoSubstitutionTemplateLiteral(literal)) {
      return { isLiteral: true, value: literal.getLiteralValue() };
    }
    if (Node.isNumericLiteral(literal)) {
      return { isLiteral: true, value: literal.getLiteralValue() };
    }
    if (Node.isPrefixUnaryExpression(literal) && /^-\d+(\.\d+)?$/.test(literal.getText())) {
      return { isLiteral: true, value: Number(literal.getText()) };
    }
    if (Node.isTrueLiteral(literal) || Node.isFalseLiteral(literal)) {
      return { isLiteral: true, value: literal.getLiteralValue() };
    }
    if (Node.isNullLiteral(literal)) {
      return { isLiteral: true, value: null };
    }
    return { isLiteral: false };
  }
  if (Node.isTupleTypeNode(node)) {
    const items = node.getElements().map((e) => literalValueOf(e));
    return items.every((i) => i.isLiteral)
      ? { isLiteral: true, value: items.map((i) => i.value) }
      : { isLiteral: false };
  }
  if (Node.isTypeLiteral(node)) {
    const out: Record<string, unknown> = {};
    for (const member of node.getMembers()) {
      if (!Node.isPropertySignature(member)) {
        return { isLiteral: false };
      }
      const typeNode = member.getTypeNode();
      const item = typeNode === undefined ? { isLiteral: false } : literalValueOf(typeNode);
      if (!item.isLiteral) {
        return { isLiteral: false };
      }
      out[member.getName().replace(/^['"]|['"]$/g, '')] = item.value;
    }
    return { isLiteral: true, value: out };
  }
  return { isLiteral: false };
}

/**
 * The FQN of the validator a format alias names (`type Iban<O> = Format<'leyyo.rule.IsIban', O>`),
 * following an alias of an alias in the same file; `undefined` for any other alias.
 */
function formatFqnOf(alias: TypeAliasDeclaration, depth = 0): string | undefined {
  const node = alias.getTypeNode();
  if (node === undefined || !Node.isTypeReference(node) || depth > 4) {
    return undefined;
  }
  const typeName = node.getTypeName().getText();
  const [first] = node.getTypeArguments();
  if (FORMAT_GENERICS.has(typeName)) {
    if (first !== undefined && Node.isLiteralTypeNode(first)) {
      const literal = first.getLiteral();
      return Node.isStringLiteral(literal) ? literal.getLiteralValue() : undefined;
    }
    return undefined;
  }
  const next = alias.getSourceFile().getTypeAlias(typeName);
  return next === undefined ? undefined : formatFqnOf(next, depth + 1);
}

/** The folder of an installed package, in the `node_modules` of the folder or one above it. */
export function packageFolderOf(dir: string, name: string): string | undefined {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    const folder = path.join(at, 'node_modules', name);
    if (fs.existsSync(path.join(folder, 'package.json'))) {
      return fs.realpathSync(folder);
    }
    if (path.dirname(at) === at) {
      return undefined;
    }
  }
}

/**
 * The `types` of an entry of `exports`. It may be split again by condition (axios:
 * `types: { require: './index.d.cts', default: './index.d.ts' }`), or stand below one
 * (`import: { types: ... }`).
 */
function exportedTypes(entry: unknown, isTypes = false): string | undefined {
  if (typeof entry === 'string') {
    return isTypes ? entry : undefined;
  }
  if (typeof entry !== 'object' || entry === null) {
    return undefined;
  }
  const conditions = entry as Readonly<Record<string, unknown>>;
  return (
    exportedTypes(conditions['types'], true) ??
    exportedTypes(conditions['import'], isTypes) ??
    exportedTypes(conditions['default'], isTypes)
  );
}

/** The declaration file `types` names, which may leave out `.d.ts` (`dist/index`). */
function existingTypes(folder: string, types: string | undefined): string | undefined {
  return types === undefined
    ? undefined
    : ['', '.d.ts', '/index.d.ts']
        .map((end) => path.join(folder, `${types}${end}`))
        .find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
}

/**
 * The declaration file of a package's entry (`exports['.'].types`, else `types`) or of one of its
 * subpaths (`@leyyo/rule-tr/types`: `exports['./types'].types`; without `exports`, the `.d.ts`
 * beside the path), found in the `node_modules` of the folder or of one above it. A country
 * package declares its format aliases and tags in such a subpath (cli-861).
 */
function declarationFileOf(dir: string, specifier: string): string | undefined {
  const name = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];
  if (name === undefined || name === '') {
    return undefined;
  }
  const subpath = `.${specifier.slice(name.length)}`;
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    const folder = path.join(at, 'node_modules', name);
    const manifest = path.join(folder, 'package.json');
    if (fs.existsSync(manifest)) {
      const json = (dependencyFile.read(folder, 'package.json') ?? {}) as {
        types?: string;
        exports?: Record<string, unknown>;
      };
      if (subpath === '.') {
        return existingTypes(folder, exportedTypes(json.exports?.['.']) ?? json.types);
      }
      if (json.exports !== undefined) {
        // Only what the package exports is read, as Node.js and TypeScript resolve it.
        return existingTypes(folder, exportedTypes(json.exports[subpath]));
      }
      return [`${subpath}.d.ts`, `${subpath}/index.d.ts`]
        .map((f) => path.join(folder, f))
        .find((f) => fs.existsSync(f));
    }
    if (path.dirname(at) === at) {
      return undefined;
    }
  }
}

/**
 * The package a file of `node_modules` belongs to (`@acme/geo` of
 * `.../node_modules/@acme/geo/dist/index.d.ts`); the file's name when it is in none.
 */
function packageOfFile(file: string): string {
  const parts = file.split('/');
  const at = parts.lastIndexOf('node_modules');
  if (at < 0) {
    return path.basename(file);
  }
  return parts.slice(at + 1, parts[at + 1]?.startsWith('@') === true ? at + 3 : at + 2).join('/');
}

/** Whether `file` declares a type of that name: a class, an interface, a type alias or an enum. */
function isDeclaredIn(file: SourceFile, name: string): boolean {
  return (
    file.getClass(name) !== undefined ||
    file.getInterface(name) !== undefined ||
    file.getTypeAlias(name) !== undefined ||
    file.getEnum(name) !== undefined
  );
}

/** The declarations a name of a type stands for, by the type checker. */
function declarationsOf(name: Node): readonly Node[] {
  const symbol = name.getSymbol();
  const target = symbol?.isAlias() === true ? symbol.getAliasedSymbol() : symbol;
  return target?.getDeclarations() ?? [];
}

/**
 * The same without the type checker, whose program reads the types of every package: a type
 * declared at the top of the file, or at the top of the file it is imported from by a relative
 * path. `undefined` for anything else (a package, a re-export, a name inside a function), which the
 * type checker answers.
 */
function declarationsByPath(name: Node): readonly Node[] | undefined {
  if (name.getFirstAncestor((a) => Node.isBlock(a) || Node.isModuleBlock(a)) !== undefined) {
    return undefined;
  }
  const text = name.getText();
  const typesOf = (file: SourceFile, wanted: string): readonly Node[] | undefined => {
    const found = [
      file.getInterface(wanted),
      file.getTypeAlias(wanted),
      file.getClass(wanted),
      file.getEnum(wanted),
    ].filter((d) => d !== undefined);
    return found.length === 0 ? undefined : found;
  };
  const file = name.getSourceFile();
  const own = typesOf(file, text);
  if (own !== undefined) {
    return own;
  }
  for (const declaration of file.getImportDeclarations()) {
    const named = declaration
      .getNamedImports()
      .find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === text);
    if (named !== undefined) {
      const target = relativeTarget(file, declaration);
      return target === undefined ? undefined : typesOf(target, named.getName());
    }
  }
  return undefined;
}

/**
 * The file of the package a relative import names (`./status`, `./status.ts`, `./status.js`,
 * `./orders/index.ts`), when ts-morph did not resolve it.
 */
function relativeTarget(
  file: SourceFile,
  declaration: ReturnType<SourceFile['getImportDeclarations']>[number],
): SourceFile | undefined {
  return relativeFileOf(file, declaration.getModuleSpecifierValue());
}

/**
 * The file of the package a relative specifier written in `file` names (`./status`, `./status.ts`,
 * `./status.js`, `./orders/index.ts`); `undefined` for a package or a file outside the project.
 */
export function relativeFileOf(file: SourceFile, specifier: string): SourceFile | undefined {
  if (!specifier.startsWith('.')) {
    return undefined;
  }
  const base = path.resolve(path.dirname(file.getFilePath()), specifier);
  const project = file.getProject();
  for (const candidate of [
    base,
    base.replace(/\.js$/, '.ts'),
    `${base}.ts`,
    path.join(base, 'index.ts'),
  ]) {
    const found = project.getSourceFile(candidate);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** A member of a tuple, named or not: its type, and whether it is optional or a rest. */
interface TupleMember {
  readonly type: TsTypeNode;
  readonly isOptional: boolean;
  readonly isRest: boolean;
}

function tupleMemberOf(node: TsTypeNode): TupleMember {
  if (Node.isNamedTupleMember(node)) {
    return {
      type: node.getTypeNode(),
      isOptional: node.hasQuestionToken(),
      isRest: node.getDotDotDotToken() !== undefined,
    };
  }
  if (Node.isOptionalTypeNode(node)) {
    return { type: node.getTypeNode(), isOptional: true, isRest: false };
  }
  if (Node.isRestTypeNode(node)) {
    return { type: node.getTypeNode(), isOptional: false, isRest: true };
  }
  return { type: node, isOptional: false, isRest: false };
}

/** The type with `| undefined`, unless it holds `undefined` already (`unknown` and `any` do). */
export function withUndefined(node: TypeNode): TypeNode {
  const items = node.kind === 'union' ? node.items : [node];
  const isOpen = items.some(
    (i) => i.kind === 'ref' && ['undefined', 'unknown', 'any'].includes(i.name),
  );
  return isOpen ? node : unionType(...items, refType('undefined'));
}

/** The type a `Promise<T>` resolves to (`T`); any other type as it is. */
function awaitedOf(node: TsTypeNode): TsTypeNode {
  if (Node.isTypeReference(node)) {
    const name = node.getTypeName();
    const [inner] = node.getTypeArguments();
    if (Node.isIdentifier(name) && name.getText() === 'Promise' && inner !== undefined) {
      return inner;
    }
  }
  return node;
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
      (e.name === primitive ||
        (primitive === 'number' && (e.name === 'integer' || e.name === 'leyyo.core.Integer')))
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

/** The global names of the libraries of JavaScript, TypeScript and the DOM, read once. */
class LibGlobals {
  private _names: ReadonlySet<string> | undefined;
  private _helpers: ReadonlySet<string> = new Set();
  private _lowerCased: ReadonlySet<string> | undefined;

  /** The global names as declared (`AbortSignal`, `URL`). */
  names(): ReadonlySet<string> {
    if (this._names === undefined) {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: { lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'] },
      });
      // The names in scope of an empty script are the globals (the libraries are minified, so
      // their text is no list to read).
      const probe = project.createSourceFile('probe.ts', '');
      const symbols = project
        .getTypeChecker()
        .compilerObject.getSymbolsInScope(
          probe.compilerNode,
          ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Namespace,
        );
      this._helpers = new Set(
        symbols
          .filter((s) =>
            s.declarations?.some(
              (d) => ts.isTypeAliasDeclaration(d) && d.typeParameters !== undefined,
            ),
          )
          .map((s) => s.getName()),
      );
      this._names = new Set(symbols.map((s) => s.getName()));
    }
    return this._names;
  }

  /** The generic type aliases among them (`Omit`, `Exclude`): they compute a type, no object. */
  helpers(): ReadonlySet<string> {
    this.names();
    return this._helpers;
  }

  /** The global names in lower case. */
  lowerCased(): ReadonlySet<string> {
    this._lowerCased ??= new Set([...this.names()].map((n) => n.toLowerCase()));
    return this._lowerCased;
  }
}

/** The globals of the platform: no data of a record, no good name for a format type. */
export const libGlobals = new LibGlobals();

/**
 *
 */
export function decoratorOf(
  file: SourceFile,
  decorators: readonly Decorator[],
  name: string,
): Decorator | undefined {
  return decorators.find((d) => decoratorName(file, d) === name);
}

/**
 *
 */
export function relativeOf(dir: string, file: SourceFile): string {
  return path.relative(dir, file.getFilePath()).split(path.sep).join('/');
}

/**
 * The fields of the package in `dir` whose `@Field()` is still empty, read without its
 * dependencies; `leyyo-build manifest` fails on them, as the classes would when loaded.
 */
export function unfilledFields(dir: string): FillProblem[] {
  const problems: FillProblem[] = [];
  for (const file of packageReading.project(dir).getSourceFiles()) {
    for (const cls of classesOf(file)) {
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
 * `@Field()` gets the type of its field (`?` adds `| undefined`), an empty `@Input()` the type of
 * its method's first parameter, an empty `@Output()` its method's return type (`Promise<T>` as
 * `T`), the names of the package and of its dependencies (`deps`, their manifests) replaced by
 * their FQNs; an `@Dto()` of a generic class gets its `params`. A written string argument is
 * kept when it fits the type (`narrowsType`); one that does not is reported as a mismatch and
 * replaced only with `isUpdate`. Class and node arguments (`@Field(AddressDto)`,
 * `@Output(HttpList.type(OrderDto))`) are never touched. A name not imported is looked up only
 * among the FQNs of its declaration in the same file.
 */
export function fillTypes(
  dir: string,
  deps: readonly Manifest[],
  options: FillOptions = {},
): FillResult {
  const project = packageReading.project(dir);
  const own = readManifest(dir);
  const writer = new TypeWriter(own, deps, project, dir);
  writer.useShapes(shapeNamesOf(project, own.fqnPrefix));
  writer.useSettings(fillSettingsOf(dir));
  const changes: FillChange[] = [];
  const mismatches: FillChange[] = [];
  const problems: FillProblem[] = [];
  const warnings: FillProblem[] = [];
  const touched = new Set<SourceFile>();
  /** Fills or checks the type argument of one decorator against the TypeScript type `wanted`. */
  const apply = (
    decorator: Decorator,
    name: string,
    place: Omit<FillChange, 'decorator' | 'before' | 'after'>,
    scope: Scope,
    wantedOf: () => TypeNode | undefined,
  ): void => {
    const [arg] = decorator.getArguments();
    const before =
      arg === undefined
        ? undefined
        : Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)
          ? arg.getLiteralText()
          : null;
    if (before === null) {
      return; // a class or a node: written by hand, nothing to compare
    }
    const wanted = wantedOf();
    if (scope.isIgnored === true) {
      return; // the project's settings leave this type alone
    }
    warnings.push(...(scope.warnings ?? []).map((message) => ({ ...place, message })));
    if (wanted === undefined) {
      if (before === undefined) {
        problems.push(...scope.problems.map((message) => ({ ...place, message })));
      }
      return;
    }
    const after = formatType(wanted);
    if (before === undefined) {
      changes.push({ ...place, decorator: name, before, after });
      if (options.isWrite === true) {
        decorator.addArgument(quoted(after));
        touched.add(decorator.getSourceFile());
      }
      return;
    }
    let given: TypeNode | undefined;
    try {
      given = parseType(before);
    } catch {
      given = undefined;
    }
    if (given === undefined || !narrowsType(given, wanted)) {
      mismatches.push({ ...place, decorator: name, before, after });
      if (options.isWrite === true && options.isUpdate === true) {
        decorator.getArguments()[0]?.replaceWithText(quoted(after));
        touched.add(decorator.getSourceFile());
      }
    }
  };
  for (const file of project.getSourceFiles()) {
    for (const cls of classesOf(file)) {
      const params = new Set(cls.getTypeParameters().map((t) => t.getName()));
      const className = cls.getName() ?? '(anonymous)';
      const ruleNames = ruleNamesOf(cls);
      for (const p of cls.getProperties()) {
        const field = decoratorOf(file, p.getDecorators(), 'Field');
        if (field === undefined) {
          continue;
        }
        const scope: Scope = { file, params, problems: [], warnings: [] };
        // A class built by a rule (`defineRule(fqn, (o, Base) => class ...)`): a type that names
        // the rule's parameters is known only per build, so it is never guessed.
        const dependsOn = namesIn(p.getTypeNode() ?? p.getInitializer(), ruleNames);
        if (dependsOn.length > 0) {
          if (field.getArguments().length === 0) {
            warnings.push({
              file: relativeOf(dir, file),
              line: p.getStartLineNumber(),
              class: className,
              member: p.getName(),
              message: `the type depends on ${dependsOn.join(', ')} of the rule; write it yourself: @Field(${dependsOn[0] ?? ''}...)`,
            });
          }
          continue;
        }
        const place = {
          file: relativeOf(dir, file),
          line: p.getStartLineNumber(),
          class: className,
          member: p.getName(),
        };
        apply(field, 'Field', place, scope, () => {
          const typeNode = p.getTypeNode();
          if (typeNode === undefined) {
            const inferred = writer.infer(p, scope);
            return inferred !== undefined && p.hasQuestionToken()
              ? withUndefined(inferred)
              : inferred;
          }
          const reading = writer.convertField(typeNode, scope);
          // @Field carries only the type; what the type says beside it needs decorators.
          for (const rule of reading.rules) {
            scope.warnings?.push(
              `${rule.fqn}: a tag is not read from @Field; write its decorator on the field, or make the class @Infer`,
            );
          }
          if ('options' in reading) {
            scope.warnings?.push(
              `${typeNode.getText()}: the options of a format go to its validator's decorator next to @Field; write it yourself, or make the class @Infer`,
            );
          }
          if (reading.serverSet || reading.secret) {
            scope.warnings?.push(
              `${reading.serverSet ? 'ServerSet' : 'Secret'}<T>: write @${reading.serverSet ? 'ServerSet' : 'Secret'}() on the field, or make the class @Infer`,
            );
          }
          addDiscriminator(p, reading, options.isWrite === true, touched);
          writer.redundancies(p, reading, scope, false);
          const wanted = reading.type;
          return wanted !== undefined && p.hasQuestionToken() ? withUndefined(wanted) : wanted;
        });
      }
      for (const m of cls.getMethods()) {
        const scope: Scope = {
          file,
          params: new Set([...params, ...m.getTypeParameters().map((t) => t.getName())]),
          problems: [],
          warnings: [],
        };
        const place = {
          file: relativeOf(dir, file),
          line: m.getStartLineNumber(),
          class: className,
          member: m.getName(),
        };
        const input = decoratorOf(file, m.getDecorators(), 'Input');
        if (input !== undefined) {
          apply(input, 'Input', place, scope, () => {
            const [first] = m.getParameters();
            const typeNode = first?.getTypeNode();
            if (first === undefined || typeNode === undefined) {
              scope.problems.push(
                `${m.getName()} has no typed first parameter, the input @Input describes; write its type`,
              );
              return undefined;
            }
            const wanted = writer.convert(typeNode, scope);
            return wanted !== undefined && first.hasQuestionToken()
              ? withUndefined(wanted)
              : wanted;
          });
        }
        const output = decoratorOf(file, m.getDecorators(), 'Output');
        if (output !== undefined) {
          apply(output, 'Output', place, scope, () => {
            const typeNode = m.getReturnTypeNode();
            if (typeNode === undefined) {
              scope.problems.push(
                `${m.getName()} has no return type, the output @Output describes; write it`,
              );
              return undefined;
            }
            return writer.convert(awaitedOf(typeNode), scope);
          });
        }
      }
      fillParams(dir, file, cls, params, changes, options.isWrite === true ? touched : undefined);
    }
    fillShapes(dir, file, writer, { changes, mismatches, problems }, options, touched);
  }
  warnings.push(...unmatchedWarnings(writer));
  if (options.isWrite === true) {
    for (const file of touched) {
      file.saveSync();
    }
  }
  return {
    changes,
    mismatches,
    problems,
    warnings,
    files: [...touched].map((f) => f.getFilePath()),
  };
}

/** Fills `params` of the `@Dto()` of a generic class with `@Field`s from its type parameters. */
function fillParams(
  dir: string,
  file: SourceFile,
  cls: ClassDeclaration | ClassExpression,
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

/**
 * Writes the FQN of `defineShape<T>({ ... })` from `T` (a shape of the package), and reports a
 * written FQN that is not the one `T` names; `isUpdate` replaces it.
 */
function fillShapes(
  dir: string,
  file: SourceFile,
  writer: TypeWriter,
  out: { changes: FillChange[]; mismatches: FillChange[]; problems: FillProblem[] },
  options: FillOptions,
  touched: Set<SourceFile>,
): void {
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.getExpression().getText() !== 'defineShape') {
      continue;
    }
    const [typeArg] = call.getTypeArguments();
    const place = {
      file: relativeOf(dir, file),
      line: call.getStartLineNumber(),
      class: typeArg?.getText() ?? '(defineShape)',
      member: undefined,
    };
    if (typeArg === undefined || !Node.isTypeReference(typeArg)) {
      out.problems.push({
        ...place,
        message: 'defineShape needs its type argument: defineShape<T>({ ... })',
      });
      continue;
    }
    const scope: Scope = { file, params: new Set(), problems: [] };
    const fqn = writer.fqnOfName(typeArg.getTypeName().getText(), scope);
    if (fqn === undefined) {
      out.problems.push(...scope.problems.map((message) => ({ ...place, message })));
      continue;
    }
    const [first] = call.getArguments();
    const written =
      first !== undefined &&
      (Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first))
        ? first.getLiteralText()
        : undefined;
    const change = { ...place, decorator: 'defineShape', before: written, after: fqn };
    if (written === undefined) {
      out.changes.push(change);
      if (options.isWrite === true) {
        call.insertArgument(0, quoted(fqn));
        touched.add(file);
      }
    } else if (written !== fqn) {
      out.mismatches.push(change);
      if (options.isWrite === true && options.isUpdate === true) {
        first?.replaceWithText(quoted(fqn));
        touched.add(file);
      }
    }
  }
}

/** Whether `file` itself exports an interface or a type alias of this name. */
function exportsShape(file: SourceFile, name: string): boolean {
  const shape = file.getInterface(name) ?? file.getTypeAlias(name);
  return shape !== undefined && exportedNode.is(shape);
}

/**
 * `interface` or `type` when `name` is an interface or an object type alias of `file` that is not
 * exported (exported, it is a shape with an FQN); `undefined` otherwise.
 */
function unexportedShapeOf(file: SourceFile, name: string): 'interface' | 'type' | undefined {
  const shape = file.getInterface(name);
  if (shape !== undefined && !exportedNode.is(shape)) {
    return 'interface';
  }
  const alias = file.getTypeAlias(name);
  return alias !== undefined && !exportedNode.is(alias) && isShapeAlias(alias) ? 'type' : undefined;
}

/** Whether a type alias is a shape: an object type, an intersection or a union of them. */
export function isShapeAlias(alias: TypeAliasDeclaration): boolean {
  const node = alias.getTypeNode();
  if (node === undefined) {
    return false;
  }
  if (isDiscriminatedRef(node)) {
    return true;
  }
  if (Node.isTypeLiteral(node)) {
    return true;
  }
  if (Node.isIntersectionTypeNode(node) || Node.isUnionTypeNode(node)) {
    return node
      .getTypeNodes()
      .every((part) => Node.isTypeLiteral(part) || Node.isTypeReference(part));
  }
  return false;
}

/**
 * Writes the decorator of a `Discriminated<>` / `DiscriminatedKeys<>` field of a `@Field` class
 * (`@Discriminator('type', { cr: 'velo.Car' })`), whose type alone `@Field` cannot carry; a
 * field that already has one is left as it is.
 */
function addDiscriminator(
  property: PropertyDeclaration,
  reading: FieldReading,
  isWrite: boolean,
  touched: Set<SourceFile>,
): void {
  const name =
    reading.discriminator !== undefined
      ? 'Discriminator'
      : reading.discriminatorKeys !== undefined
        ? 'DiscriminatorKeys'
        : undefined;
  if (name === undefined || !isWrite) {
    return;
  }
  const has = property
    .getDecorators()
    .some((d) => d.getName() === 'Discriminator' || d.getName() === 'DiscriminatorKeys');
  if (has) {
    return;
  }
  const mapText = (map: Readonly<Record<string, string>>): string =>
    `{ ${Object.entries(map)
      .map(([key, fqn]) => `${/^[A-Za-z_$][\w$]*$/.test(key) ? key : quoted(key)}: ${quoted(fqn)}`)
      .join(', ')} }`;
  const args =
    reading.discriminator !== undefined
      ? [quoted(reading.discriminator.field), mapText(reading.discriminator.map)]
      : [mapText(reading.discriminatorKeys ?? {})];
  property.addDecorator({ name, arguments: args });
  const file = property.getSourceFile();
  const core = file.getImportDeclaration('@leyyo/core');
  if (core === undefined) {
    file.addImportDeclaration({ moduleSpecifier: '@leyyo/core', namedImports: [name] });
  } else if (!core.getNamedImports().some((n) => n.getName() === name)) {
    core.addNamedImport(name);
  }
  touched.add(file);
}

/**
 * The classes of a file: top-level ones, and those declared or returned inside functions (the
 * classes a rule builds: `defineRule(fqn, (o, Base) => { class CrudApi extends Base {} ... })`).
 */
export function classesOf(file: SourceFile): (ClassDeclaration | ClassExpression)[] {
  return [
    ...file.getDescendantsOfKind(SyntaxKind.ClassDeclaration),
    ...file.getDescendantsOfKind(SyntaxKind.ClassExpression),
  ];
}

/** The parameters and type parameters of the function a class is built in; empty at top level. */
function ruleNamesOf(cls: ClassDeclaration | ClassExpression): ReadonlySet<string> {
  const builder = cls.getFirstAncestor(
    (a) => Node.isArrowFunction(a) || Node.isFunctionExpression(a) || Node.isFunctionDeclaration(a),
  );
  if (
    builder === undefined ||
    !(
      Node.isArrowFunction(builder) ||
      Node.isFunctionExpression(builder) ||
      Node.isFunctionDeclaration(builder)
    )
  ) {
    return new Set();
  }
  return new Set([
    ...builder.getParameters().map((p) => p.getName()),
    ...builder.getTypeParameters().map((t) => t.getName()),
  ]);
}

/** The names of `names` a node refers to (identifiers, `typeof o.entity`, `T`). */
function namesIn(node: Node | undefined, names: ReadonlySet<string>): string[] {
  if (node === undefined || names.size === 0) {
    return [];
  }
  const found = new Set<string>();
  for (const id of [node, ...node.getDescendants()]) {
    if (Node.isIdentifier(id) && names.has(id.getText())) {
      found.add(id.getText());
    }
  }
  return [...found];
}

/** The value of a literal argument (`200`, `'x'`, `true`); `undefined` for any other. */
function literalOfExpression(node: Node | undefined): unknown {
  if (node === undefined) {
    return undefined;
  }
  if (Node.isNumericLiteral(node) || Node.isStringLiteral(node)) {
    return node.getLiteralValue();
  }
  if (Node.isTrueLiteral(node) || Node.isFalseLiteral(node)) {
    return node.getLiteralValue();
  }
  return undefined;
}

/** `Discriminated<...>` or `DiscriminatedKeys<...>` imported from `@leyyo/rule-types`. */
export function isDiscriminatedRef(node: TsTypeNode): boolean {
  if (!Node.isTypeReference(node)) {
    return false;
  }
  const name = node.getTypeName().getText();
  return node
    .getSourceFile()
    .getImportDeclarations()
    .some(
      (d) =>
        d.getModuleSpecifierValue() === '@leyyo/rule-types' &&
        d
          .getNamedImports()
          .some(
            (n) =>
              (n.getAliasNode()?.getText() ?? n.getName()) === name &&
              (n.getName() === 'Discriminated' || n.getName() === 'DiscriminatedKeys'),
          ),
    );
}

/** The FQNs of the shapes of a package by their names: exported interfaces and shape aliases. */
export function shapeNamesOf(project: Project, prefix: string | undefined): Map<string, string> {
  const names = new Map<string, string>();
  for (const file of project.getSourceFiles()) {
    for (const declaration of [
      ...file.getInterfaces().filter((i) => exportedNode.is(i)),
      ...file.getTypeAliases().filter((a) => exportedNode.is(a) && isShapeAlias(a)),
    ]) {
      const name = declaration.getName();
      const marker = Node.isInterfaceDeclaration(declaration)
        ? namespaceMarkerOf(declaration)
        : undefined;
      if (marker !== undefined && 'namespace' in marker) {
        names.set(name, `${marker.namespace}.${name}`);
      } else if (marker === undefined && prefix !== undefined && !names.has(name)) {
        names.set(name, `${prefix}.${name}`);
      }
    }
  }
  return names;
}

/** A note for every key of the `leyyo.fill` settings that matched no type. */
export function unmatchedWarnings(writer: TypeWriter): FillProblem[] {
  return writer.unmatchedSettings().map((key) => ({
    file: 'package.json',
    line: 1,
    class: '(leyyo.fill)',
    member: undefined,
    message: `the setting ${key} of leyyo.fill matched no type; drop it or check its name`,
  }));
}
