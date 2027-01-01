import { Node, SyntaxKind, type TypeNode } from 'ts-morph';
import { declaredNames } from './declared-names.ts';

/**
 * Reads the values of a list or an enum from the declaration files of a package, without the type
 * checker: `leyyo build` records the values of a `defineLiteral` whose list another package
 * exports.
 */
export interface DeclaredValues {
  /**
   * The strings of a declared list, in their order: `readonly ["a", "b"]`, also through the type
   * of a literal (`readonly [X, ...X[]]` with `type X = (typeof ITEMS)[number]`) and an import of
   * it; the values of an enum. `undefined` when one of them cannot be read.
   */
  of(declaration: Node | undefined): string[] | undefined;
}

/** How many names are followed from one to the next. */
const MAX_DEPTH = 10;

class DeclaredValuesImpl implements DeclaredValues {
  of(declaration: Node | undefined): string[] | undefined {
    if (Node.isEnumDeclaration(declaration)) {
      const values = declaration.getMembers().map((m) => m.getValue());
      return values.every((v) => typeof v === 'string') ? values : undefined;
    }
    return Node.isVariableDeclaration(declaration)
      ? this._listOf(declaration.getTypeNode(), 0)
      : undefined;
  }

  /** The values of the type of a list. */
  private _listOf(given: TypeNode | undefined, depth: number): string[] | undefined {
    const type = plainOf(given);
    if (type === undefined || depth > MAX_DEPTH) {
      return undefined;
    }
    if (Node.isArrayTypeNode(type)) {
      return this._valuesOf(type.getElementTypeNode(), depth + 1);
    }
    if (Node.isTypeReference(type)) {
      const [element] = type.getTypeArguments();
      return /^(Readonly)?Array$/.test(type.getTypeName().getText())
        ? this._valuesOf(element, depth + 1)
        : undefined;
    }
    if (Node.isTypeQuery(type)) {
      return this._listOf(this._variableTypeOf(type.getExprName()), depth + 1);
    }
    if (!Node.isTupleTypeNode(type)) {
      return undefined;
    }
    const values = new Set<string>();
    for (const element of type.getElements()) {
      const read = Node.isRestTypeNode(element)
        ? this._listOf(element.getTypeNode(), depth + 1)
        : this._valuesOf(element, depth + 1);
      if (read === undefined) {
        return undefined;
      }
      read.forEach((v) => values.add(v));
    }
    return [...values];
  }

  /** The values a type allows: a string, a union of them, the type of a literal. */
  private _valuesOf(given: TypeNode | undefined, depth: number): string[] | undefined {
    const type = plainOf(given);
    if (type === undefined || depth > MAX_DEPTH) {
      return undefined;
    }
    if (Node.isLiteralTypeNode(type)) {
      const literal = type.getLiteral();
      return Node.isStringLiteral(literal) ? [literal.getLiteralValue()] : undefined;
    }
    if (Node.isUnionTypeNode(type)) {
      const parts = type.getTypeNodes().map((t) => this._valuesOf(t, depth + 1));
      return parts.every((p) => p !== undefined) ? [...new Set(parts.flat())] : undefined;
    }
    if (Node.isIndexedAccessTypeNode(type)) {
      return type.getIndexTypeNode().getKind() === SyntaxKind.NumberKeyword
        ? this._listOf(type.getObjectTypeNode(), depth + 1)
        : undefined;
    }
    if (Node.isTypeReference(type)) {
      const alias = declaredNames
        .of(type.getTypeName())
        .find((d) => Node.isTypeAliasDeclaration(d) || Node.isEnumDeclaration(d));
      return Node.isTypeAliasDeclaration(alias)
        ? this._valuesOf(alias.getTypeNode(), depth + 1)
        : this.of(alias);
    }
    return undefined;
  }

  private _variableTypeOf(name: Node): TypeNode | undefined {
    return declaredNames
      .of(name)
      .find((d) => Node.isVariableDeclaration(d))
      ?.getTypeNode();
  }
}

/** A type without its parentheses and `readonly`. */
function plainOf(given: TypeNode | undefined): TypeNode | undefined {
  let type = given;
  for (;;) {
    if (Node.isParenthesizedTypeNode(type)) {
      type = type.getTypeNode();
    } else if (
      Node.isTypeOperatorTypeNode(type) &&
      type.getOperator() === SyntaxKind.ReadonlyKeyword
    ) {
      type = type.getTypeNode();
    } else {
      return type;
    }
  }
}

/** Reads the values of the lists and enums that other packages declare. */
export const declaredValues: DeclaredValues = new DeclaredValuesImpl();
