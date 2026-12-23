import { Node, type ClassDeclaration, type Expression } from 'ts-morph';

/** The object and the method of the call that types a contract for a remote. */
const REMOTE_CONTRACT = 'remoteContract';
const REMOTE_CONTRACT_OF = 'of';

/**
 * The class a class extends, read through `remoteContract.of(...)` of `@leyyo/http`: a remote
 * written as `class OrderRemote extends remoteContract.of(OrderApi) {}` extends `OrderApi` at
 * runtime (the call answers its argument), so the manifest reads it as `extends OrderApi`.
 */
export interface BaseClass {
  /**
   * The expression that names the base class: the one after `extends`, or the argument of
   * `remoteContract.of(...)` there (of the innermost one when they are nested); `undefined`
   * without `extends`.
   */
  expressionOf(cls: ClassDeclaration): Expression | undefined;
  /**
   * The base class as the manifest names it: the text of `expressionOf`, so `OrderApi` for both
   * `extends OrderApi` and `extends remoteContract.of(OrderApi)`, and the call as written for any
   * other call (`EntityController(ProductApi, Product)`).
   */
  nameOf(cls: ClassDeclaration): string | undefined;
}

class BaseClassImpl implements BaseClass {
  expressionOf(cls: ClassDeclaration): Expression | undefined {
    let at: Expression | undefined = cls.getExtends()?.getExpression();
    for (let depth = 0; depth < 8 && at !== undefined; depth++) {
      const inner = this._contractOf(at);
      if (inner === undefined) {
        break;
      }
      at = inner;
    }
    return at;
  }

  nameOf(cls: ClassDeclaration): string | undefined {
    return this.expressionOf(cls)?.getText();
  }

  /** The argument of `remoteContract.of(X)`; `undefined` for any other expression. */
  private _contractOf(expression: Expression): Expression | undefined {
    if (!Node.isCallExpression(expression)) {
      return undefined;
    }
    const callee = expression.getExpression();
    const [contract, ...rest] = expression.getArguments();
    if (
      !Node.isPropertyAccessExpression(callee) ||
      callee.getName() !== REMOTE_CONTRACT_OF ||
      callee.getExpression().getText() !== REMOTE_CONTRACT ||
      contract === undefined ||
      rest.length > 0 ||
      !Node.isExpression(contract)
    ) {
      return undefined;
    }
    return contract;
  }
}

/** Reads the class a class extends, through `remoteContract.of(...)`. */
export const baseClass: BaseClass = new BaseClassImpl();
