import type ts from 'typescript';
import { FQN_CALLEES } from '@leyyo/cli-manifest/names';
import type { TypeScript } from './types.ts';

/** The class decorators whose first argument names the class; `FQN` there adds the class name. */
const CLASS_NAMERS: ReadonlySet<string> = new Set([
  'Fqn',
  'ErrorDef',
  'Config',
  'Settings',
  'Entity',
]);

/** How an FQN is written: `FQN.of('Name')`, a string (`@Fqn('a.b.Name')`) or the scope (`@Fqn(FQN)`). */
type FqnForm = 'of' | 'string' | 'scope';

/** The name an FQN is given to: a class it decorates, or a definition. */
interface FqnOwner {
  readonly name: string;
  /** Whether it is the class whose decorator gives the FQN (`@Fqn`, `@Config`, `@ErrorDef`). */
  readonly isClass: boolean;
}

/** A place of a file that names an FQN. */
export interface FqnSite {
  readonly form: FqnForm;
  /** The string literal (`of`, `string`) or the identifier `FQN` (`scope`). */
  readonly node: ts.Node;
  /** The text as written: the argument of `FQN.of`, the string; `undefined` for the scope. */
  readonly text: string | undefined;
  /** The full FQN; `undefined` for `FQN.of` and the scope without a prefix. */
  readonly fqn: string | undefined;
  /**
   * The call or property that defines the FQN with it (`@Fqn(...)`, `defineEnum(X, ...)`, an
   * `fqn:` property); `undefined` where the FQN is only used (`ctx.fail(FQN.of('X'))`).
   */
  readonly definer: ts.Node | undefined;
  /** The name it belongs to, when the place says it. */
  readonly owner: FqnOwner | undefined;
}

/** The definers whose FQN is not a definition of its own (`token`, `builtin` wraps another). */
const NOT_DEFINED = new Set(['builtin', 'token']);

/**
 * The FQNs of a source file as `leyyo generate` writes them, over the AST of the language service:
 * `FQN.of('X')` (config, settings, enum, type, rule, unit, error params), `@Fqn(FQN)` on a DTO
 * and the strings of `@Fqn('…')` and the other places an FQN is given (`FQN_CALLEES` of
 * `@leyyo/cli-manifest/names`, the ones `leyyo/prefer-fqn-of` reads, and an `fqn:` property).
 */
export interface FqnSites {
  /** The places of `sourceFile`, their FQNs made with `prefix` (of its namespace file). */
  of(ts: TypeScript, sourceFile: ts.SourceFile, prefix: string | undefined): FqnSite[];
  /**
   * The string literal of `FQN.of('…')` or `@Fqn('…')` the cursor is in, with what it completes:
   * `of` takes a name, `string` a full FQN.
   */
  at(
    ts: TypeScript,
    sourceFile: ts.SourceFile,
    position: number,
  ): { readonly literal: ts.StringLiteralLike; readonly form: 'of' | 'string' } | undefined;
  /**
   * The names an FQN at `node` may end with, the most likely first: the class its decorator
   * belongs to, the definition (`defineEnum(OrderStatus, …)`, `defineLiteral(OrderStatusItems,
   * …)`, `defineAslRules<OrderContext>(…)`, `const reportUnit = defineUnit(…)` → `ReportUnit`),
   * the type a call takes it for (`token<PriceList>(FQN.of(…))` → `PriceList`), then the
   * enclosing class and declaration.
   */
  namesAt(ts: TypeScript, node: ts.Node): string[];
}

class FqnSitesImpl implements FqnSites {
  private readonly _cache = new WeakMap<ts.SourceFile, Map<string, FqnSite[]>>();

  of(ts: TypeScript, sourceFile: ts.SourceFile, prefix: string | undefined): FqnSite[] {
    const byPrefix = this._cache.get(sourceFile) ?? new Map<string, FqnSite[]>();
    this._cache.set(sourceFile, byPrefix);
    const cached = byPrefix.get(prefix ?? '');
    if (cached !== undefined) {
      return cached;
    }
    const sites: FqnSite[] = [];
    const visit = (node: ts.Node): void => {
      const site = this._siteOf(ts, node, prefix);
      if (site !== undefined) {
        sites.push(site);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    byPrefix.set(prefix ?? '', sites);
    return sites;
  }

  at(
    ts: TypeScript,
    sourceFile: ts.SourceFile,
    position: number,
  ): { readonly literal: ts.StringLiteralLike; readonly form: 'of' | 'string' } | undefined {
    let found: ts.Node | undefined;
    const visit = (node: ts.Node): void => {
      if (node.getStart(sourceFile) <= position && position <= node.end) {
        found = node;
        ts.forEachChild(node, visit);
      }
    };
    visit(sourceFile);
    if (found === undefined || !ts.isStringLiteralLike(found)) {
      return undefined;
    }
    const literal: ts.StringLiteralLike = found;
    const isInside =
      position > literal.getStart(sourceFile) &&
      (position < literal.end || (literal as { isUnterminated?: boolean }).isUnterminated === true);
    const call = literal.parent;
    if (!isInside || !ts.isCallExpression(call) || call.arguments[0] !== literal) {
      return undefined;
    }
    if (this._isFqnOf(ts, call)) {
      return { literal, form: 'of' };
    }
    const isFqnDecorator =
      ts.isIdentifier(call.expression) &&
      call.expression.text === 'Fqn' &&
      ts.isDecorator(call.parent);
    return isFqnDecorator ? { literal, form: 'string' } : undefined;
  }

  namesAt(ts: TypeScript, node: ts.Node): string[] {
    const names: string[] = [];
    const add = (name: string | undefined): void => {
      if (name !== undefined && name !== '' && !names.includes(name)) {
        names.push(name);
      }
    };
    add(this._ownerOf(ts, node)?.name);
    add(this._typeArgumentOf(ts, node));
    for (const at of this._chainOf(ts, node)) {
      if (ts.isClassLike(at)) {
        add(at.name?.text);
      } else if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name)) {
        add(this._pascalOf(at.name.text));
      } else if (
        (ts.isFunctionDeclaration(at) || ts.isInterfaceDeclaration(at)) &&
        at.name !== undefined
      ) {
        add(this._pascalOf(at.name.text));
      }
    }
    return names;
  }

  /**
   * The type a call takes `FQN.of(…)` for: `PriceList` of `token<PriceList>(FQN.of(''))`, the
   * first type argument of the call the `FQN.of` is an argument of, when it names a type.
   */
  private _typeArgumentOf(ts: TypeScript, node: ts.Node): string | undefined {
    const of = node.parent;
    const call = of.parent;
    if (
      !ts.isCallExpression(of) ||
      !this._isFqnOf(ts, of) ||
      !ts.isCallExpression(call) ||
      !call.arguments.some((a) => a === of)
    ) {
      return undefined;
    }
    const [type] = call.typeArguments ?? [];
    if (type === undefined || !ts.isTypeReferenceNode(type)) {
      return undefined;
    }
    const name = type.typeName;
    return ts.isIdentifier(name) ? name.text : name.right.text;
  }

  /** The site `node` is, if it is one. */
  private _siteOf(ts: TypeScript, node: ts.Node, prefix: string | undefined): FqnSite | undefined {
    if (ts.isCallExpression(node) && this._isFqnOf(ts, node)) {
      const [arg] = node.arguments;
      if (arg === undefined || !ts.isStringLiteralLike(arg)) {
        return undefined;
      }
      return {
        form: 'of',
        node: arg,
        text: arg.text,
        fqn: prefix === undefined ? undefined : `${prefix}.${arg.text}`,
        definer: this._definerOf(ts, node),
        owner: this._ownerOf(ts, node),
      };
    }
    if (ts.isStringLiteralLike(node)) {
      const definer = this._definerOf(ts, node);
      return definer === undefined
        ? undefined
        : {
            form: 'string',
            node,
            text: node.text,
            fqn: node.text,
            definer,
            owner: this._ownerOf(ts, node),
          };
    }
    if (ts.isIdentifier(node) && node.text === 'FQN' && this._isFqnScope(ts, node)) {
      const owner = this._ownerOf(ts, node);
      return {
        form: 'scope',
        node,
        text: undefined,
        fqn: prefix === undefined || owner === undefined ? undefined : `${prefix}.${owner.name}`,
        definer: this._definerOf(ts, node),
        owner,
      };
    }
    return undefined;
  }

  /** Whether `call` is `FQN.of(...)`. */
  private _isFqnOf(ts: TypeScript, call: ts.CallExpression): boolean {
    const callee = call.expression;
    return (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === 'FQN' &&
      callee.name.text === 'of'
    );
  }

  /**
   * Whether `FQN` is the first argument of a class decorator that adds the class name:
   * `@Fqn(FQN)`, `@ErrorDef(FQN, ...)`, `@Config(FQN, ...)`, `@Settings(FQN)`, `@Entity(FQN, ...)`.
   */
  private _isFqnScope(ts: TypeScript, node: ts.Identifier): boolean {
    const call = node.parent;
    return (
      ts.isCallExpression(call) &&
      call.arguments[0] === node &&
      ts.isIdentifier(call.expression) &&
      CLASS_NAMERS.has(call.expression.text) &&
      ts.isDecorator(call.parent)
    );
  }

  /**
   * The definition `value` gives an FQN to: the call of a definer it is an argument of, or the
   * call an `fqn:` property of it belongs to; `undefined` where an FQN is only used.
   */
  private _definerOf(ts: TypeScript, value: ts.Node): ts.Node | undefined {
    const parent = value.parent;
    if (
      ts.isCallExpression(parent) &&
      parent.arguments.some((a) => a === value) &&
      ts.isIdentifier(parent.expression) &&
      FQN_CALLEES.has(parent.expression.text) &&
      !NOT_DEFINED.has(parent.expression.text)
    ) {
      return parent;
    }
    const isFqnProperty =
      ts.isPropertyAssignment(parent) &&
      parent.initializer === value &&
      (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name)) &&
      parent.name.text === 'fqn';
    if (!isFqnProperty) {
      return undefined;
    }
    // Only the options of a call define (`defineValidator({ fqn })`, `@ErrorDef({ fqn })`); an
    // object deeper inside (`[{ fqn: 'x.Secret' }]` handed to a function) only refers to one.
    const call = parent.parent.parent;
    if (
      !ts.isObjectLiteralExpression(parent.parent) ||
      !ts.isCallExpression(call) ||
      !call.arguments.some((a) => a === parent.parent)
    ) {
      return undefined;
    }
    return ts.isIdentifier(call.expression) && NOT_DEFINED.has(call.expression.text)
      ? undefined
      : call;
  }

  /** The class whose decorator holds `node`, else the definition its definer call names. */
  private _ownerOf(ts: TypeScript, node: ts.Node): FqnOwner | undefined {
    for (const at of this._chainOf(ts, node)) {
      if (ts.isDecorator(at)) {
        const target = at.parent;
        return ts.isClassLike(target) && target.name !== undefined
          ? { name: target.name.text, isClass: true }
          : undefined;
      }
      // A decorator call (`@Config(...)`) names the class it decorates, found at its decorator.
      if (ts.isCallExpression(at) && ts.isIdentifier(at.expression) && !ts.isDecorator(at.parent)) {
        const name = this._definedName(ts, at, at.expression.text);
        if (name !== undefined) {
          return { name, isClass: false };
        }
      }
      if (ts.isClassLike(at) || ts.isSourceFile(at)) {
        return undefined;
      }
    }
    return undefined;
  }

  /** The name a definer call defines, as `leyyo generate` names it. */
  private _definedName(
    ts: TypeScript,
    call: ts.CallExpression,
    callee: string,
  ): string | undefined {
    if (!FQN_CALLEES.has(callee) || NOT_DEFINED.has(callee)) {
      return undefined;
    }
    const [type] = call.typeArguments ?? [];
    if (type !== undefined && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
      return type.typeName.text;
    }
    const [first] = call.arguments;
    if (first !== undefined && ts.isIdentifier(first) && first.text !== 'FQN') {
      return first.text.replace(/Items$/, '');
    }
    const declaration = call.parent;
    return ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
      ? this._pascalOf(declaration.name.text)
      : undefined;
  }

  /** `node` and its parents up to its source file. */
  private _chainOf(ts: TypeScript, node: ts.Node): ts.Node[] {
    const chain = [node];
    for (let at = node; !ts.isSourceFile(at); at = at.parent) {
      chain.push(at.parent);
    }
    return chain;
  }

  private _pascalOf(name: string): string {
    return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  }
}

/** The FQNs of a source file. */
export const fqnSites: FqnSites = new FqnSitesImpl();
