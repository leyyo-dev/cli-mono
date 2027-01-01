import fs from 'node:fs';
import path from 'node:path';
import { readProject } from '@leyyo/core';
import {
  type CallExpression,
  type ClassDeclaration,
  type ClassExpression,
  type Decorator,
  Node,
  type Project,
  type PropertyAssignment,
  type PropertyDeclaration,
  type SourceFile,
  type VariableDeclaration,
  Scope,
  SyntaxKind,
  VariableDeclarationKind,
} from 'ts-morph';
import { fieldDefaults } from './field-defaults.ts';
import { packageJson } from './package-json.ts';
import { baseClass } from './base-class.ts';
import { declaredNames } from './declared-names.ts';
import { declaredValues } from './declared-values.ts';
import { dependencyFqns, type DependencyFqnReader, type FqnSource } from './dependency-fqns.ts';
import { driverDirection, type DirectionReader } from './driver-direction.ts';
import { exportedNode } from './exported-node.ts';
import { fileIndex } from './file-index.ts';
import { linkedDir } from './installed.ts';
import { manifestRef } from './manifest-ref.ts';
import { migrationTables } from './migration-tables.ts';
import { namespaceExpr } from './namespace-expr.ts';
import { packageExports } from './package-exports.ts';
import { packageClasses, type ClassReader, type ImportedName } from './package-classes.ts';
import { packageNamespace } from './package-namespace.ts';
import { packageReading } from './package-reading.ts';
import { classRoles, HANDLER_KINDS, HOOK_DECORATORS, OPERATIONS, VERBS } from './roles.ts';
export { HANDLER_KINDS, VERBS } from './roles.ts';
import type {
  Manifest,
  ManifestCheck,
  ManifestDeprecation,
  ManifestEntry,
  ManifestEnumField,
  ManifestField,
  ManifestLimits,
  ManifestHubChannel,
  ManifestLive,
  ManifestLiveTopic,
  ManifestModel,
  ManifestRelation,
  ManifestRoute,
  ManifestHandler,
  ManifestRuleRelation,
  ManifestOperation,
  ManifestExports,
  ManifestSameName,
  ManifestUsage,
  PackageObjects,
} from './manifest.ts';

/** Definers whose first argument is an object with an `fqn`. */
const SPEC_DEFINERS: Readonly<Record<string, string>> = {
  defineValidator: 'validator',
  definePipe: 'pipe',
  defineEnricher: 'enricher',
  defineCheck: 'check',
  defineInterceptor: 'interceptor',
  'registry.define': 'decorator',
  'registry.$leyyo.defineSystem': 'decorator',
  defineHost: 'decorator',
  defineEndpoint: 'decorator',
};
/** The targets a definer gives when its spec names none. */
const DEFAULT_TARGETS: Readonly<Record<string, readonly string[]>> = {
  defineHost: ['class'],
  defineEndpoint: ['method'],
};

/** The I/O decorators of the core a decorator factory may apply (`Input('unknown')`). */
const IO_DECORATORS: readonly string[] = ['Input', 'NoInput', 'RawInput', 'Output', 'RawOutput'];

/** The decorators a composite decorator is read for: routes, transport handlers, I/O. */
const COMPOSABLE: ReadonlySet<string> = new Set([
  ...Object.keys(VERBS),
  ...Object.keys(HANDLER_KINDS),
  ...IO_DECORATORS,
]);

/** The package of the Live plug, whose `wsLive(...)` calls the manifest reads. */
const CORE_PACKAGE = '@leyyo/core';
/** What sends a report to the hub, and which argument names the channel. */
const REPORT_CALLS: ReadonlyMap<string, number> = new Map([
  ['hubSigning.sendReport', 1],
  ['hubSigning.signReport', 0],
]);
const LIVE_PACKAGE = '@leyyo/websocket-live';

/** The package of the decorators that check the caller. */
const SECURITY_PACKAGE = '@leyyo/security';

/** The decorators of `@leyyo/security` that list names to check, with what the names are. */
const CHECK_KINDS: Readonly<Record<string, string>> = {
  HasPermission: 'permission',
  DenyPermission: 'permission',
  HasRole: 'role',
  DenyRole: 'role',
  HasGroup: 'group',
  DenyGroup: 'group',
  RequireScope: 'scope',
  Gate: 'gate',
};

/** The field rules of `@leyyo/security`: `@CanView({ permission: ['salary.read'] })`. */
const FIELD_CHECK = /^(?:Can|Deny)(?:View|Set|Update|Clear)$/;

/** A member of an object literal: its value, left out, or not readable (a spread may set it). */
type Member = Node | 'absent' | 'unknown';

/** Text without its quotes when it is a string literal; `undefined` otherwise. */
function stringOf(node: Node | undefined): string | undefined {
  return node !== undefined &&
    (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node))
    ? node.getLiteralText()
    : undefined;
}

/** The rules and options of a `RuleCover` literal (`{ rules: [...], options: { max: '...' } }`). */
function coverOf(node: Node | undefined): {
  rules?: readonly string[];
  options?: Readonly<Record<string, string>>;
} {
  const rules = stringsOf(propOf(node, 'rules'));
  const optionsNode = propOf(node, 'options');
  const options: Record<string, string> = {};
  if (optionsNode !== undefined && Node.isObjectLiteralExpression(optionsNode)) {
    for (const property of optionsNode.getProperties()) {
      const value = Node.isPropertyAssignment(property)
        ? stringOf(property.getInitializer())
        : undefined;
      if (Node.isPropertyAssignment(property) && value !== undefined) {
        options[property.getName().replace(/^['"]|['"]$/g, '')] = value;
      }
    }
  }
  return {
    ...(rules === undefined ? {} : { rules }),
    ...(Object.keys(options).length === 0 ? {} : { options }),
  };
}

/** A whole number of 0 or more written as a literal (`64`); `undefined` otherwise. */
function countOf(node: Node | undefined): number | undefined {
  if (node === undefined || !Node.isNumericLiteral(node)) {
    return undefined;
  }
  const value = Number(node.getLiteralText());
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Whether an option is written as `true`. */
function isTrue(node: Node | undefined): boolean {
  return node !== undefined && Node.isTrueLiteral(node);
}

/**
 * A field of a `defineAslRules` set with its rule (cli-727): its type (a string as written, a
 * class by its reference until `scanPackage` gives it its FQN), its flags, its bounds and, when it is
 * propagated, how it travels.
 */
function aslFieldOf(
  p: PropertyAssignment,
  setFqn: string,
  refOf: (type: Node) => string,
): ManifestField {
  const init = p.getInitializer();
  const isRule = init !== undefined && Node.isObjectLiteralExpression(init);
  const typeNode = isRule ? propOf(init, 'type') : init;
  const type =
    stringOf(typeNode) ??
    (typeNode !== undefined && Node.isIdentifier(typeNode) ? refOf(typeNode) : undefined);
  const maxLength = isRule ? countOf(propOf(init, 'maxLength')) : undefined;
  const maxItems = isRule ? countOf(propOf(init, 'maxItems')) : undefined;
  const attribute = isRule ? stringOf(propOf(init, 'attribute')) : undefined;
  const kinds = isRule ? stringsOf(propOf(init, 'kinds')) : undefined;
  const isPropagated = isRule && isTrue(propOf(init, 'propagate'));
  const name = p.getName().replace(/^['"]|['"]$/g, '');
  return {
    name,
    type,
    initial: isRule ? propOf(init, 'default')?.getText() : undefined,
    isOptional: false,
    isSecret: isRule && isTrue(propOf(init, 'secret')),
    ...(maxLength === undefined && maxItems === undefined
      ? {}
      : {
          limits: {
            ...(maxLength === undefined ? {} : { maxLength }),
            ...(maxItems === undefined ? {} : { maxItems }),
          },
        }),
    ...(isPropagated ? { isPropagated: true as const } : {}),
    ...(isRule && isTrue(propOf(init, 'pii')) ? { isPii: true as const } : {}),
    ...(isRule && isTrue(propOf(init, 'render')) ? { isRendered: true as const } : {}),
    ...(isRule && isTrue(propOf(init, 'setOnce')) ? { isSetOnce: true as const } : {}),
    ...(attribute === undefined ? {} : { attribute }),
    ...(kinds === undefined ? {} : { kinds }),
    ...(isPropagated
      ? {
          propagation: {
            header: 'baggage' as const,
            key: `${setFqn}.${name}`,
            encoding: 'percent-encoded-json' as const,
            inbound: ['machine-token', 'trusted-kinds'] as const,
          },
        }
      : {}),
  };
}

/** The scopes of a rule written as `@MaxLength.items(5)`, by the word after the dot. */
const SCOPES: Readonly<Record<string, 'items' | 'keys' | 'values'>> = {
  items: 'items',
  keys: 'keys',
  values: 'values',
};

/** The bound a rule decorator gives: `@MaxLength(64)` or `@MaxLength({ max: 64 })`. */
function boundOf(decorator: Decorator): number | undefined {
  const [first] = decorator.getArguments();
  return countOf(first) ?? countOf(propOf(first, 'max'));
}

/**
 * The bounds of a DTO's field (cli-727): `@MaxLength` and `@MaxItems`, with their scopes
 * (`.items`, `.keys`, `.values`), and the `max` of a text format's options in its type
 * (`PlainText<{ max: 64 }>`); the lower one wins when two bound the same part.
 */
function limitsOf(p: PropertyDeclaration, type: string | undefined): { limits?: ManifestLimits } {
  const self: { maxLength?: number; maxItems?: number } = {};
  const scoped: Partial<
    Record<'items' | 'keys' | 'values', { maxLength?: number; maxItems?: number }>
  > = {};
  const lower = (
    at: { maxLength?: number; maxItems?: number },
    key: 'maxLength' | 'maxItems',
    value: number | undefined,
  ): void => {
    if (value !== undefined) {
      const found = at[key];
      at[key] = found === undefined ? value : Math.min(found, value);
    }
  };
  const max = /^[\w.]+<\s*\{[^}]*\bmax\s*:\s*(\d+)[^}]*\}\s*>$/.exec(type?.trim() ?? '');
  lower(self, 'maxLength', max?.[1] === undefined ? undefined : Number(max[1]));
  for (const decorator of p.getDecorators()) {
    const [base, scope] = (decorator.getCallExpression()?.getExpression().getText() ?? '').split(
      '.',
    );
    const key = base === 'MaxLength' ? 'maxLength' : base === 'MaxItems' ? 'maxItems' : undefined;
    if (key === undefined) {
      continue;
    }
    const part = scope === undefined ? undefined : SCOPES[scope];
    if (scope !== undefined && part === undefined) {
      continue;
    }
    const at = part === undefined ? self : (scoped[part] ??= {});
    lower(at, key, boundOf(decorator));
  }
  const limits: ManifestLimits = {
    ...self,
    ...Object.fromEntries(
      Object.entries(scoped).filter(([, bounds]) => Object.keys(bounds).length > 0),
    ),
  };
  return Object.keys(limits).length === 0 ? {} : { limits };
}

/** A property of an object literal, by name. */
function propOf(object: Node | undefined, name: string): Node | undefined {
  if (object === undefined || !Node.isObjectLiteralExpression(object)) {
    return undefined;
  }
  const property = object.getProperty(name);
  return property !== undefined && Node.isPropertyAssignment(property)
    ? property.getInitializer()
    : undefined;
}

/** The strings of an array literal (`['a', 'b']`, `['a', 'b'] as const`). */
function stringsOf(node: Node | undefined): string[] | undefined {
  let at = node;
  while (at !== undefined && (Node.isAsExpression(at) || Node.isSatisfiesExpression(at))) {
    at = at.getExpression();
  }
  if (at === undefined || !Node.isArrayLiteralExpression(at)) {
    return undefined;
  }
  return at.getElements().flatMap((e) => {
    const text = stringOf(e);
    return text === undefined ? [] : [text];
  });
}

/**
 * The strings of an array literal, also when it is a `const` of the same file
 * (`modes: TEXT_MODES` with `const TEXT_MODES = ['beforeValidate', 'response'] as const`).
 */
function constStringsOf(node: Node | undefined): string[] | undefined {
  if (node !== undefined && Node.isIdentifier(node)) {
    const declaration = node.getSourceFile().getVariableDeclaration(node.getText());
    return stringsOf(declaration?.getInitializer());
  }
  return stringsOf(node);
}

const SOURCES = ['Path', 'Query', 'Header', 'Cookie', 'Body', 'Upload'];

/** Where an HTTP input field comes from, by its source decorator (`@Path()` → `path`). */
function sourceOf(p: PropertyDeclaration): { source?: string; sourceName?: string } {
  const source = p.getDecorators().find((d) => SOURCES.includes(d.getName()));
  if (source === undefined) {
    return {};
  }
  const sourceName = stringOf(source.getArguments()[0]);
  return {
    source: source.getName().toLowerCase(),
    ...(sourceName === undefined ? {} : { sourceName }),
  };
}

/** The options of a deprecation written as string literals (`{ since: '2.4', removeIn: '3.0' }`). */
function deprecationOf(
  node: Node | undefined,
): Pick<ManifestDeprecation, 'since' | 'removeIn' | 'use' | 'deprecatedAt' | 'sunset'> {
  const out: Partial<Record<'since' | 'removeIn' | 'use' | 'deprecatedAt' | 'sunset', string>> = {};
  for (const name of ['since', 'removeIn', 'use', 'deprecatedAt', 'sunset'] as const) {
    const value = stringOf(propOf(node, name));
    if (value !== undefined) {
      out[name] = value;
    }
  }
  return out;
}

/** Whether the nearest JSDoc of a node has the `@deprecated` tag. */
function isTagged(node: Node): boolean {
  return (
    Node.isJSDocable(node) &&
    node.getJsDocs().some((d) => d.getTags().some((t) => t.getTagName() === 'deprecated'))
  );
}

/** A deprecation found on a class or its member, before the FQN of the class is known. */
interface ClassDeprecation extends Omit<ManifestDeprecation, 'fqn'> {
  /** The class, its file and the FQN its `@Fqn` gives. */
  readonly cls: string;
  readonly fqnOfClass: string | undefined;
  readonly member: string | undefined;
  /** For a config alias: the old key, after the member (`<field>#<KEY>`). */
  readonly key?: string;
}

/** A class, read before its FQN is known: its public members and the old keys of its `@Alias`. */
interface ClassObjects {
  readonly cls: string;
  readonly file: string;
  readonly fqnOfClass: string | undefined;
  /** `<member>`, and `<member>#<KEY>` for an old key. */
  readonly members: string[];
}

/**
 * `@ConfigKey` of a property as the manifest carries it: that it has one, and its key when it is
 * written as a string (`@ConfigKey('max-batch')`, `@ConfigKey({ name: 'max-batch' })`). A name
 * that is not written out (a constant) is left out with the mark: the field's name is not its key.
 */
function configKeyOf(
  property: PropertyDeclaration,
): Pick<ManifestField, 'isConfigKey' | 'configKey'> {
  const decorator = property.getDecorator('ConfigKey');
  if (decorator === undefined) {
    return {};
  }
  const [first] = decorator.getArguments();
  const named = Node.isObjectLiteralExpression(first) ? first.getProperty('name') : first;
  if (named === undefined) {
    return { isConfigKey: true };
  }
  const name = stringOf(Node.isPropertyAssignment(named) ? named.getInitializer() : named);
  return name === undefined ? {} : { isConfigKey: true, configKey: name };
}

/**
 * `path` and `keyCase` of the options of a config section (`@Config`, `forkConfig`), when they
 * are written as strings.
 */
function sectionPathOf(options: Node | undefined): Pick<ManifestEntry, 'configPath' | 'keyCase'> {
  const configPath = stringOf(propOf(options, 'path'));
  const keyCase = stringOf(propOf(options, 'keyCase'));
  return {
    ...(configPath === undefined ? {} : { configPath }),
    ...(keyCase === undefined ? {} : { keyCase }),
  };
}

/** Which section the keys fall back to and whether it is read on demand (`@Config`, `forkConfig`). */
function sectionReadOf(options: Node | undefined): Pick<ManifestEntry, 'fallback' | 'isOnDemand'> {
  const fallback = stringOf(propOf(options, 'fallback'));
  return {
    ...(fallback === undefined ? {} : { fallback }),
    ...(isTrue(propOf(options, 'onDemand')) ? { isOnDemand: true as const } : {}),
  };
}

/** The keys of the `@Alias` of a config field that are written as strings. */
function aliasesOf(p: PropertyDeclaration): Pick<ManifestField, 'aliases'> {
  const aliases = (p.getDecorator('Alias')?.getArguments() ?? [])
    .map((a) => stringOf(a))
    .filter((k) => k !== undefined);
  return aliases.length === 0 ? {} : { aliases };
}

/** `orderId` → `ORDER_ID`, `tlsCAFile` → `TLS_CA_FILE`, as the config engine names its keys. */
function upperSnake(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toUpperCase();
}

/** Reads a package without running it. */
class Extractor {
  private readonly _project: Project;
  private readonly _dir: string;
  private readonly _prefix: string | undefined;
  private readonly _entries: ManifestEntry[] = [];
  private readonly _usages: ManifestUsage[] = [];
  /** The named imports of each file read so far (`_importsOf`). */
  private readonly _imports = new Map<SourceFile, ReadonlyMap<string, ImportedName>>();
  private readonly _ruleRelations: ManifestRuleRelation[] = [];
  /** `def.conflicts(...)` calls, by the definition (its variable or its factory name). */
  private readonly _conflicts = new Map<string, string[]>();
  /** Aliases by their name, with the variable of their original. */
  private readonly _aliases = new Map<string, string>();
  /**
   * The decorators a decorator factory puts on the method it decorates, by the factory's name
   * (`ChunkedUpload` applies `Post`, `Patch`, `Input`): routes, transport handlers and the I/O
   * decorators, so `leyyo extract` records its methods like those it applies (`_composites`).
   */
  private readonly _applied = new Map<string, readonly string[]>();
  /** The deprecations of classes and members, resolved to FQNs by `deprecations`. */
  private readonly _classDeprecations: ClassDeprecation[] = [];
  /** The deprecated values of literals and enums. */
  private readonly _valueDeprecations: ManifestDeprecation[] = [];
  /** Every class with its public members and the old keys of its `@Alias`, for `objects`. */
  private readonly _classObjects: ClassObjects[] = [];
  /**
   * The classes no decorator the reader knows gives a kind, with the keys of their decorators (a
   * name, or the variable of `X.decorate()`): one of the package that gives a stereotype
   * (`stereotype` of an entry) gives it its kind once every file is read (cli-30).
   */
  private readonly _unknownClasses: {
    readonly file: SourceFile;
    readonly cls: ClassDeclaration;
    readonly keys: readonly string[];
  }[] = [];
  /** The name of the package, read once (`_packageName`). */
  private _name: string | undefined;
  /** The directions of the driver classes, read from their `static direction` (broker-308). */
  private readonly _directions: DirectionReader = driverDirection.reader();
  /** The classes of the package, told apart where two have one name. */
  private readonly _packageClasses: ClassReader;
  /**
   * The classes the arguments of a call after `extends` name (`EntityApi(Product)`), as references,
   * by the reference of the class that extends it: `parent` keeps the call as it is written.
   */
  private readonly _calledWith = new Map<string, readonly string[]>();
  /**
   * The FQNs of what the dependencies export, for the references to them; `undefined`
   * while a dependency itself is read for its FQNs, whose references nobody reads.
   */
  private readonly _fqns: DependencyFqnReader | undefined;

  /** The packages whose lists were read, by name (`_packageOf`). */
  private readonly _packages = new Map<string, Extractor | 'installed' | undefined>();

  constructor(dir: string, prefix: string | undefined, isShallow = false) {
    this._dir = dir;
    this._prefix = prefix;
    this._fqns = isShallow ? undefined : dependencyFqns.reader(dir, sourceEntries);
    this._project = packageReading.project(dir);
    this._packageClasses = packageClasses.reader(this._project, dir);
  }

  /** The classes whose name does not say which one it is (`sameNames` of the manifest). */
  sameNames(): readonly ManifestSameName[] {
    return this._packageClasses.sameNames();
  }

  /** What the entry points of the package export (`exports` of the manifest). */
  exports(): Readonly<Record<string, ManifestExports>> {
    return packageExports.of(this._packageClasses);
  }

  /** The number of classes of each source file. */
  classes(): Record<string, number> {
    return Object.fromEntries(
      this._project
        .getSourceFiles()
        .map(
          (f) =>
            [
              path.relative(this._dir, f.getFilePath()).split(path.sep).join('/'),
              f.getClasses().length,
            ] as const,
        )
        .filter(([, count]) => count > 0)
        .sort(([a], [b]) => a.localeCompare(b, 'en')),
    );
  }

  run(): ManifestEntry[] {
    for (const file of this._project.getSourceFiles()) {
      for (const cls of file.getClasses()) {
        this._class(file, cls);
        this._uses(file, cls);
        this._deprecationsOf(file, cls);
      }
      this._calls(file);
      this._lives(file);
      this._hubAreas(file);
    }
    this._hubReports();
    this._stereotypedClasses();
    const entries = this._entries.map((e) => {
      const original = this._aliases.get(e.name);
      const base =
        original === undefined ? undefined : this._entries.find((o) => o.defVar === original);
      if (base !== undefined) {
        e = {
          ...e,
          ...(e.targets === undefined && base.targets !== undefined
            ? { targets: base.targets }
            : {}),
          ...(e.repeat === undefined && base.repeat !== undefined ? { repeat: base.repeat } : {}),
          ...(base.endpoint === true ? { endpoint: true as const } : {}),
          ...(base.answersResult === true ? { answersResult: true as const } : {}),
          ...(e.stereotype === undefined && base.stereotype !== undefined
            ? { stereotype: base.stereotype }
            : {}),
        };
      }
      const applied = this._applied.get(e.name);
      if (applied !== undefined) {
        e = { ...e, endpoint: true as const, applies: applied };
      }
      // A definition takes the JSDoc of the declaration it is known by when it has none of its
      // own (`defineLiteral(OrderStatusItems, ...)`: the type of the literal, the enum), and
      // always the one of its factory (`export const Injectable = injectableDef.factory(...)`),
      // which speaks to the user, not the one of the definition (`injectableDef`).
      const isFactory = e.defVar !== undefined && e.defVar !== e.name;
      const named =
        (e.doc === undefined || isFactory) && e.kind !== 'ws-live' && e.kind !== 'hub-area'
          ? (this._docOfName(e.name, e.file) ??
            (e.kind === 'literal' ? this._docOfName(`${e.name}Items`, e.file) : undefined))
          : undefined;
      if (named !== undefined) {
        e = { ...e, doc: named };
      }
      const conflicts = [
        ...(e.defVar === undefined ? [] : (this._conflicts.get(e.defVar) ?? [])),
        ...(this._conflicts.get(e.name) ?? []),
      ];
      return conflicts.length === 0 ? e : { ...e, conflicts };
    });
    return this._linkModels(entries).sort(
      (a, b) => a.kind.localeCompare(b.kind, 'en') || a.name.localeCompare(b.name, 'en'),
    );
  }

  /** The decorators used on the classes and members of the package. */
  usages(): ManifestUsage[] {
    return this._usages;
  }

  /**
   * The deprecated objects of the package, sorted by FQN; a class takes the FQN of its entry
   * (`entries`, the result of `run`), else of its `@Fqn`, else its reference in the package.
   */
  deprecations(entries: readonly ManifestEntry[]): ManifestDeprecation[] {
    const members = this._classDeprecations.map(
      ({ cls, fqnOfClass, member, key, ...rest }): ManifestDeprecation => {
        const owner = this._ownerOf(entries, cls, rest.file, fqnOfClass);
        const fqn = member === undefined ? owner : `${owner}.${member}`;
        return { fqn: key === undefined ? fqn : `${fqn}#${key}`, ...rest };
      },
    );
    return [...members, ...this._valueDeprecations].sort(
      (a, b) => a.fqn.localeCompare(b.fqn, 'en') || a.kind.localeCompare(b.kind, 'en'),
    );
  }

  /**
   * The objects of the package that a deprecation can name, by the FQNs of `deprecations`: every
   * class, its public members and the old keys of its `@Alias`, and the values of its literals
   * and enums; a literal or an enum whose values cannot be read has all of them.
   */
  objects(entries: readonly ManifestEntry[]): PackageObjects {
    const names = new Set<string>();
    // The names that are FQNs: a class without one is named by its bare class name above.
    const fqns = new Set<string>();
    for (const { cls, file, fqnOfClass, members } of this._classObjects) {
      const fqn = this._fqnOfClass(entries, cls, file, fqnOfClass);
      // Without an FQN its name and its file name it: a second class of the name that comes or
      // goes changes how a deprecation writes it, and the object is not removed by that.
      for (const owner of fqn === undefined ? [cls, manifestRef.ofFile(file, cls)] : [fqn]) {
        for (const name of [owner, ...members.map((m) => `${owner}.${m}`)]) {
          names.add(name);
          if (fqn !== undefined) {
            fqns.add(name);
          }
        }
      }
    }
    const unread = new Set<string>();
    for (const e of entries.filter((i) => i.kind === 'literal' || i.kind === 'enum')) {
      const fqn = e.fqn ?? e.name;
      const values = (e.values ?? []).map((v) => `${fqn}#${v}`);
      for (const name of [fqn, ...values]) {
        names.add(name);
        if (e.fqn !== undefined) {
          fqns.add(name);
        }
      }
      if (e.values === undefined) {
        unread.add(fqn);
      }
    }
    return {
      has: (fqn) => names.has(fqn) || unread.has(fqn.replace(/#[^#]*$/, '')),
      fqns: [...fqns].sort(),
    };
  }

  /** The FQN of a class, else its reference in the package. */
  private _ownerOf(
    entries: readonly ManifestEntry[],
    cls: string,
    file: string,
    fqnOfClass: string | undefined,
  ): string {
    return (
      this._fqnOfClass(entries, cls, file, fqnOfClass) ??
      (this._packageClasses.isShared(cls) ? manifestRef.ofFile(file, cls) : cls)
    );
  }

  /** The FQN of a class: of its entry, else of its `@Fqn`. */
  private _fqnOfClass(
    entries: readonly ManifestEntry[],
    cls: string,
    file: string,
    fqnOfClass: string | undefined,
  ): string | undefined {
    return (
      entries.find((e) => e.name === cls && e.file === file && e.fqn !== undefined)?.fqn ??
      fqnOfClass
    );
  }

  /**
   * Whether a decorator of a file is `name` of `@leyyo/core` (imported as it is or renamed); in
   * `@leyyo/core` itself, its own.
   */
  private _isCore(file: SourceFile, decorator: string, name: string): boolean {
    const imported = this._importsOf(file).get(decorator);
    if (imported?.name !== name) {
      return false;
    }
    return (
      imported.from === CORE_PACKAGE ||
      (imported.from.startsWith('.') && this._packageName() === CORE_PACKAGE)
    );
  }

  /** The name of the package read. */
  private _packageName(): string {
    this._name ??= (
      packageJson.need(this._dir) as {
        name?: string;
      }
    ).name;
    return this._name ?? '';
  }

  /**
   * Records the deprecations of a class and of its public members: `@Deprecated` of `@leyyo/core`
   * and the JSDoc `@deprecated` tag (each without the other too, for the build's warning), and
   * the deprecated old keys of `@Alias(..., { deprecated })`.
   */
  private _deprecationsOf(file: SourceFile, cls: ClassDeclaration): void {
    const name = cls.getName();
    if (name === undefined) {
      return;
    }
    const relative = path.relative(this._dir, file.getFilePath()).split(path.sep).join('/');
    const fqnOfClass = this._fqn(cls.getDecorator('Fqn')?.getArguments()[0], name);
    const members: string[] = [];
    this._classObjects.push({ cls: name, file: relative, fqnOfClass, members });
    const record = (node: Node, kind: string, member: string | undefined): void => {
      const decorators = Node.isDecoratable(node) ? node.getDecorators() : [];
      if (member !== undefined) {
        members.push(member);
      }
      const decorator = decorators.find((d) => this._isCore(file, d.getName(), 'Deprecated'));
      const tagged = isTagged(node);
      if (decorator !== undefined || tagged) {
        this._classDeprecations.push({
          cls: name,
          fqnOfClass,
          member,
          kind,
          ...(decorator === undefined ? {} : deprecationOf(decorator.getArguments()[0])),
          file: relative,
          line: (decorator ?? node).getStartLineNumber(),
          isDecorated: decorator !== undefined,
          isTagged: tagged,
        });
      }
      for (const alias of decorators.filter((d) => this._isCore(file, d.getName(), 'Alias'))) {
        const args = alias.getArguments();
        const deprecated = propOf(args.at(-1), 'deprecated');
        if (member === undefined) {
          continue;
        }
        const keys = args.map((a) => stringOf(a)).filter((k) => k !== undefined);
        members.push(...keys.map((k) => `${member}#${k}`));
        if (deprecated === undefined) {
          continue;
        }
        for (const key of keys) {
          this._classDeprecations.push({
            cls: name,
            fqnOfClass,
            member,
            key,
            kind: 'config-alias',
            ...deprecationOf(deprecated),
            file: relative,
            line: alias.getStartLineNumber(),
            isDecorated: true,
          });
        }
      }
    };
    record(cls, 'class', undefined);
    const isPublic = (m: { getScope(): Scope; getName(): string }): boolean =>
      m.getScope() === Scope.Public && !m.getName().startsWith('#');
    for (const m of cls.getMethods().filter(isPublic)) {
      record(m, 'method', m.getName());
    }
    for (const g of cls.getGetAccessors().filter(isPublic)) {
      record(g, 'getter', g.getName());
    }
    for (const t of cls.getSetAccessors().filter(isPublic)) {
      record(t, 'setter', t.getName());
    }
    for (const p of cls.getProperties().filter(isPublic)) {
      const isAccessor = p.getModifiers().some((m) => m.getText() === 'accessor');
      record(p, isAccessor ? 'accessor' : 'field', p.getName());
    }
  }

  /**
   * The deprecated values of a literal or an enum: the `deprecated` of the options of
   * `defineLiteral` / `defineEnum` (`{ deprecated: { 'legacy-hold': { since, removeIn } } }`).
   */
  private _valuesDeprecated(file: SourceFile, fqn: string, options: Node | undefined): void {
    const deprecated = propOf(options, 'deprecated');
    if (deprecated === undefined || !Node.isObjectLiteralExpression(deprecated)) {
      return;
    }
    const relative = path.relative(this._dir, file.getFilePath()).split(path.sep).join('/');
    for (const property of deprecated.getProperties()) {
      if (!Node.isPropertyAssignment(property)) {
        continue;
      }
      const value = property.getName().replace(/^['"]|['"]$/g, '');
      this._valueDeprecations.push({
        fqn: `${fqn}#${value}`,
        kind: 'literal-value',
        ...deprecationOf(property.getInitializer()),
        file: relative,
        line: property.getStartLineNumber(),
        isDecorated: true,
      });
    }
  }

  /**
   * The `covers`, `coveredBy` and `sameAs` of a rule spec, and the `canonical` pipe of a format
   * (`canonical: 'leyyo.rule.ToIban'` of `leyyo.rule.IsIban`): the format runs it before the
   * pipes written on a field, so it covers the pipe (cli-16).
   */
  private _addRelations(fqn: string, spec: Node | undefined): void {
    const covers = propOf(spec, 'covers');
    if (covers !== undefined) {
      this._ruleRelations.push({ kind: 'cover', rule: fqn, ...coverOf(covers) });
    }
    const canonical = stringOf(propOf(spec, 'canonical'));
    if (canonical !== undefined) {
      this._ruleRelations.push({ kind: 'cover', rule: fqn, rules: [canonical] });
    }
    for (const covering of stringsOf(propOf(spec, 'coveredBy')) ?? []) {
      this._ruleRelations.push({ kind: 'cover', rule: covering, rules: [fqn] });
    }
    for (const same of stringsOf(propOf(spec, 'sameAs')) ?? []) {
      this._ruleRelations.push({ kind: 'equate', rule: fqn, other: same });
    }
  }

  /** The relations between rules the package declares. */
  ruleRelations(): ManifestRuleRelation[] {
    return this._ruleRelations;
  }

  /** Records the decorators of a class and of its members, with the package they come from. */
  private _uses(file: SourceFile, cls: ClassDeclaration): void {
    const name = cls.getName();
    if (name === undefined) {
      return;
    }
    const imports = new Map<string, string>();
    for (const declaration of file.getImportDeclarations()) {
      const from = declaration.getModuleSpecifierValue();
      for (const named of declaration.getNamedImports()) {
        imports.set(named.getAliasNode()?.getText() ?? named.getName(), from);
      }
    }
    const relative = path.relative(this._dir, file.getFilePath()).split(path.sep).join('/');
    const parent = this._ref(baseClass.expressionOf(cls));
    const record = (
      decorators: readonly Decorator[],
      target: string,
      member: string | undefined,
    ): void => {
      for (const d of decorators) {
        const expression = d.getCallExpression()?.getExpression() ?? d.getExpression();
        const decorator = expression.getText().split('.')[0] ?? '';
        const from = imports.get(decorator);
        this._usages.push({
          decorator,
          from: from === undefined || from.startsWith('.') ? undefined : from,
          class: name,
          ...(parent === undefined ? {} : { parent }),
          member,
          target,
          file: relative,
          line: d.getStartLineNumber(),
        });
      }
    };
    record(cls.getDecorators(), 'class', undefined);
    for (const m of cls.getMethods()) {
      record(m.getDecorators(), 'method', m.getName());
    }
    for (const g of cls.getGetAccessors()) {
      record(g.getDecorators(), 'getter', g.getName());
    }
    for (const t of cls.getSetAccessors()) {
      record(t.getDecorators(), 'setter', t.getName());
    }
    for (const p of cls.getProperties()) {
      const isAccessor = p.getModifiers().some((m) => m.getText() === 'accessor');
      record(p.getDecorators(), isAccessor ? 'accessor' : 'field', p.getName());
    }
  }

  /**
   * The FQN an argument names: a string, `FQN.of('X')`, `FQN` (with the class name), or a `const`
   * of the package that holds one of them (`@Config(BROKER_KAFKA_CONFIG, ...)` with
   * `export const BROKER_KAFKA_CONFIG = 'leyyo.broker.kafka.BrokerKafkaConfig'`, in the same file
   * or imported from another file of the package).
   */
  private _fqn(node: Node | undefined, name: string, depth = 0): string | undefined {
    let at = node;
    while (
      at !== undefined &&
      (Node.isAsExpression(at) ||
        Node.isSatisfiesExpression(at) ||
        Node.isParenthesizedExpression(at))
    ) {
      at = at.getExpression();
    }
    const text = stringOf(at);
    if (text !== undefined) {
      return text;
    }
    if (at === undefined || depth > 5) {
      return undefined;
    }
    const resolve = (identifier: Node): Node | undefined =>
      this._constant(identifier)?.getInitializer();
    // A namespace (`FQN`, `FQN.sub('billing')`, a const holding one) or `.of('X')` of one.
    const read = namespaceExpr.fqnOf(at, name, this._prefix, resolve);
    if (read !== undefined || !Node.isIdentifier(at)) {
      return read;
    }
    // A const holding a string (`const ID = 'acme.X'`).
    return this._fqn(resolve(at), name, depth + 1);
  }

  /**
   * The `const` an identifier names: in its file, or imported from another file of the package
   * (by its name there, also through a barrel). `undefined` for a `let`, a parameter, a name
   * imported from another package or one not found.
   */
  private _constant(identifier: Node): VariableDeclaration | undefined {
    const file = identifier.getSourceFile();
    const used = identifier.getText();
    const imported = this._importsOf(file).get(used);
    if (imported !== undefined && !imported.from.startsWith('.')) {
      return undefined;
    }
    const name = imported?.name ?? used;
    const declaration =
      (imported === undefined ? file.getVariableDeclaration(name) : undefined) ??
      this._project
        .getSourceFiles()
        .map((f) => f.getVariableDeclaration(name))
        .find((d) => d !== undefined && exportedNode.is(d));
    return declaration?.getVariableStatement()?.getDeclarationKind() ===
      VariableDeclarationKind.Const
      ? declaration
      : undefined;
  }

  private _base(
    file: SourceFile,
    node: Node,
    name: string,
    kind: string,
    isExported: boolean,
  ): ManifestEntry {
    const doc = this._doc(node);
    return {
      kind,
      name,
      fqn: undefined,
      ...(doc === undefined ? {} : { doc }),
      file: path.relative(this._dir, file.getFilePath()).split(path.sep).join('/'),
      line: node.getStartLineNumber(),
      isExported,
    };
  }

  /**
   * The first sentence of the JSDoc of a class, or of the statement a definition call stands in
   * (`export const X = defineY(...)`, `defineY(...);`, also inside `builtin(...)`). A call nested
   * in other code (a `wsLive(...)` in a list) has none.
   */
  private _doc(node: Node): string | undefined {
    let at: Node = node;
    for (;;) {
      if (Node.isClassDeclaration(at) || Node.isStatement(at)) {
        return Node.isJSDocable(at) ? this._sentence(at) : undefined;
      }
      const parent: Node | undefined = at.getParent();
      const isWrapper =
        Node.isCallExpression(at) ||
        Node.isArrowFunction(at) ||
        Node.isAsExpression(at) ||
        Node.isSatisfiesExpression(at) ||
        Node.isVariableDeclaration(at) ||
        Node.isVariableDeclarationList(at);
      // A call is wrapped only as the body of an arrow (`builtin('x', () => define(...))`) or
      // as an argument of `builtin(...)`, never as an element of a list or an object.
      if (!isWrapper || parent === undefined || Node.isArrayLiteralExpression(parent)) {
        return undefined;
      }
      if (
        Node.isCallExpression(parent) &&
        parent.getExpression() !== at &&
        parent.getExpression().getText() !== 'builtin'
      ) {
        return undefined;
      }
      at = parent;
    }
  }

  private _relativeOf(file: SourceFile): string {
    return path.relative(this._dir, file.getFilePath()).split(path.sep).join('/');
  }

  /**
   * The doc of what a definition of the file `home` names: a type, an enum, a class or an exported
   * `const`; only one of `home` when several classes have the name.
   */
  private _docOfName(name: string, home: string): string | undefined {
    for (const file of this._project.getSourceFiles()) {
      // The JSDoc of a class says nothing of another class with its name.
      if (this._packageClasses.isShared(name) && this._relativeOf(file) !== home) {
        continue;
      }
      const found =
        file.getTypeAlias(name) ??
        file.getEnum(name) ??
        file.getInterface(name) ??
        file.getClass(name) ??
        file.getVariableStatement(name);
      const doc = found === undefined ? undefined : this._sentence(found);
      if (doc !== undefined) {
        return doc;
      }
    }
    return undefined;
  }

  /**
   * The first sentence of the nearest JSDoc of a node, on one line: its description up to the
   * first `.`, `!` or `?` followed by a space (not inside backticks, not after `e.g.`, `i.e.`,
   * `vs.`, `cf.`), else its first paragraph; `{@link X}` becomes `X`, a label wins over the target.
   */
  private _sentence(node: Node): string | undefined {
    if (!Node.isJSDocable(node)) {
      return undefined;
    }
    // The inner text, not the description: TypeScript reads `@Field` inside backticks as a tag.
    const lines = (node.getJsDocs().at(-1)?.getInnerText() ?? '').split('\n');
    const tag = lines.findIndex((l) => /^\s*@\w/.test(l));
    const description = (tag === -1 ? lines : lines.slice(0, tag)).join('\n').split('```')[0] ?? '';
    const paragraph =
      description
        .trim()
        .split(/\n\s*\n/)[0]
        ?.replace(
          /\{@link(?:code|plain)?\s+([^}\s|]+)(?:\s*\|\s*|\s+)?([^}]*)\}/g,
          (_all, target: string, label: string) => (label.trim() === '' ? target : label.trim()),
        )
        .replace(/\s+/g, ' ')
        .trim() ?? '';
    if (paragraph === '') {
      return undefined;
    }
    let isCode = false;
    for (let index = 0; index < paragraph.length; index++) {
      const char = paragraph[index];
      if (char === '`') {
        isCode = !isCode;
      } else if (
        !isCode &&
        (char === '.' || char === '!' || char === '?') &&
        (index + 1 === paragraph.length || paragraph[index + 1] === ' ')
      ) {
        const sentence = paragraph.slice(0, index + 1);
        if (!/(?:^|[\s(])(?:e\.g|i\.e|vs|cf)\.$/.test(sentence)) {
          return sentence;
        }
      }
    }
    return paragraph;
  }

  private _fields(cls: ClassDeclaration, prefix?: string): ManifestField[] {
    return cls.getProperties().flatMap((p: PropertyDeclaration) => {
      const field = p.getDecorator('Field');
      if (field === undefined) {
        return [];
      }
      const [first] = field.getArguments();
      const name = p.getName();
      return [
        {
          name,
          type: stringOf(first) ?? (first === undefined ? undefined : this._written(first)),
          initial: p.getInitializer()?.getText(),
          isOptional: p.hasQuestionToken() || /\|\s*undefined\b/.test(stringOf(first) ?? ''),
          isSecret: p.getDecorator('Secret') !== undefined,
          ...limitsOf(p, stringOf(first)),
          ...sourceOf(p),
          // A section without a prefix reads the field's own key (`NODE_ENV`), as the config
          // engine of @leyyo/core does; never `_NODE_ENV`.
          ...(prefix === undefined
            ? {}
            : { env: prefix === '' ? upperSnake(name) : `${prefix}_${upperSnake(name)}` }),
          ...configKeyOf(p),
          ...aliasesOf(p),
        },
      ];
    });
  }

  /**
   * Whether a decorator of the file is the one of its area (`DECORATOR_PACKAGES`): not imported
   * from another package. A decorator of no area, one imported from a file of the project, and
   * one the package defines itself count.
   */
  private _isOwn(file: SourceFile, decorator: string): boolean {
    return classRoles.isOwn(
      this._nameOf(file, decorator),
      this._importsOf(file).get(decorator)?.from,
    );
  }

  /** The name a decorator has in its module: `BrokerListener` of `Listener as BrokerListener`. */
  private _nameOf(file: SourceFile, decorator: string): string {
    return this._importsOf(file).get(decorator)?.name ?? decorator;
  }

  /** The named imports of a file, by the name used in the file. */
  private _importsOf(file: SourceFile): ReadonlyMap<string, ImportedName> {
    let imports = this._imports.get(file);
    if (imports === undefined) {
      const found = new Map<string, ImportedName>();
      for (const declaration of file.getImportDeclarations()) {
        const from = declaration.getModuleSpecifierValue();
        for (const named of declaration.getNamedImports()) {
          found.set(named.getAliasNode()?.getText() ?? named.getName(), {
            name: named.getName(),
            from,
          });
        }
      }
      imports = found;
      this._imports.set(file, imports);
    }
    return imports;
  }

  /**
   * The reference a node makes (`manifestRef`): a name of the package as it is declared
   * (`OrderDto`, also behind a local alias; `billing/address#Address` when another class of the
   * package has the name), a name of another package by its FQN
   * (`leyyo.core.BadRequestError`) or, without one, by the module and the name it exports there
   * (`@leyyo/sql/SqlDriverBase`, `@leyyo/core/testing/TestStage`, `kafkajs/default`), never by
   * the alias of the import. A member of a namespace import (`dtos.OrderDto`) is read the same
   * way; anything else (a call, a string, an array) is no reference and stays as it is written.
   */
  private _ref(node: Node | undefined): string | undefined {
    if (node === undefined) {
      return undefined;
    }
    const file = node.getSourceFile();
    if (Node.isIdentifier(node)) {
      const local = node.getText();
      const imported = this._packageClasses.importsOf(file).get(local);
      if (imported === undefined || imported.name === '*') {
        const own = file.getClass(local);
        return own === undefined ? local : this._packageClasses.refOf(own);
      }
      return this._refOf(file, imported, local);
    }
    if (Node.isPropertyAccessExpression(node) && Node.isIdentifier(node.getExpression())) {
      const namespace = this._packageClasses.importsOf(file).get(node.getExpression().getText());
      if (namespace?.name === '*') {
        return this._refOf(file, { name: node.getName(), from: namespace.from }, node.getName());
      }
    }
    return node.getText();
  }

  /** The reference of an imported name; `local` is the name it has in the file. */
  private _refOf(file: SourceFile, imported: ImportedName, local: string): string {
    const { name, from } = imported;
    const isOwn =
      manifestRef.isOwnModule(from) || manifestRef.packageOf(from) === this._packageName();
    if (isOwn) {
      // Named by its class, also when a file of the package exports it by default or renamed.
      const cls = this._packageClasses.imported(file, imported);
      return cls === undefined
        ? name === 'default'
          ? local
          : name
        : this._packageClasses.refOf(cls);
    }
    const fqn = name === 'default' ? undefined : this._fqns?.of(from, name);
    return fqn ?? manifestRef.ofPackage(from, name);
  }

  /**
   * A class as a field that keeps what is written holds it (`graphqlType`, `options`, the type of a
   * field): its name in the file, unless another class of the package has that name; then the
   * reference that says which.
   */
  private _written(node: Node): string {
    const text = node.getText();
    if (!Node.isIdentifier(node)) {
      return text;
    }
    const cls = this._packageClasses.find(node.getSourceFile(), text);
    if (cls !== undefined) {
      return this._packageClasses.isShared(cls.getName() ?? '')
        ? this._packageClasses.refOf(cls)
        : text;
    }
    // A class of another package under the name of one of this package.
    const isTaken =
      this._packageClasses.isShared(text) || this._packageClasses.named(text) !== undefined;
    return isTaken ? (this._ref(node) ?? text) : text;
  }

  /**
   * The class a class extends, as its manifest names it: a reference (`_ref`) followed by its
   * type arguments as they are written (`@leyyo/broker/BrokerBase<KafkaClient, Options>`), or the
   * expression after `extends` as it is written (a call such as `PartialType(OrderDto)`).
   */
  private _parentRef(cls: ClassDeclaration): string | undefined {
    const written = cls.getExtends();
    const expression = written?.getExpression();
    if (
      written === undefined ||
      expression === undefined ||
      !(Node.isIdentifier(expression) || Node.isPropertyAccessExpression(expression))
    ) {
      return written?.getText();
    }
    const args = written.getTypeArguments().map((a) => a.getText());
    return `${this._ref(expression) ?? ''}${args.length === 0 ? '' : `<${args.join(', ')}>`}`;
  }

  /**
   * The routes of a class and of the rules it extends (cli-706): `extends Crud({ ... })` or
   * `extends rules(Crud(...), Counted(...))` take the routes of the class each `defineRule` makes,
   * below the path of this class. A method of the class itself with the name of a rule's route
   * replaces that route: with a verb of its own it is its own route, without one the route is gone
   * (as the server has it).
   */
  private _routesWithRules(cls: ClassDeclaration, base: string): ManifestRoute[] {
    const own = new Set(cls.getMethods().map((m) => m.getName()));
    const fromRules = this._ruleClassesOf(cls)
      .flatMap((c) => this._routes(c, base))
      .filter((r) => !own.has(r.member));
    return [...fromRules, ...this._routes(cls, base)];
  }

  /** The classes the rules a class extends make, found by the `defineRule` of each. */
  private _ruleClassesOf(cls: ClassDeclaration): (ClassDeclaration | ClassExpression)[] {
    const expr = cls.getExtends()?.getExpression();
    if (!Node.isCallExpression(expr)) {
      return [];
    }
    // `rules(Crud(...), Counted(...))` lists several; `Crud(...)` is one.
    const calls =
      expr.getExpression().getText() === 'rules'
        ? expr.getArguments().filter((a) => Node.isCallExpression(a))
        : [expr];
    return calls.flatMap((call) => {
      const callee = call.getExpression();
      return (Node.isIdentifier(callee) ? declaredNames.of(callee) : []).flatMap((d) => {
        const init = Node.isVariableDeclaration(d) ? d.getInitializer() : undefined;
        const make = Node.isCallExpression(init) ? init.getArguments()[1] : undefined;
        if (
          !Node.isCallExpression(init) ||
          init.getExpression().getText() !== 'defineRule' ||
          make === undefined
        ) {
          return [];
        }
        return [
          ...make.getDescendantsOfKind(SyntaxKind.ClassDeclaration),
          ...make.getDescendantsOfKind(SyntaxKind.ClassExpression),
        ];
      });
    });
  }

  private _routes(cls: ClassDeclaration | ClassExpression, base: string): ManifestRoute[] {
    return cls.getMethods().flatMap((m) => {
      const verb = m.getDecorators().find((d) => VERBS[d.getName()] !== undefined);
      if (verb === undefined) {
        return [];
      }
      const sub = stringOf(verb.getArguments()[0]) ?? '';
      const argOf = (d: Decorator | undefined): string | undefined =>
        this._ref(d?.getArguments()[0]);
      return [
        {
          member: m.getName(),
          verb: VERBS[verb.getName()] ?? verb.getName(),
          path: `${base}${sub}` || '/',
          input: argOf(m.getDecorator('Input')),
          output: argOf(m.getDecorator('Output')),
          throws: (m.getDecorator('Throws')?.getArguments() ?? []).map(
            (a) => this._ref(a) ?? a.getText(),
          ),
        },
      ];
    });
  }

  /** The handlers of a transport host, by the decorators of its methods. */
  private _handlers(cls: ClassDeclaration): ManifestHandler[] {
    const file = cls.getSourceFile();
    return cls.getMethods().flatMap((m) => {
      const input = this._ref(m.getDecorator('Input')?.getArguments()[0]);
      return m.getDecorators().flatMap((d) => {
        const kind = HANDLER_KINDS[this._nameOf(file, d.getName())];
        if (kind === undefined || !this._isOwn(file, d.getName())) {
          return [];
        }
        // `@OnEvent('a.b', 'c.d')` and `@OnChannel('a.b', 'c.*')` take several, `@OnTopic` one
        // filter or a list of them (`@OnTopic(['a/+', 'b/#'], { qos })`); the others one or none.
        const args = d.getArguments();
        const [first] = args;
        const targets =
          first === undefined
            ? [{ name: '' }]
            : kind === 'event' || kind === 'channel'
              ? args.map((a) => this._target(a))
              : kind === 'topic'
                ? this._targets(first)
                : [this._target(first)];
        return targets.map((t) => ({ member: m.getName(), kind, ...t, input }));
      });
    });
  }

  /**
   * The name a handler decorator is given: a string, a policy (`MessagingPolicy`, its `target`),
   * or a `const` of the package holding one, also as a member (`TOPICS.created`). Anything else (a
   * call, a constant of another package) is told by its text in `unread`, never left out.
   */
  private _target(node: Node): Pick<ManifestHandler, 'name' | 'unread'> {
    const value = this._constValue(node);
    const text = stringOf(value);
    if (text !== undefined) {
      return { name: text };
    }
    if (value !== undefined && Node.isObjectLiteralExpression(value)) {
      const target = this._member(value, 'target');
      if (target === 'absent') {
        // Options without a name (`@GrpcMethod({ ... })`).
        return { name: '' };
      }
      const name = target === 'unknown' ? undefined : stringOf(this._constValue(target));
      if (name !== undefined) {
        return { name };
      }
    }
    return { name: '', unread: node.getText() };
  }

  /** The names of a list of targets, or of a single one. */
  private _targets(node: Node, depth = 0): Pick<ManifestHandler, 'name' | 'unread'>[] {
    const value = this._constValue(node);
    if (value === undefined || !Node.isArrayLiteralExpression(value) || depth > 5) {
      return [this._target(node)];
    }
    return value
      .getElements()
      .flatMap((e) =>
        Node.isSpreadElement(e) ? this._targets(e.getExpression(), depth + 1) : [this._target(e)],
      );
  }

  /**
   * The value a node stands for: itself without `as`, `satisfies` and parentheses, or what the
   * `const` of the package it names holds (`_constant`), also a member of one (`TOPICS.created`).
   * `undefined` when it cannot be followed.
   */
  private _constValue(node: Node | undefined, depth = 0): Node | undefined {
    let at = node;
    while (
      at !== undefined &&
      (Node.isAsExpression(at) ||
        Node.isSatisfiesExpression(at) ||
        Node.isParenthesizedExpression(at))
    ) {
      at = at.getExpression();
    }
    if (at === undefined || depth > 5) {
      return undefined;
    }
    if (Node.isIdentifier(at)) {
      return this._constValue(this._constant(at)?.getInitializer(), depth + 1);
    }
    if (Node.isPropertyAccessExpression(at)) {
      const owner = this._constValue(at.getExpression(), depth + 1);
      const member = owner === undefined ? 'unknown' : this._member(owner, at.getName());
      return typeof member === 'string' ? undefined : this._constValue(member, depth + 1);
    }
    return at;
  }

  private _operations(cls: ClassDeclaration): ManifestOperation[] {
    return cls.getMethods().flatMap((m) => {
      const decorator = m.getDecorators().find((d) => OPERATIONS[d.getName()] !== undefined);
      if (decorator === undefined) {
        return [];
      }
      // `@GraphqlQuery('order')`, or `@GraphqlField({ name: 'size', isBatch: true })`.
      const [arg] = decorator.getArguments();
      const name = stringOf(arg) ?? stringOf(propOf(arg, 'name')) ?? m.getName();
      const argOf = (d: Decorator | undefined): string | undefined =>
        this._ref(d?.getArguments()[0]);
      return [
        {
          member: m.getName(),
          kind: OPERATIONS[decorator.getName()] ?? decorator.getName(),
          name,
          isBatch: propOf(arg, 'isBatch')?.getText() === 'true',
          input: argOf(m.getDecorator('Input')),
          output: argOf(m.getDecorator('Output')),
        },
      ];
    });
  }

  /**
   * Gives the classes of `_unknownClasses` the stereotype of a class decorator of the package
   * (`defineHost`, `registry.define({ stereotype })`), by its name or the variable of its
   * definition (`@hostDef.decorate()`), unless the name is imported from another package.
   */
  private _stereotypedClasses(): void {
    const aliases = (key: string): string[] => {
      const original = this._aliases.get(key);
      return original === undefined ? [key] : [key, original];
    };
    for (const { file, cls, keys } of this._unknownClasses) {
      const stereotype = keys
        .filter((k) => this._importsOf(file).get(k)?.from.startsWith('.') ?? true)
        .flatMap((k) => aliases(this._nameOf(file, k)))
        .map(
          (k) =>
            this._entries.find((e) => e.kind === 'decorator' && (e.name === k || e.defVar === k))
              ?.stereotype,
        )
        .find((s) => s !== undefined);
      if (stereotype !== undefined) {
        this._class(file, cls, stereotype);
      }
    }
  }

  /**
   * The key of a class decorator for `_stereotypedClasses`: the variable of `X.decorate(...)`,
   * else its name.
   */
  private _decoratorKey(decorator: Decorator): string {
    const callee = decorator.getCallExpression()?.getExpression();
    if (
      callee !== undefined &&
      Node.isPropertyAccessExpression(callee) &&
      callee.getName() === 'decorate' &&
      Node.isIdentifier(callee.getExpression())
    ) {
      return callee.getExpression().getText();
    }
    return decorator.getName();
  }

  /**
   * Reads a class: its kind from its decorators (`CLASS_KINDS`), its fields and members by kind.
   * @param file The file of the class.
   * @param cls The class.
   * @param given The kind a decorator of the package gives (`_stereotypedClasses`).
   */
  private _class(file: SourceFile, cls: ClassDeclaration, given?: string): void {
    const name = cls.getName();
    if (name === undefined) {
      return;
    }
    const decorators = cls
      .getDecorators()
      .filter((d) => this._isOwn(file, d.getName()))
      .map((d) => this._nameOf(file, d.getName()));
    const hasFields = cls.getProperties().some((p) => p.getDecorator('Field') !== undefined);
    const parent = this._parentRef(cls);
    // The contract of a controller or a remote: its base class, read through
    // `remoteContract.of(OrderApi)` of a remote (cli-879); any other base as it is written.
    const contract = parent === undefined ? undefined : this._contractName(cls, parent);
    const base = cls.getExtends()?.getExpression();
    if (Node.isCallExpression(base)) {
      this._calledWith.set(
        `${this._relativeOf(file)}#${name}`,
        base.getArguments().map((a) => this._ref(a) ?? ''),
      );
    }
    const canCreate = !cls.isAbstract() && cls.getStaticMethod('create') !== undefined;
    const roleKind =
      given ?? classRoles.kindOf(decorators, name) ?? (hasFields ? 'dto' : undefined);
    // A driver of a data source: a class with `create` whose class or base says its
    // `static direction` (`BrokerKafka`); a provider of an area is named `*Provider`.
    const direction =
      roleKind === undefined && canCreate ? this._directions.of(cls, this._dir) : undefined;
    const kind =
      roleKind ??
      (canCreate && name.endsWith('Provider')
        ? 'provider'
        : direction === undefined
          ? undefined
          : 'driver');
    if (kind === undefined) {
      const keys = cls.getDecorators().map((d) => this._decoratorKey(d));
      if (keys.length > 0) {
        this._unknownClasses.push({ file, cls, keys });
      }
      return;
    }
    const decorator = (n: string): Decorator | undefined => cls.getDecorator(n);
    const fqnDecorator = decorator('Fqn')?.getArguments()[0];
    let entry: ManifestEntry = {
      ...this._base(file, cls, name, kind, exportedNode.is(cls)),
      ...(parent === undefined ? {} : { parent }),
      fqn: this._fqn(fqnDecorator, name),
    };
    switch (kind) {
      case 'error': {
        // `@ErrorDef(FQN, { ... })`, or the older `@ErrorDef({ fqn, ... })`.
        const [first, second] = decorator('ErrorDef')?.getArguments() ?? [];
        const isOld = first !== undefined && Node.isObjectLiteralExpression(first);
        const options = isOld ? first : second;
        const given = isOld ? propOf(first, 'fqn') : first;
        const message = stringOf(propOf(options, 'message'));
        const statusText = propOf(options, 'status')?.getText();
        const status =
          statusText !== undefined && /^\d{3}$/.test(statusText) ? Number(statusText) : undefined;
        entry = {
          ...entry,
          ...(status === undefined ? {} : { status }),
          fqn: this._fqn(given, name) ?? entry.fqn,
          ...(message === undefined
            ? {}
            : { message, params: [...message.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] ?? '') }),
        };
        break;
      }
      case 'config': {
        const [fqnArg, options] = decorator('Config')?.getArguments() ?? [];
        const prefix = stringOf(propOf(options, 'prefix'));
        entry = {
          ...entry,
          fqn: this._fqn(fqnArg, name),
          ...(prefix === undefined ? {} : { prefix }),
          ...sectionPathOf(options),
          ...sectionReadOf(options),
          fields: this._fields(cls, prefix),
        };
        break;
      }
      case 'settings':
        entry = {
          ...entry,
          fqn: this._fqn(decorator('Settings')?.getArguments()[0], name),
          fields: this._fields(cls),
        };
        break;
      case 'dto':
        entry = { ...entry, fields: this._fields(cls) };
        break;
      case 'entity': {
        const [fqnArg, options] = decorator('Entity')?.getArguments() ?? [];
        entry = {
          ...entry,
          fqn: this._fqn(fqnArg, name) ?? entry.fqn,
          fields: this._fields(cls),
          model: this._model(cls, options),
        };
        break;
      }
      case 'contract': {
        const base = stringOf(decorator('HttpApi')?.getArguments()[0]) ?? '';
        entry = { ...entry, path: base, routes: this._routesWithRules(cls, base) };
        break;
      }
      case 'controller': {
        const own = stringOf(propOf(decorator('Controller')?.getArguments()[0], 'path'));
        entry = {
          ...entry,
          ...(contract === undefined ? {} : { contract }),
          ...(own === undefined ? {} : { path: own }),
          routes: this._routesWithRules(cls, own ?? ''),
        };
        break;
      }
      case 'remote': {
        // `baseUrl: () => config.get(OrderRemoteConfig).baseUrl`: the section and the field the
        // address is read from (cli-22), read from the text of the option.
        const baseUrl = propOf(decorator('Remote')?.getArguments()[0], 'baseUrl')?.getText();
        const read =
          baseUrl === undefined
            ? undefined
            : /^\(\s*\)\s*=>\s*config\s*\.get\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\.\s*([A-Za-z_$][\w$]*)$/.exec(
                baseUrl,
              );
        entry = {
          ...entry,
          ...(contract === undefined ? {} : { contract }),
          ...(read?.[1] === undefined || read[2] === undefined
            ? {}
            : { baseUrlConfig: { section: this._sectionOf(file, read[1]), field: read[2] } }),
        };
        break;
      }
      case 'listener':
      case 'producer':
      case 'subscriber':
      case 'publisher':
      case 'mqtt-subscriber':
      case 'mqtt-publisher':
      case 'worker':
      case 'dispatcher':
      case 'ws-controller':
        entry = { ...entry, handlers: this._handlers(cls) };
        break;
      case 'command': {
        const [given] = decorator('Command')?.getArguments() ?? [];
        const command = stringOf(propOf(given, 'name'));
        const description = stringOf(propOf(given, 'description'));
        const optionsNode = propOf(given, 'options');
        const options = optionsNode === undefined ? undefined : this._written(optionsNode);
        entry = {
          ...entry,
          ...(command === undefined ? {} : { command }),
          ...(description === undefined ? {} : { description }),
          ...(options === undefined ? {} : { options }),
        };
        break;
      }
      case 'scheduler': {
        const pattern = stringOf(propOf(decorator('Scheduler')?.getArguments()[0], 'pattern'));
        entry = { ...entry, ...(pattern === undefined ? {} : { pattern }) };
        break;
      }
      case 'grpc-controller': {
        const service = decorator('GrpcController')?.getArguments()[0]?.getText();
        entry = {
          ...entry,
          ...(service === undefined ? {} : { service }),
          handlers: this._handlers(cls),
        };
        break;
      }
      case 'resolver': {
        const [typeNode] = decorator('GraphqlResolver')?.getArguments() ?? [];
        const type = typeNode === undefined ? undefined : this._written(typeNode);
        entry = {
          ...entry,
          ...(type === undefined ? {} : { graphqlType: type }),
          operations: this._operations(cls),
        };
        break;
      }
      case 'service': {
        const hooks = cls.getMethods().flatMap((m) =>
          m
            .getDecorators()
            .map((d) => d.getName())
            .filter((d) => HOOK_DECORATORS.includes(d)),
        );
        const methods = cls
          .getMethods()
          .filter((m) =>
            classRoles.isPublic({
              name: m.getName(),
              isStatic: m.isStatic(),
              isHidden: m.getScope() === Scope.Private || m.getScope() === Scope.Protected,
            }),
          )
          .map((m) => m.getName());
        const collection = this._collectionOf(cls);
        entry = {
          ...entry,
          hooks,
          methods: [...new Set(methods)],
          ...(collection === undefined ? {} : { collection }),
        };
        break;
      }
      case 'provider':
      case 'driver': {
        const area = kind === 'provider' ? this._areaOf(cls) : undefined;
        entry = {
          ...entry,
          ...(area === undefined ? {} : { area }),
          ...(direction?.kind === 'literal' ? { direction: direction.value } : {}),
        };
        break;
      }
      default:
        break;
    }
    const checks = this._checksOf(file, cls);
    this._entries.push(checks.length === 0 ? entry : { ...entry, checks });
  }

  /** The checks of the caller on a class, its methods and its fields (`@leyyo/security`). */
  private _checksOf(file: SourceFile, cls: ClassDeclaration): ManifestCheck[] {
    const isSecurity = (d: Decorator): boolean =>
      this._importsOf(file).get(d.getName())?.from === SECURITY_PACKAGE;
    const resourceNode = cls
      .getDecorators()
      .find((d) => isSecurity(d) && this._nameOf(file, d.getName()) === 'Resource')
      ?.getArguments()[0];
    const resource = stringOf(this._constValue(resourceNode));
    const read = (decorators: readonly Decorator[], member?: string): ManifestCheck[] =>
      decorators.filter(isSecurity).flatMap((d) => {
        const rule = this._nameOf(file, d.getName());
        const check = (kind: string, node: Node): ManifestCheck => {
          const name = stringOf(this._constValue(node));
          return {
            kind,
            name: name ?? '',
            ...(name === undefined ? { unread: node.getText() } : {}),
            rule,
            ...(member === undefined ? {} : { member }),
            ...(kind !== 'permission' ||
            resource === undefined ||
            name?.startsWith('this:') === true
              ? {}
              : { resource }),
          };
        };
        const kind = CHECK_KINDS[rule];
        if (kind !== undefined) {
          return d.getArguments().map((a) => check(kind, a));
        }
        if (!FIELD_CHECK.test(rule)) {
          return [];
        }
        const [options] = d.getArguments();
        return ['permission', 'role', 'group'].flatMap((k) => {
          const names = this._constValue(propOf(options, k));
          return Node.isArrayLiteralExpression(names)
            ? names.getElements().map((n) => check(k, n))
            : names === undefined
              ? []
              : [check(k, names)];
        });
      });
    return [
      ...read(cls.getDecorators()),
      ...cls.getMethods().flatMap((m) => read(m.getDecorators(), m.getName())),
      ...cls.getProperties().flatMap((p) => read(p.getDecorators(), p.getName())),
    ];
  }

  /**
   * The collection a repository names in its constructor: `collection` (and `store`) of the options
   * of `super(Entity, { ... })`, written as texts or as constants of the package.
   */
  private _collectionOf(cls: ClassDeclaration): ManifestEntry['collection'] {
    const call = cls
      .getConstructors()[0]
      ?.getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((c) => c.getExpression().getKind() === SyntaxKind.SuperKeyword);
    const options = call?.getArguments().at(-1);
    const textOf = (key: string): string | undefined =>
      stringOf(this._constValue(propOf(options, key)));
    const name = textOf('collection');
    const store = textOf('store');
    return name === undefined ? undefined : { name, ...(store === undefined ? {} : { store }) };
  }

  /** The section `config.get(...)` of a remote names in a file: a reference when the name is shared. */
  private _sectionOf(file: SourceFile, name: string): string {
    const cls = this._packageClasses.find(file, name);
    return cls !== undefined && this._packageClasses.isShared(cls.getName() ?? '')
      ? this._packageClasses.refOf(cls)
      : name;
  }

  /** The area of a provider: `readonly area = 'x'` on it or on a class it extends in the package. */
  private _areaOf(cls: ClassDeclaration | undefined, depth = 0): string | undefined {
    if (cls === undefined || depth > 5) {
      return undefined;
    }
    const own = stringOf(cls.getProperty('area')?.getInitializer());
    if (own !== undefined) {
      return own;
    }
    const parent = cls.getExtends()?.getExpression().getText();
    return parent === undefined
      ? undefined
      : this._areaOf(this._packageClasses.find(cls.getSourceFile(), parent), depth + 1);
  }

  /**
   * The model of an entity from the decorators of its fields, also those of the classes it
   * extends in the package (`@Search`, `@Filterable`, `@Sortable`, `@InEvent`, the history marks, `@InLookup`, `@Relation` with
   * `@Unique`, `@Inverse`, `@Enum`) and the options of `@Entity` (`isolation`, `lookup`). The routes and the FQNs of the
   * targets are added once every class is read (`_linkModels`).
   */
  private _model(cls: ClassDeclaration, options: Node | undefined): ManifestModel {
    const properties = this._propertiesOf(cls);
    const search = { high: [] as string[], middle: [] as string[] };
    const filterable: string[] = [];
    const sortable: string[] = [];
    const inEvent: string[] = [];
    const history: Record<string, NonNullable<ManifestModel['history']>[string]> = {};
    const ref: string[] = [];
    const relations: ManifestRelation[] = [];
    const enums: ManifestEnumField[] = [];
    const lookupFields: Record<string, string> = {};
    for (const [name, p] of properties) {
      const relation = p.getDecorator('Relation');
      const enumField = p.getDecorator('Enum');
      const flag = (d: Decorator | undefined, key: string): boolean =>
        propOf(d?.getArguments()[1], key)?.getText() === 'true';
      const stored = this._relationOf(p);
      if (stored !== undefined) {
        relations.push({ field: name, ...stored });
      }
      const inverse = p.getDecorator('Inverse');
      if (inverse !== undefined) {
        relations.push(this._inverseOf(cls, name, inverse));
      }
      if (enumField !== undefined) {
        const keys = enumField.getArguments()[0]?.getText() ?? '';
        enums.push({
          field: name,
          literal: /^\w+Items$/.test(keys) ? keys.replace(/Items$/, '') : keys,
          isMany: flag(enumField, 'isMany'),
        });
      }
      if (flag(relation, 'inRef') || flag(enumField, 'inRef')) {
        ref.push(name);
      }
      const level = stringOf(p.getDecorator('Search')?.getArguments()[0]);
      if (level === 'high' || level === 'middle') {
        search[level].push(relation === undefined ? name : `${name}.name`);
      }
      if (p.getDecorator('Filterable') !== undefined) {
        filterable.push(name);
      }
      if (p.getDecorator('Sortable') !== undefined) {
        sortable.push(name);
      }
      if (p.getDecorator('InEvent') !== undefined) {
        inEvent.push(name);
      }
      const kept = p.getDecorator('KeepHistory');
      if (p.getDecorator('MaskHistory') !== undefined) {
        history[name] = { mode: 'masked' };
      } else if (kept !== undefined) {
        const reason = stringOf(propOf(kept.getArguments()[0], 'reason'));
        history[name] = { mode: 'kept', ...(reason === undefined ? {} : { reason }) };
      } else if (
        p.getDecorator('IgnoreHistory') !== undefined ||
        p.getDecorator('Secret') !== undefined
      ) {
        history[name] = { mode: 'never' };
      }
      const lookupKey = stringOf(p.getDecorator('InLookup')?.getArguments()[0]);
      if (lookupKey !== undefined) {
        lookupFields[lookupKey] = name;
      }
    }
    const computed = propOf(options, 'lookup');
    const computedKeys =
      computed !== undefined && Node.isObjectLiteralExpression(computed)
        ? computed
            .getProperties()
            .flatMap((c) =>
              Node.isPropertyAssignment(c) ||
              Node.isMethodDeclaration(c) ||
              Node.isShorthandPropertyAssignment(c)
                ? [c.getName()]
                : [],
            )
        : [];
    // Without a name of its own the lookup takes the `name` field (`EntityMeta._lookup`).
    if (
      lookupFields['name'] === undefined &&
      !computedKeys.includes('name') &&
      (properties.get('name')?.getDecorators().length ?? 0) > 0
    ) {
      lookupFields['name'] = 'name';
    }
    const lookup: Record<string, string | null> = { ...lookupFields };
    for (const key of computedKeys) {
      lookup[key] = null;
    }
    return {
      isolation: stringsOf(propOf(options, 'isolation')) ?? [],
      lookup,
      ref,
      relations,
      enums,
      search,
      filterable,
      sortable,
      ...(inEvent.length === 0 ? {} : { inEvent }),
      ...(Object.keys(history).length === 0 ? {} : { history }),
    };
  }

  /** The properties of a class and of the classes it extends in the package, the nearest last. */
  private _propertiesOf(cls: ClassDeclaration): Map<string, PropertyDeclaration> {
    const chain: ClassDeclaration[] = [];
    for (
      let at: ClassDeclaration | undefined = cls;
      at !== undefined && chain.length <= 5;
      at = this._parentOf(at)
    ) {
      chain.unshift(at);
    }
    const properties = new Map<string, PropertyDeclaration>();
    for (const c of chain) {
      for (const p of c.getProperties()) {
        properties.set(p.getName(), p);
      }
    }
    return properties;
  }

  /**
   * The stored relation of a field (`@Relation`), with its kind and role derived as
   * `EntityMeta` of `@leyyo/entity` derives them: `isMany: true` is `many-to-many`, else a
   * `@Unique` of the field without `with` (or with an empty one) is `one-to-one`, else
   * `many-to-one`; `role` is `parent` only when written so, `peer` otherwise. Options that are no
   * literals cannot be read: a `with` that is no array literal counts as given.
   */
  private _relationOf(p: PropertyDeclaration): Omit<ManifestRelation, 'field'> | undefined {
    const relation = p.getDecorator('Relation');
    if (relation === undefined) {
      return undefined;
    }
    const [target, options] = relation.getArguments();
    const body = target !== undefined && Node.isArrowFunction(target) ? target.getBody() : target;
    const isMany = propOf(options, 'isMany')?.getText() === 'true';
    const unique = p.getDecorator('Unique');
    let isOne = false;
    if (unique !== undefined) {
      let given = propOf(unique.getArguments()[0], 'with');
      while (
        given !== undefined &&
        (Node.isAsExpression(given) || Node.isSatisfiesExpression(given))
      ) {
        given = given.getExpression();
      }
      isOne =
        given === undefined ||
        (Node.isArrayLiteralExpression(given) && given.getElements().length === 0);
    }
    return {
      target: this._ref(body) ?? '',
      isMany,
      kind: isMany ? 'many-to-many' : isOne ? 'one-to-one' : 'many-to-one',
      role: stringOf(propOf(options, 'role')) === 'parent' ? 'parent' : 'peer',
    };
  }

  /**
   * The side of a relation that is not stored (`@Inverse(() => Order, 'company')`): its kind and
   * role mirror the relation it names (`one-to-many` for a `many-to-one`), read from the target
   * class in the package; both are missing when that class or field is not there, or the field is
   * no relation back to `cls` (the start of `@leyyo/entity` refuses such an inverse).
   */
  private _inverseOf(cls: ClassDeclaration, field: string, inverse: Decorator): ManifestRelation {
    const [target, name] = inverse.getArguments();
    const body = target !== undefined && Node.isArrowFunction(target) ? target.getBody() : target;
    const targetName = this._ref(body) ?? '';
    const inverseOf = stringOf(name) ?? '';
    // Only a class of the package can be read for the relation this side mirrors.
    const targetClass =
      manifestRef.parse(targetName).kind === 'local'
        ? this._packageClasses.named(targetName)
        : undefined;
    const property =
      targetClass === undefined ? undefined : this._propertiesOf(targetClass).get(inverseOf);
    const mirrored = property === undefined ? undefined : this._relationOf(property);
    if (mirrored?.kind === undefined || mirrored.target !== this._packageClasses.refOf(cls)) {
      return { field, target: targetName, isMany: false, inverseOf };
    }
    const kind = mirrored.kind === 'many-to-one' ? 'one-to-many' : mirrored.kind;
    return {
      field,
      target: targetName,
      isMany: kind !== 'one-to-one',
      kind,
      ...(mirrored.role === undefined ? {} : { role: mirrored.role }),
      inverseOf,
    };
  }

  /**
   * The contract a class names after `extends`: the argument of `remoteContract.of(...)` when it
   * is written so, as a reference (`_ref`), else `parent`, what the class extends.
   */
  private _contractName(cls: ClassDeclaration, parent: string): string {
    const expression = cls.getExtends()?.getExpression();
    const base = baseClass.expressionOf(cls);
    return base === undefined || base === expression ? parent : (this._ref(base) ?? parent);
  }

  /** The class a class extends, when the package defines it. */
  private _parentOf(cls: ClassDeclaration): ClassDeclaration | undefined {
    const parent = baseClass.expressionOf(cls);
    return parent !== undefined && Node.isIdentifier(parent)
      ? this._packageClasses.find(cls.getSourceFile(), parent.getText())
      : undefined;
  }

  /**
   * Adds to every entity model its standard routes (`@HttpApi(path) class X extends
   * EntityApi(Entity)`, served by `extends EntityController(X, Entity)`) and the FQNs of the
   * targets of its relations, from the other entries of the package.
   */
  private _linkModels(entries: readonly ManifestEntry[]): ManifestEntry[] {
    /** How the package refers to an entry. */
    const refOf = (e: ManifestEntry): string =>
      this._packageClasses.isShared(e.name) ? manifestRef.ofFile(e.file, e.name) : e.name;
    /** Whether an entry extends the call `callee(...)` with these entries. */
    const isCall = (c: ManifestEntry, callee: string, args: readonly ManifestEntry[]): boolean => {
      const given = this._calledWith.get(`${c.file}#${c.name}`) ?? [];
      return (
        manifestRef.callOf(c.parent)?.callee === callee &&
        given.length === args.length &&
        given.every((a, index) => a === refOf(args[index] ?? c))
      );
    };
    return entries.map((e) => {
      if (e.model === undefined) {
        return e;
      }
      const contract = entries.find((c) => c.kind === 'contract' && isCall(c, 'EntityApi', [e]));
      const controller =
        contract === undefined
          ? undefined
          : entries.find(
              (c) => c.kind === 'controller' && isCall(c, 'EntityController', [contract, e]),
            );
      const model: ManifestModel = {
        ...e.model,
        ...(contract === undefined
          ? {}
          : {
              crud: {
                contract: refOf(contract),
                path: contract.path ?? '',
                ...(controller === undefined ? {} : { controller: refOf(controller) }),
              },
            }),
      };
      return { ...e, model };
    });
  }

  /**
   * The `wsLive(...)` calls of a file, wherever they stand (`.ws({ plugs: [wsLive(...)] })`):
   * `wsLive` of `@leyyo/websocket-live`, under any local name, or one not imported.
   */
  private _lives(file: SourceFile): void {
    for (const call of fileIndex.nodes(file, SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      if (!Node.isIdentifier(callee) || this._nameOf(file, callee.getText()) !== 'wsLive') {
        continue;
      }
      const from = this._importsOf(file).get(callee.getText())?.from;
      if (from !== undefined && !from.startsWith('.') && from !== LIVE_PACKAGE) {
        continue;
      }
      this._entries.push({
        ...this._base(file, call, 'wsLive', 'ws-live', false),
        live: this._live(call.getArguments()[0]),
      });
    }
  }

  /**
   * The areas of the hub: an object literal given to `hub.area(...)`, held by a variable typed
   * `HubArea` or returned by what answers a `HubArea`.
   */
  private _hubAreas(file: SourceFile): void {
    if (!file.getFullText().includes('hub')) {
      return;
    }
    for (const object of fileIndex.nodes(file, SyntaxKind.ObjectLiteralExpression)) {
      const parent = object.getParent();
      const isGiven =
        Node.isCallExpression(parent) &&
        parent.getArguments()[0] === object &&
        parent.getExpression().getText() === 'hub.area' &&
        this._isOfCore(file, 'hub');
      const typed = Node.isReturnStatement(parent)
        ? parent.getFirstAncestor(
            (n) =>
              Node.isMethodDeclaration(n) ||
              Node.isFunctionDeclaration(n) ||
              Node.isArrowFunction(n) ||
              Node.isFunctionExpression(n) ||
              Node.isGetAccessorDeclaration(n),
          )
        : Node.isVariableDeclaration(parent)
          ? parent
          : undefined;
      const type =
        typed !== undefined && Node.isReturnTyped(typed)
          ? typed.getReturnTypeNode()
          : Node.isVariableDeclaration(typed)
            ? typed.getTypeNode()
            : undefined;
      if (!isGiven && !(type?.getText() === 'HubArea' && this._isOfCore(file, 'HubArea'))) {
        continue;
      }
      const { name, unread } = this._channelName(this._member(object, 'name'));
      const doc = Node.isVariableDeclaration(parent) ? this._doc(parent) : undefined;
      this._entries.push({
        ...this._base(file, object, name === '' ? (unread ?? '') : name, 'hub-area', false),
        ...(doc === undefined ? {} : { doc }),
        hub: {
          ...(unread === undefined ? {} : { unread }),
          channels: this._hubChannels(object, name),
        },
      });
    }
  }

  /** Whether `name` comes from `@leyyo/core`, or from a file of the package when it is the core. */
  private _isOfCore(file: SourceFile, name: string): boolean {
    const from = this._importsOf(file).get(name)?.from;
    return (
      from === CORE_PACKAGE ||
      (from?.startsWith('.') === true && this._packageName() === CORE_PACKAGE)
    );
  }

  private _hubChannels(area: Node, name: string): ManifestHubChannel[] {
    const channels: ManifestHubChannel[] = [];
    if (name !== '' && this._isDeclaring(area)) {
      channels.push({ name: `${name}.declared`, direction: 'upstream' });
    }
    const down = this._member(area, 'channels');
    if (down !== 'absent') {
      const list = down === 'unknown' ? undefined : this._constValue(down);
      if (list === undefined || !Node.isArrayLiteralExpression(list)) {
        const unread = down === 'unknown' ? 'channels' : down.getText();
        channels.push({ name: '', unread, direction: 'downstream' });
      } else {
        for (const element of list.getElements()) {
          const one = this._constValue(element);
          const mode = one === undefined ? 'unknown' : this._member(one, 'mode');
          const modeText = typeof mode === 'string' ? undefined : stringOf(this._constValue(mode));
          channels.push({
            ...(one !== undefined && Node.isObjectLiteralExpression(one)
              ? this._channelName(this._member(one, 'channel'))
              : { name: '', unread: element.getText() }),
            direction: 'downstream',
            ...(modeText === undefined ? {} : { mode: modeText }),
          });
        }
      }
    }
    const resync = this._member(area, 'resync');
    if (resync !== 'absent') {
      const asked = resync === 'unknown' ? undefined : this._constValue(resync);
      channels.push({
        ...(asked === undefined
          ? { name: '', unread: resync === 'unknown' ? 'resync' : resync.getText() }
          : this._channelName(this._member(asked, 'channel'))),
        direction: 'request',
      });
    }
    // Two listeners of one channel (`shared` and `broadcast`) stay two; the same twice is one.
    const seen = new Set<string>();
    return channels.filter((c) => {
      const key = JSON.stringify(c);
      return !seen.has(key) && seen.add(key);
    });
  }

  /** Whether an area declares: it has `declare`, and not one that only answers `undefined`. */
  private _isDeclaring(area: Node): boolean {
    if (!Node.isObjectLiteralExpression(area)) {
      return false;
    }
    const member = area.getProperty('declare');
    if (member === undefined) {
      return false;
    }
    const made = Node.isPropertyAssignment(member) ? member.getInitializer() : member;
    if (!Node.isArrowFunction(made) && !Node.isMethodDeclaration(made)) {
      return true;
    }
    const body = made.getBody();
    if (body === undefined || !Node.isBlock(body)) {
      return body?.getText() !== 'undefined';
    }
    return body
      .getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .some((r) => (r.getExpression()?.getText() ?? 'undefined') !== 'undefined');
  }

  private _channelName(member: Member): Pick<ManifestHubChannel, 'name' | 'unread'> {
    if (typeof member === 'string') {
      return { name: '', unread: '' };
    }
    const text = stringOf(this._constValue(member));
    return text === undefined ? { name: '', unread: member.getText() } : { name: text };
  }

  /**
   * What an area sends beside its declaration: the channels its reports name
   * (`hubSigning.sendReport(transport, 'errors.raised', ...)`), given to the area of the package with their first part.
   */
  private _hubReports(): void {
    for (const file of this._project.getSourceFiles()) {
      if (!file.getFullText().includes('hubSigning')) {
        continue;
      }
      for (const call of fileIndex.nodes(file, SyntaxKind.CallExpression)) {
        const at = REPORT_CALLS.get(call.getExpression().getText());
        if (at === undefined || !this._isOfCore(file, 'hubSigning')) {
          continue;
        }
        const name = stringOf(this._constValue(call.getArguments()[at]));
        const index = this._entries.findIndex(
          (e) => e.kind === 'hub-area' && e.name === name?.split('.')[0],
        );
        const area = this._entries[index];
        if (
          name === undefined ||
          area?.hub === undefined ||
          area.hub.channels.some((c) => c.name === name && c.direction === 'upstream')
        ) {
          continue;
        }
        this._entries[index] = {
          ...area,
          hub: { ...area.hub, channels: [...area.hub.channels, { name, direction: 'upstream' }] },
        };
      }
    }
  }

  /** The options of `wsLive(options)` as far as they are literals. */
  private _live(options: Node | undefined): ManifestLive {
    const object = this._literal(options);
    if (object === undefined || !Node.isObjectLiteralExpression(object)) {
      return {};
    }
    const callsMember = this._member(object, 'calls');
    const callsNode = typeof callsMember === 'string' ? undefined : this._literal(callsMember);
    const calls =
      callsMember === 'absent'
        ? false
        : callsNode?.getKind() === SyntaxKind.TrueKeyword
          ? true
          : callsNode?.getKind() === SyntaxKind.FalseKeyword
            ? false
            : undefined;
    const eventsMember = this._member(object, 'events');
    const events = typeof eventsMember === 'string' ? undefined : this._literal(eventsMember);
    const isEventsAbsent =
      eventsMember === 'absent' || (Node.isIdentifier(events) && events.getText() === 'undefined');
    const base: ManifestLive = calls === undefined ? {} : { calls };
    if (isEventsAbsent) {
      return { ...base, hasEvents: false, topics: [] };
    }
    if (events === undefined || !Node.isObjectLiteralExpression(events)) {
      return base;
    }
    const topicsMember = this._member(events, 'topics');
    const read =
      typeof topicsMember === 'string' ? undefined : this._liveTopics(topicsMember, new Map());
    return {
      ...base,
      hasEvents: true,
      ...(read === undefined ? {} : { topics: [...read.topics.values()] }),
      ...(read?.hasUnknown === true ? { hasUnknownTopics: true as const } : {}),
    };
  }

  /**
   * The topics of `events.topics` into `found` (a later key replaces an earlier one, as in the
   * object); `undefined` when the object itself cannot be read.
   */
  private _liveTopics(
    node: Node,
    found: Map<string, ManifestLiveTopic>,
    depth = 0,
  ): { topics: Map<string, ManifestLiveTopic>; hasUnknown: boolean } | undefined {
    const object = this._literal(node);
    if (depth > 5 || object === undefined || !Node.isObjectLiteralExpression(object)) {
      return undefined;
    }
    let hasUnknown = false;
    for (const property of object.getProperties()) {
      if (Node.isSpreadAssignment(property)) {
        const inner = this._liveTopics(property.getExpression(), found, depth + 1);
        hasUnknown ||= inner === undefined || inner.hasUnknown;
        continue;
      }
      if (!Node.isPropertyAssignment(property) && !Node.isShorthandPropertyAssignment(property)) {
        hasUnknown = true;
        continue;
      }
      const nameNode = property.getNameNode();
      const name = Node.isComputedPropertyName(nameNode)
        ? stringOf(this._literal(nameNode.getExpression()))
        : Node.isStringLiteral(nameNode) || Node.isNoSubstitutionTemplateLiteral(nameNode)
          ? nameNode.getLiteralText()
          : nameNode.getText();
      if (name === undefined) {
        hasUnknown = true;
        continue;
      }
      const value = Node.isPropertyAssignment(property)
        ? property.getInitializer()
        : property.getNameNode();
      found.set(name, this._liveTopic(name, value));
    }
    return { topics: found, hasUnknown };
  }

  /** A topic with its permission and isolation, each when it is written as a literal. */
  private _liveTopic(name: string, node: Node | undefined): ManifestLiveTopic {
    const object = this._literal(node);
    if (object === undefined || !Node.isObjectLiteralExpression(object)) {
      return { name };
    }
    const permissionMember = this._member(object, 'permission');
    const permissionNode =
      typeof permissionMember === 'string' ? undefined : this._literal(permissionMember);
    let permission: ManifestLiveTopic['permission'];
    if (permissionNode !== undefined && Node.isObjectLiteralExpression(permissionNode)) {
      const action = this._member(permissionNode, 'action');
      const resource = this._member(permissionNode, 'resource');
      const actionText = typeof action === 'string' ? undefined : stringOf(this._literal(action));
      const resourceText =
        typeof resource === 'string' ? undefined : stringOf(this._literal(resource));
      if (actionText !== undefined && (resource === 'absent' || resourceText !== undefined)) {
        permission = {
          action: actionText,
          ...(resourceText === undefined ? {} : { resource: resourceText }),
        };
      }
    }
    const isolationMember = this._member(object, 'isolation');
    const isolation =
      isolationMember === 'absent'
        ? []
        : isolationMember === 'unknown'
          ? undefined
          : this._literalStrings(isolationMember);
    return {
      name,
      ...(permission === undefined ? {} : { permission }),
      ...(isolation === undefined ? {} : { isolation }),
    };
  }

  /**
   * A member of an object literal by name. A spread after it (or without it) may set it, so it
   * is `unknown` then; a method or an accessor is `unknown` too.
   */
  private _member(object: Node, name: string): Member {
    if (!Node.isObjectLiteralExpression(object)) {
      return 'unknown';
    }
    const properties = object.getProperties();
    const lastSpread = properties.findLastIndex((p) => Node.isSpreadAssignment(p));
    const index = properties.findLastIndex(
      (p) =>
        (Node.isPropertyAssignment(p) ||
          Node.isShorthandPropertyAssignment(p) ||
          Node.isMethodDeclaration(p) ||
          Node.isGetAccessorDeclaration(p)) &&
        p.getName().replace(/^['"`]|['"`]$/g, '') === name,
    );
    if (index < lastSpread) {
      return 'unknown';
    }
    const property = properties[index];
    if (property === undefined) {
      return 'absent';
    }
    if (Node.isPropertyAssignment(property)) {
      return property.getInitializer() ?? 'unknown';
    }
    return Node.isShorthandPropertyAssignment(property) ? property.getNameNode() : 'unknown';
  }

  /**
   * The literal a node stands for: itself without `as`, `satisfies` and parentheses, or the
   * initializer of the `const` an identifier names (in its file, else exported by another file of
   * the package). `undefined` for a `let`, a parameter or a name not found.
   */
  private _literal(node: Node | undefined, depth = 0): Node | undefined {
    let at = node;
    while (
      at !== undefined &&
      (Node.isAsExpression(at) ||
        Node.isSatisfiesExpression(at) ||
        Node.isParenthesizedExpression(at))
    ) {
      at = at.getExpression();
    }
    if (at === undefined || !Node.isIdentifier(at) || at.getText() === 'undefined') {
      return at;
    }
    if (depth > 5) {
      return undefined;
    }
    const name = at.getText();
    const declaration =
      at.getSourceFile().getVariableDeclaration(name) ??
      this._project
        .getSourceFiles()
        .map((f) => f.getVariableDeclaration(name))
        .find((d) => d !== undefined && exportedNode.is(d));
    if (
      declaration?.getVariableStatement()?.getDeclarationKind() !== VariableDeclarationKind.Const
    ) {
      return undefined;
    }
    return this._literal(declaration.getInitializer(), depth + 1);
  }

  /**
   * The strings of an array that holds only string literals (also through `const` names and
   * spreads of them); `undefined` when any element is something else.
   */
  private _literalStrings(node: Node | undefined, depth = 0): string[] | undefined {
    const array = this._literal(node);
    if (depth > 5 || array === undefined || !Node.isArrayLiteralExpression(array)) {
      return undefined;
    }
    const values: string[] = [];
    for (const element of array.getElements()) {
      if (Node.isSpreadElement(element)) {
        const spread = this._literalStrings(element.getExpression(), depth + 1);
        if (spread === undefined) {
          return undefined;
        }
        values.push(...spread);
        continue;
      }
      const text = stringOf(this._literal(element));
      if (text === undefined) {
        return undefined;
      }
      values.push(text);
    }
    return values;
  }

  /**
   * The strings of a list: an array literal with its spreads, or the identifier of one, also of
   * another package. `undefined` when any of them cannot be read, so a list is never told short.
   */
  private _valuesOf(node: Node | undefined, depth = 0): string[] | undefined {
    let at = node;
    while (
      Node.isAsExpression(at) ||
      Node.isSatisfiesExpression(at) ||
      Node.isParenthesizedExpression(at)
    ) {
      at = at.getExpression();
    }
    if (at === undefined || depth > 5) {
      return undefined;
    }
    if (Node.isArrayLiteralExpression(at)) {
      const parts = at.getElements().map((e) => {
        if (Node.isSpreadElement(e)) {
          return this._valuesOf(e.getExpression(), depth + 1);
        }
        const text = stringOf(e);
        return text === undefined ? undefined : [text];
      });
      return parts.every((p) => p !== undefined) ? parts.flat() : undefined;
    }
    // `defineLiteral(ITEMS, ...)` answers its list.
    if (Node.isCallExpression(at) && at.getExpression().getText() === 'defineLiteral') {
      return this._valuesOf(at.getArguments()[0], depth + 1);
    }
    if (!Node.isIdentifier(at)) {
      return undefined;
    }
    const file = at.getSourceFile();
    const local = file.getVariableDeclaration(at.getText());
    if (local !== undefined) {
      return this._valuesOf(local.getInitializer(), depth + 1);
    }
    const imported = this._importsOf(file).get(at.getText());
    const source = this._packageOf(imported?.from);
    if (imported !== undefined && source !== undefined) {
      return source instanceof Extractor
        ? source._exportedValues(imported.name, depth + 1)
        : this._declaredValues(imported);
    }
    return this._exportedValues(imported?.name ?? at.getText(), depth + 1);
  }

  /** The strings of the list that a file of this package exports as `name`. */
  private _exportedValues(name: string, depth: number): string[] | undefined {
    const declaration = this._project
      .getSourceFiles()
      .map((f) => f.getVariableDeclaration(name))
      .find((d) => d !== undefined && exportedNode.is(d));
    return this._valuesOf(declaration?.getInitializer(), depth);
  }

  /** The values of the enum `name` of `file`, also of one another package exports. */
  private _enumValues(file: SourceFile, name: string): string[] | undefined {
    const imported = this._importsOf(file).get(name);
    const source = this._packageOf(imported?.from);
    if (imported !== undefined && source !== undefined) {
      return source instanceof Extractor
        ? source._ownEnumValues(imported.name)
        : this._declaredValues(imported);
    }
    return this._ownEnumValues(imported?.name ?? name);
  }

  private _ownEnumValues(name: string): string[] | undefined {
    for (const file of this._project.getSourceFiles()) {
      const found = file.getEnum(name);
      if (found !== undefined) {
        const values = found.getMembers().map((m) => m.getValue());
        return values.every((v) => typeof v === 'string') ? values : undefined;
      }
    }
    return undefined;
  }

  /**
   * The package a module names: a reader of its sources when it is linked (a package of the same
   * monorepo, which may not be built yet), `'installed'` when only its declaration files are
   * there; `undefined` for a file of this package or a package that is not found.
   */
  private _packageOf(module: string | undefined): Extractor | 'installed' | undefined {
    if (module === undefined || module.startsWith('.')) {
      return undefined;
    }
    const pkg = manifestRef.packageOf(module);
    if (!this._packages.has(pkg)) {
      const dir = linkedDir(this._dir, pkg);
      const isLinked = dir !== undefined && !dir.split(path.sep).includes('node_modules');
      this._packages.set(
        pkg,
        dir === undefined
          ? undefined
          : isLinked && fs.existsSync(path.join(dir, 'src'))
            ? new Extractor(dir, undefined, true)
            : 'installed',
      );
    }
    return this._packages.get(pkg);
  }

  /** The values of a list or an enum from the declaration files of an installed package. */
  private _declaredValues({ from, name }: ImportedName): string[] | undefined {
    const file = declaredNames.packageFile(this._project, from);
    return file === undefined
      ? undefined
      : declaredNames
          .exported(file, name)
          .map((d) => declaredValues.of(d))
          .find((v) => v !== undefined);
  }

  /** The top-level definitions of a file: `export const X = defineY(...)` and `defineY(...);`. */
  private _calls(file: SourceFile): void {
    const factories = new Map<string, { name: string; isExported: boolean }>();
    for (const statement of file.getVariableStatements()) {
      for (const declaration of statement.getDeclarations()) {
        const init = declaration.getInitializer();
        const owner = /^(\w+)\.factory\(/.exec(init?.getText() ?? '')?.[1];
        if (owner !== undefined) {
          factories.set(owner, {
            name: declaration.getName(),
            isExported: statement.hasExportKeyword(),
          });
          if (init !== undefined) {
            this._composites(file, init, declaration.getName());
          }
        }
      }
    }
    for (const statement of file.getStatements()) {
      if (Node.isVariableStatement(statement)) {
        for (const declaration of statement.getDeclarations()) {
          const init = declaration.getInitializer();
          if (init !== undefined && Node.isCallExpression(init)) {
            const factory = factories.get(declaration.getName());
            this._call(
              file,
              init,
              factory?.name ?? declaration.getName(),
              factory?.isExported ?? statement.hasExportKeyword(),
              declaration.getName(),
            );
          }
        }
      } else if (Node.isExpressionStatement(statement)) {
        const expression = statement.getExpression();
        if (Node.isCallExpression(expression)) {
          this._call(file, expression, undefined, false, undefined);
        }
      }
    }
  }

  /**
   * Notes the decorators a factory (`def.factory((options) => ...)`) calls in its body that make a
   * handler or type its I/O, imported from a package: `Post(path)`, `Input('unknown')`.
   */
  private _composites(file: SourceFile, init: Node, name: string): void {
    const imports = this._importsOf(file);
    const applied = new Set<string>();
    for (const call of init.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      const called = Node.isIdentifier(callee) ? callee.getText() : undefined;
      const imported = called === undefined ? undefined : imports.get(called);
      if (
        called !== undefined &&
        imported !== undefined &&
        !imported.from.startsWith('.') &&
        COMPOSABLE.has(imported.name)
      ) {
        applied.add(imported.name);
      }
    }
    if ([...applied].some((d) => VERBS[d] !== undefined || HANDLER_KINDS[d] !== undefined)) {
      this._applied.set(name, [...applied].sort());
    }
  }

  private _call(
    file: SourceFile,
    call: CallExpression,
    name: string | undefined,
    isExported: boolean,
    defVar: string | undefined,
  ): void {
    const callee = call.getExpression().getText();
    // `builtin('fqn', () => registry.define(...))` defines once per process: read the inner call.
    if (callee === 'builtin') {
      const create = call.getArguments()[1];
      const body =
        create !== undefined && Node.isArrowFunction(create) ? create.getBody() : undefined;
      if (body !== undefined && Node.isCallExpression(body)) {
        this._call(file, body, name, isExported, defVar);
      }
      return;
    }
    // `routeDef.alias({ fqn, ... })`: a decorator with the targets and repeat of its original.
    const aliasOf = /^(\w+)\.alias$/.exec(callee)?.[1];
    if (aliasOf !== undefined && name !== undefined) {
      const spec = call.getArguments()[0];
      const targets = stringsOf(propOf(spec, 'targets'));
      const repeat = stringOf(propOf(spec, 'repeat'));
      this._aliases.set(name, aliasOf);
      this._entries.push({
        ...this._base(file, call, name, 'decorator', isExported),
        fqn: this._fqn(propOf(spec, 'fqn'), name),
        ...(defVar === undefined ? {} : { defVar }),
        ...(targets === undefined ? {} : { targets }),
        ...(repeat === undefined ? {} : { repeat }),
      });
      return;
    }
    const conflictOwner =
      /^(\w+)\.conflicts$/.exec(callee)?.[1] ??
      /^registry\.get\((\w+)\)\.conflicts$/.exec(callee)?.[1];
    if (conflictOwner !== undefined) {
      const others = call
        .getArguments()
        .filter((a) => !Node.isSpreadElement(a))
        .map((a) => stringOf(a) ?? a.getText());
      this._conflicts.set(conflictOwner, [
        ...(this._conflicts.get(conflictOwner) ?? []),
        ...others,
      ]);
      return;
    }
    // `export const X = forkConfig(Fields, FQN, { prefix, fallback })` of `@leyyo/core`: a config
    // section of its own over the fields of another class (cli-459).
    if (
      callee === 'forkConfig' &&
      name !== undefined &&
      this._importsOf(file).get(callee)?.from === CORE_PACKAGE
    ) {
      const [fields, fqnArg, options] = call.getArguments();
      const base =
        fields !== undefined && Node.isIdentifier(fields)
          ? declaredNames.of(fields).find((d) => Node.isClassDeclaration(d))
          : undefined;
      const prefix = stringOf(propOf(options, 'prefix'));
      this._entries.push({
        ...this._base(file, call, name, 'config', isExported),
        fqn: this._fqn(fqnArg, name),
        ...(fields === undefined ? {} : { parent: this._ref(fields) ?? fields.getText() }),
        ...(prefix === undefined ? {} : { prefix }),
        ...sectionPathOf(options),
        ...sectionReadOf(options),
        isFork: true,
        fields:
          base !== undefined && Node.isClassDeclaration(base) ? this._fields(base, prefix) : [],
      });
      return;
    }
    const args = call.getArguments();
    const [first, second] = args;
    const add = (kind: string, entryName: string, rest: Partial<ManifestEntry>): void => {
      this._entries.push({ ...this._base(file, call, entryName, kind, isExported), ...rest });
    };
    const specKind = SPEC_DEFINERS[callee];
    if (specKind !== undefined && (callee === 'defineValidator' || callee === 'definePipe')) {
      const written = propOf(first, 'fqn');
      // Written as a text or as `FQN.of('ToEmail')`.
      const fqn = written === undefined ? undefined : this._fqn(written, name ?? '');
      if (fqn !== undefined) {
        this._addRelations(fqn, first);
      }
    }
    if (callee === 'ruleRelations.cover' || callee === 'ruleRelations.equate') {
      const rule = first === undefined ? undefined : this._fqn(first, '');
      if (rule !== undefined && callee === 'ruleRelations.cover') {
        this._ruleRelations.push({ kind: 'cover', rule, ...coverOf(second) });
      } else if (rule !== undefined && stringOf(second) !== undefined) {
        this._ruleRelations.push({ kind: 'equate', rule, other: stringOf(second) ?? '' });
      }
      return;
    }
    if (specKind !== undefined && name !== undefined) {
      const message = stringOf(propOf(first, 'message'));
      const mode = stringOf(propOf(first, 'mode'));
      const modes = constStringsOf(propOf(first, 'modes'));
      const targets = stringsOf(propOf(first, 'targets')) ?? DEFAULT_TARGETS[callee];
      const contexts = stringsOf(propOf(first, 'contexts'));
      const repeat = stringOf(propOf(first, 'repeat'));
      const required = propOf(first, 'requiresClass');
      const requiresClass =
        required !== undefined && Node.isArrayLiteralExpression(required)
          ? required.getElements().map((e) => e.getText())
          : undefined;
      const stereotype =
        stringOf(propOf(first, 'stereotype')) ?? (callee === 'defineHost' ? 'host' : undefined);
      add(specKind, name, {
        ...(callee === 'defineEndpoint' ? { endpoint: true as const } : {}),
        ...(specKind === 'decorator' && stereotype !== undefined ? { stereotype } : {}),
        ...(defVar === undefined ? {} : { defVar }),
        ...(requiresClass === undefined ? {} : { requiresClass }),
        fqn: this._fqn(propOf(first, 'fqn'), name),
        ...(message === undefined
          ? {}
          : { message, params: [...message.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] ?? '') }),
        ...(mode === undefined ? {} : { mode }),
        ...(modes === undefined ? {} : { modes }),
        ...(targets === undefined ? {} : { targets }),
        ...(contexts === undefined ? {} : { contexts }),
        ...(repeat === undefined ? {} : { repeat }),
        ...(specKind === 'interceptor' &&
        /answers-result|ANSWERS_RESULT_TAG/.test(propOf(first, 'tags')?.getText() ?? '')
          ? { answersResult: true as const }
          : {}),
      });
      return;
    }
    switch (callee) {
      case 'defineLiteral': {
        const list = first?.getText() ?? '';
        const typeName = list
          .replace(/Items$/, '')
          .replace(/^\[\.\.\.(\w+)\]$/, '$1')
          .replace(/Items$/, '');
        const values = this._valuesOf(first);
        const fqn = this._fqn(second, typeName);
        this._valuesDeprecated(file, fqn ?? typeName, call.getArguments()[2]);
        add('literal', typeName, {
          fqn,
          isExported: true,
          ...(values === undefined ? {} : { values }),
        });
        break;
      }
      case 'defineEnum': {
        const target = first?.getText() ?? '';
        const values = this._enumValues(file, target);
        const fqn = this._fqn(second, target);
        this._valuesDeprecated(file, fqn ?? target, call.getArguments()[2]);
        add('enum', target, {
          fqn,
          isExported: true,
          ...(values === undefined ? {} : { values }),
        });
        break;
      }
      case 'defineType': {
        const spec =
          first !== undefined && Node.isIdentifier(first)
            ? file.getVariableDeclaration(first.getText())?.getInitializer()
            : first;
        const fqn = this._fqn(propOf(spec, 'name'), '');
        const typeName =
          first !== undefined && Node.isIdentifier(first)
            ? first.getText()
            : (fqn?.split('.').at(-1) ?? 'type');
        add('type', typeName, { fqn, isExported: true });
        break;
      }
      case 'defineRule':
      case 'defineUnit':
      case 'defineAslRules':
        if (name !== undefined) {
          const kind = callee === 'defineRule' ? 'rule' : callee === 'defineUnit' ? 'unit' : 'asl';
          const fqn = this._fqn(first, name);
          const fields =
            callee === 'defineAslRules' &&
            second !== undefined &&
            Node.isObjectLiteralExpression(second)
              ? second
                  .getProperties()
                  .flatMap((p) =>
                    Node.isPropertyAssignment(p)
                      ? [aslFieldOf(p, fqn ?? name, (type) => this._written(type))]
                      : [],
                  )
              : undefined;
          add(kind, name, {
            fqn,
            ...(fields === undefined ? {} : { fields }),
          });
        }
        break;
      case 'defineView':
      case 'defineGroup':
        if (name !== undefined) {
          const rest = first?.getText() === 'true' ? args.slice(1) : args;
          const [fqnArg, ...keys] = rest;
          add(callee === 'defineView' ? 'view' : 'group', name, {
            fqn: this._fqn(fqnArg, name),
            values: keys.flatMap((k) => (stringOf(k) === undefined ? [] : [stringOf(k) ?? ''])),
          });
        }
        break;
      case 'provider.defineArea': {
        const base = propOf(first, 'base')?.getText() ?? '';
        const area = stringOf(propOf(first, 'area'));
        add('area', base, {
          fqn: undefined,
          isExported: true,
          ...(area === undefined ? {} : { area }),
        });
        break;
      }
      default:
        break;
    }
  }
}

/**
 * The entries with the type of a field given as a class written as the FQN of its entry: of a
 * context field any class of the package (`type: OrderDto`, cli-727), of the other fields one
 * whose name another class has too (`billing/address#Address` until then); a class without an
 * FQN and one of another package stay as they are.
 */
function typesByFqn(
  entries: ManifestEntry[],
  sameNames: readonly ManifestSameName[],
): ManifestEntry[] {
  const shared = new Set(sameNames.filter((s) => s.ref !== s.name).map((s) => s.name));
  const byName = new Map<string, string>();
  const byRef = new Map<string, string>();
  for (const e of entries) {
    if (e.fqn === undefined || e.kind === 'asl') {
      continue;
    }
    const same = sameNames.find((s) => s.name === e.name && s.file === e.file);
    if (same !== undefined && shared.has(e.name)) {
      byRef.set(same.ref, e.fqn);
    }
    if (!shared.has(e.name)) {
      byName.set(e.name, e.fqn);
    }
  }
  if (shared.size === 0 && !entries.some((e) => e.kind === 'asl')) {
    return entries;
  }
  return entries.map((e) =>
    e.fields === undefined
      ? e
      : {
          ...e,
          fields: e.fields.map((f) => {
            const type = f.type ?? '';
            const fqn = byRef.get(type) ?? (e.kind === 'asl' ? byName.get(type) : undefined);
            return fqn === undefined ? f : { ...f, type: fqn };
          }),
        },
  );
}

/**
 * The entries of the linked package in `dir`, read from its sources for the FQNs of what it
 * exports (`dependencyFqns`): its own references are not resolved, so no package is read for it.
 */
function sourceEntries(dir: string): FqnSource {
  const extractor = new Extractor(dir, packageNamespace.of(dir)?.prefix, true);
  return { entries: extractor.run(), sameNames: extractor.sameNames() };
}

/**
 * The manifest of the package in `dir`, read from its `src` without running it: its classes with
 * a role (errors, DTOs, config, contracts, controllers, remotes, services, providers...) and its
 * definitions (literals, enums, types, validators, pipes, decorators, middleware, rules, units,
 * context fields, views, groups, provider areas).
 */
export function readManifest(dir: string): Manifest {
  // Once per `packageReading.share`: a package is a dependency of many of its siblings.
  return packageReading.once(`manifest:${fs.realpathSync(dir)}`, () => scanPackage(dir).manifest);
}

/**
 * The manifest of the package in `dir` (`readManifest`) and the objects it defines
 * (`PackageObjects`), read once: `leyyo build` tells a removed deprecation from one that
 * is no longer deprecated by them (common-230).
 */
export function scanPackage(dir: string): { manifest: Manifest; objects: PackageObjects } {
  const json = packageJson.need(dir) as {
    name?: string;
    version?: string;
  };
  const namespace = packageNamespace.of(dir);
  const fqnPrefix = namespace?.prefix;
  const extractor = new Extractor(dir, fqnPrefix);
  const project = readProject(dir);
  const sameNames = extractor.sameNames();
  const entries = fieldDefaults.hide(typesByFqn(extractor.run(), sameNames));
  const deprecations = extractor.deprecations(entries);
  const tables = migrationTables.of(dir);
  const exports = extractor.exports();
  const manifest: Manifest = {
    version: 1,
    package: { name: json.name ?? path.basename(dir), version: json.version },
    ...(project === undefined ? {} : { project }),
    fqnPrefix,
    ...(namespace === undefined ? {} : { namespace }),
    entries,
    ...(tables.length === 0 ? {} : { tables }),
    classes: extractor.classes(),
    ...(sameNames.length === 0 ? {} : { sameNames }),
    ...(Object.keys(exports).length === 0 ? {} : { exports }),
    usages: extractor.usages(),
    ruleRelations: extractor.ruleRelations(),
    ...(deprecations.length === 0 ? {} : { deprecations }),
  };
  return { manifest, objects: extractor.objects(entries) };
}
