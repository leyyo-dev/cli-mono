import { Node } from 'ts-morph';

/** Finds the node an identifier stands for (a `const`'s initializer); `undefined` when unknown. */
type IdentifierResolver = (identifier: Node) => Node | undefined;

/** How deep identifiers are followed (`const A = B`, `const B = FQN.sub('x')`). */
const MAX_DEPTH = 5;

/**
 * Reads, without running the code, the FQNs the argument of `@Fqn` gives (cli-698): the package's
 * namespace `FQN`, a narrower one `FQN.sub('billing')` (also `.sub` of a `.sub`, and through a
 * `const` that holds one, in its file or imported), and `.of('Name')` of any of them.
 */
class NamespaceExpr {
  /**
   * The FQN `@Fqn(node)` gives the class `className`: a namespace adds the class name,
   * `<namespace>.of('X')` gives `X` in it; `undefined` for anything else.
   */
  fqnOf(
    node: Node | undefined,
    className: string,
    prefix: string | undefined,
    resolve: IdentifierResolver,
    depth = 0,
  ): string | undefined {
    const at = this._unwrap(node);
    if (at === undefined || prefix === undefined || depth > MAX_DEPTH) {
      return undefined;
    }
    const namespace = this.prefixOf(at, prefix, resolve, depth);
    if (namespace !== undefined) {
      return `${namespace}.${className}`;
    }
    const of = this._call(at, 'of');
    if (of !== undefined) {
      const inner = this.prefixOf(of.target, prefix, resolve, depth);
      return inner === undefined ? undefined : `${inner}.${of.name}`;
    }
    if (Node.isIdentifier(at)) {
      return this.fqnOf(resolve(at), className, prefix, resolve, depth + 1);
    }
    return undefined;
  }

  /** The prefix of a namespace expression: `FQN`, `X.sub('a')`, or a `const` holding one. */
  prefixOf(
    node: Node | undefined,
    prefix: string,
    resolve: IdentifierResolver,
    depth = 0,
  ): string | undefined {
    const at = this._unwrap(node);
    if (at === undefined || depth > MAX_DEPTH) {
      return undefined;
    }
    if (Node.isIdentifier(at)) {
      return at.getText() === 'FQN'
        ? prefix
        : this.prefixOf(resolve(at), prefix, resolve, depth + 1);
    }
    const sub = this._call(at, 'sub');
    if (sub === undefined) {
      return undefined;
    }
    const inner = this.prefixOf(sub.target, prefix, resolve, depth);
    return inner === undefined ? undefined : `${inner}.${sub.name}`;
  }

  /** `<target>.<method>('<name>')` with one string argument. */
  private _call(node: Node, method: string): { target: Node; name: string } | undefined {
    if (!Node.isCallExpression(node)) {
      return undefined;
    }
    const callee = node.getExpression();
    const [argument, ...rest] = node.getArguments();
    if (
      !Node.isPropertyAccessExpression(callee) ||
      callee.getName() !== method ||
      rest.length > 0 ||
      argument === undefined ||
      !(Node.isStringLiteral(argument) || Node.isNoSubstitutionTemplateLiteral(argument))
    ) {
      return undefined;
    }
    return { target: callee.getExpression(), name: argument.getLiteralText() };
  }

  /** The node without `as`, `satisfies` and parentheses around it. */
  private _unwrap(node: Node | undefined): Node | undefined {
    let at = node;
    while (
      at !== undefined &&
      (Node.isAsExpression(at) ||
        Node.isSatisfiesExpression(at) ||
        Node.isParenthesizedExpression(at))
    ) {
      at = at.getExpression();
    }
    return at;
  }
}

/** Reads the namespace expressions of `@Fqn` statically. */
export const namespaceExpr = new NamespaceExpr();
