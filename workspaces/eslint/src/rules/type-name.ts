import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { sourceNames } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { coreCalls } from '../core-calls.ts';
import { moduleClasses } from '../module-classes.ts';
import { packageSources } from '../package-sources.ts';
import { sourceFiles } from '../source-files.ts';
import { stringNodes, type StringNode } from '../string-nodes.ts';

/** The decorators of `@leyyo/core` that take a type expression. */
const TYPED = ['Field', 'Input', 'Output'] as const;
/** A dotted name of a type expression, or a quoted value (`'customer' | 'admin'`), which is none. */
const NAME_OR_VALUE = /'[^']*'|"[^"]*"|[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)+/g;

/** An FQN in a type expression, with its place in the file. */
interface NamedType {
  readonly fqn: string;
  readonly range: readonly [number, number];
}

/**
 * `leyyo/type-name` (cli-1168): a type expression, `@Field('velo.shop.Extra[]')`, names a type of
 * the package that nothing in the package defines, as after a rename of the class: an editor
 * follows the class and its TypeScript types, not the string, and only the start refused it
 * (`leyyo.core.handler.unknown-type`). Only names of the package's own FQN prefix are judged, and
 * only when neither the file nor any source of the package has a declaration or a definition of
 * that name; a type of another package or one registered from a built name is left alone.
 *
 * `--fix` writes the new name when the TypeScript type beside the string says it: `extras!:
 * AddOn[]` names one class of the package with an FQN that the string lacks.
 */
export const typeName: Rule.RuleModule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    docs: { description: 'Name a type the package defines in a type expression', url: RULES_URL },
    schema: [],
    messages: {
      unknown:
        "nothing in the package defines '{{fqn}}' of @{{decorator}}; the start refuses the handler that reaches it. Write the name the class has now",
      renamed:
        "nothing in the package defines '{{fqn}}' of @{{decorator}}; the TypeScript type beside it is '{{now}}'",
    },
  },
  create(context) {
    const prefix = sourceFiles.fqnPrefixOf(context.filename);
    const dir = sourceFiles.packageOf(context.filename);
    if (prefix === undefined || dir === undefined || !sourceFiles.isShipped(context.filename)) {
      return {};
    }
    const module = moduleClasses.linted(context);
    return {
      Decorator(node: Rule.Node) {
        const decorator = node as unknown as TSESTree.Decorator;
        const call = decorator.expression;
        if (call.type !== AST_NODE_TYPES.CallExpression) {
          return;
        }
        const name = TYPED.find((n) => coreCalls.isCore(context, call.callee, n));
        const [text] = call.arguments;
        if (name === undefined || !stringNodes.isString(text)) {
          return;
        }
        const names = namesIn(context, text);
        const unknown = names.filter(({ fqn }) => {
          const last = fqn.slice(fqn.lastIndexOf('.') + 1);
          return (
            sourceNames.fqnRestOf(fqn, prefix) !== undefined &&
            !isInFile(module.program, last) &&
            !packageSources.mayDefine(dir, last)
          );
        });
        const now =
          new Set(unknown.map((u) => u.fqn)).size === 1
            ? renamedTo(typeBeside(decorator, name), names, (local) => {
                const cls = moduleClasses.find(context, module, local);
                return cls === undefined ? undefined : moduleClasses.fqnOf(cls, prefix);
              })
            : undefined;
        for (const { fqn, range } of unknown) {
          const { sourceCode } = context;
          context.report({
            loc: {
              start: sourceCode.getLocFromIndex(range[0]),
              end: sourceCode.getLocFromIndex(range[1]),
            },
            ...(now === undefined
              ? { messageId: 'unknown', data: { fqn, decorator: name } }
              : {
                  messageId: 'renamed',
                  data: { fqn, decorator: name, now },
                  fix: (fixer) => fixer.replaceTextRange([range[0], range[1]], now),
                }),
          });
        }
      },
    };
  },
};

/** The dotted names of a type expression. */
function namesIn(context: Rule.RuleContext, node: StringNode): NamedType[] {
  const start = node.range[0] + 1;
  const text = context.sourceCode.text.slice(start, node.range[1] - 1);
  return [...text.matchAll(NAME_OR_VALUE)]
    .filter((m) => !/^['"]/.test(m[0]))
    .map((m) => ({
      fqn: m[0],
      range: [start + m.index, start + m.index + m[0].length] as const,
    }));
}

/** Whether a file imports or declares `name` at its top. */
function isInFile(program: TSESTree.Program, name: string): boolean {
  return program.body.some((statement) => {
    if (statement.type === AST_NODE_TYPES.ImportDeclaration) {
      return statement.specifiers.some((s) => s.local.name === name);
    }
    const declaration =
      statement.type === AST_NODE_TYPES.ExportNamedDeclaration ? statement.declaration : statement;
    return (
      (declaration?.type === AST_NODE_TYPES.ClassDeclaration ||
        declaration?.type === AST_NODE_TYPES.TSInterfaceDeclaration ||
        declaration?.type === AST_NODE_TYPES.TSTypeAliasDeclaration) &&
      declaration.id?.name === name
    );
  });
}

/** The TypeScript type a decorator's string stands for: of the field, the input or the answer. */
function typeBeside(
  decorator: TSESTree.Decorator,
  name: (typeof TYPED)[number],
): TSESTree.TypeNode | undefined {
  const member = decorator.parent;
  if (
    member.type === AST_NODE_TYPES.PropertyDefinition ||
    member.type === AST_NODE_TYPES.AccessorProperty
  ) {
    return member.typeAnnotation?.typeAnnotation;
  }
  if (member.type !== AST_NODE_TYPES.MethodDefinition) {
    return undefined;
  }
  if (name === 'Output') {
    return member.value.returnType?.typeAnnotation;
  }
  const [first] = member.value.params;
  return first?.type === AST_NODE_TYPES.Identifier
    ? first.typeAnnotation?.typeAnnotation
    : undefined;
}

/** The one FQN the type beside the string names and the string does not. */
function renamedTo(
  type: TSESTree.TypeNode | undefined,
  names: readonly NamedType[],
  fqnOf: (local: string) => string | undefined,
): string | undefined {
  const locals = new Set<string>();
  const visit = (node: TSESTree.TypeNode | undefined): void => {
    if (node?.type === AST_NODE_TYPES.TSTypeReference) {
      if (node.typeName.type === AST_NODE_TYPES.Identifier) {
        locals.add(node.typeName.name);
      }
      node.typeArguments?.params.forEach(visit);
    } else if (node?.type === AST_NODE_TYPES.TSArrayType) {
      visit(node.elementType);
    } else if (node?.type === AST_NODE_TYPES.TSTypeOperator) {
      visit(node.typeAnnotation);
    } else if (node?.type === AST_NODE_TYPES.TSUnionType) {
      node.types.forEach(visit);
    }
  };
  visit(type);
  const found = [...locals]
    .map(fqnOf)
    .filter((fqn) => fqn !== undefined && !names.some((n) => n.fqn === fqn));
  return found.length === 1 ? found[0] : undefined;
}
