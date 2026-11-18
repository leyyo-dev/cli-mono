import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { classRoles } from '@leyyo/cli-manifest/roles';

/** A class as the size rules see it: its stereotype, its public methods and its endpoints. */
export interface ClassShape {
  readonly name: string;
  /** The stereotype its class decorators give (`service`, `controller`, ...), if any. */
  readonly kind: string | undefined;
  /** The names of the public methods it declares (no accessors, `_x`, `$x`, static or hidden). */
  readonly methods: readonly string[];
  /** The names of the methods that carry an endpoint decorator of its kind. */
  readonly endpoints: readonly string[];
  /** Where a finding is reported: from its first decorator (or `export`) to its name. */
  readonly loc: TSESTree.SourceLocation;
}

/** A name a file imports: its name in the module and the module. */
interface Imported {
  readonly name: string;
  readonly from: string;
}

type ClassNode = TSESTree.ClassDeclaration | TSESTree.ClassExpression;

/**
 * Reads the shape of a class from the ESTree of typescript-eslint, with the roles of
 * `@leyyo/cli-manifest/roles`, the same that `readManifest` uses.
 */
export interface ClassShapes {
  /** The shape of the class `node`; `undefined` for an anonymous class. */
  of(context: Rule.RuleContext, node: unknown): ClassShape | undefined;
}

class ClassShapesImpl implements ClassShapes {
  private readonly _imports = new WeakMap<object, ReadonlyMap<string, Imported>>();

  of(context: Rule.RuleContext, node: unknown): ClassShape | undefined {
    const cls = node as ClassNode;
    const name = cls.id?.name;
    if (name === undefined) {
      return undefined;
    }
    const imports = this._importsOf(context.sourceCode.ast as unknown as TSESTree.Program);
    const decorator = (d: TSESTree.Decorator): { name: string; isOwn: boolean } | undefined => {
      const local = this._decoratorName(d);
      if (local === undefined) {
        return undefined;
      }
      const imported = imports.get(local);
      const real = imported?.name ?? local;
      return { name: real, isOwn: classRoles.isOwn(real, imported?.from) };
    };
    const own = cls.decorators
      .map(decorator)
      .filter((d) => d?.isOwn === true)
      .map((d) => d?.name ?? '');
    const kind = classRoles.kindOf(own, name);
    const marks = kind === undefined ? undefined : classRoles.endpointsOf(kind);
    const methods = new Set<string>();
    const endpoints = new Set<string>();
    for (const member of cls.body.body) {
      if (
        (member.type !== AST_NODE_TYPES.MethodDefinition &&
          member.type !== AST_NODE_TYPES.TSAbstractMethodDefinition) ||
        member.kind !== 'method'
      ) {
        continue;
      }
      const methodName = this._memberName(member.key, member.computed);
      if (methodName === undefined) {
        continue;
      }
      const isHidden =
        member.key.type === AST_NODE_TYPES.PrivateIdentifier ||
        member.accessibility === 'private' ||
        member.accessibility === 'protected';
      if (classRoles.isPublic({ name: methodName, isStatic: member.static, isHidden })) {
        methods.add(methodName);
      }
      if (
        marks !== undefined &&
        member.decorators.some((d) => {
          const found = decorator(d);
          return found !== undefined && found.isOwn && marks[found.name] !== undefined;
        })
      ) {
        endpoints.add(methodName);
      }
    }
    return { name, kind, methods: [...methods], endpoints: [...endpoints], loc: this._loc(cls) };
  }

  /** The named imports of a file, by the name used in the file; read once per file. */
  private _importsOf(program: TSESTree.Program): ReadonlyMap<string, Imported> {
    let found = this._imports.get(program);
    if (found === undefined) {
      const map = new Map<string, Imported>();
      for (const statement of program.body) {
        if (statement.type !== AST_NODE_TYPES.ImportDeclaration) {
          continue;
        }
        for (const specifier of statement.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
            const imported =
              specifier.imported.type === AST_NODE_TYPES.Identifier
                ? specifier.imported.name
                : specifier.imported.value;
            map.set(specifier.local.name, { name: imported, from: statement.source.value });
          }
        }
      }
      found = map;
      this._imports.set(program, found);
    }
    return found;
  }

  /** `Injectable` of `@Injectable()`, `@Injectable` and `@ns.Injectable()`. */
  private _decoratorName(d: TSESTree.Decorator): string | undefined {
    const target =
      d.expression.type === AST_NODE_TYPES.CallExpression ? d.expression.callee : d.expression;
    if (target.type === AST_NODE_TYPES.Identifier) {
      return target.name;
    }
    if (
      target.type === AST_NODE_TYPES.MemberExpression &&
      target.property.type === AST_NODE_TYPES.Identifier
    ) {
      return target.property.name;
    }
    return undefined;
  }

  private _memberName(key: TSESTree.Node, isComputed: boolean): string | undefined {
    if (key.type === AST_NODE_TYPES.PrivateIdentifier) {
      return `#${key.name}`;
    }
    if (key.type === AST_NODE_TYPES.Identifier && !isComputed) {
      return key.name;
    }
    if (key.type === AST_NODE_TYPES.Literal && typeof key.value === 'string') {
      return key.value;
    }
    return undefined;
  }

  /**
   * From the first decorator or the `export` before the class, whichever comes first, to the end
   * of its name: a disable comment above the decorators covers it, as one above the class does.
   */
  private _loc(cls: ClassNode): TSESTree.SourceLocation {
    const parent = cls.parent;
    const starts = [
      cls,
      ...(cls.decorators[0] === undefined ? [] : [cls.decorators[0]]),
      ...(parent.type === AST_NODE_TYPES.ExportNamedDeclaration ||
      parent.type === AST_NODE_TYPES.ExportDefaultDeclaration
        ? [parent]
        : []),
    ].sort((a, b) => a.range[0] - b.range[0]);
    const first = starts[0] ?? cls;
    return { start: first.loc.start, end: (cls.id ?? cls).loc.end };
  }
}

/** Reads the shape of a class for the size rules. */
export const classShapes: ClassShapes = new ClassShapesImpl();
