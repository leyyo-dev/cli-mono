import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { HOOK_DECORATORS } from '@leyyo/cli-manifest/roles';
import { classShapes } from '../class-shape.ts';
import { RULES_URL } from '../constants.ts';

/** The function nodes an `import()` may be nested in. */
const FUNCTIONS = new Set<string>([
  AST_NODE_TYPES.ArrowFunctionExpression,
  AST_NODE_TYPES.FunctionExpression,
  AST_NODE_TYPES.FunctionDeclaration,
]);

/**
 * `leyyo/hook-import` (`lifecycle.defer`): an `import()` in a lifecycle hook (`@OnBootstrap`,
 * `@OnReady`, `@OnDrain`, `@OnShutdown`) is awaited, returned or inside `lifecycle.defer(...)`;
 * otherwise the start goes on without it and never sees it fail. A suggestion (never a fix, as it
 * changes when the hook ends) awaits it in an `async` hook.
 */
export const hookImport: Rule.RuleModule = {
  meta: {
    type: 'problem',
    hasSuggestions: true,
    docs: {
      description:
        'Await an import() of a lifecycle hook, return it or put it in lifecycle.defer(...)',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      unwaited:
        'import() in the hook {{name}}.{{member}} is neither awaited nor in lifecycle.defer(...); the start does not see it fail',
      awaitIt: 'Await the import()',
    },
  },
  create(context) {
    /** The parent of a node; ESLint gives the Program a `null` one, which its types do not say. */
    const parentOf = (node: TSESTree.Node): TSESTree.Node | undefined =>
      (node as { readonly parent?: TSESTree.Node | null }).parent ?? undefined;
    /**
     * Awaits the statement of an `import()`: `import(x).then(f);` and `void import(x);` become
     * `await import(x).then(f);` and `await import(x);`. `undefined` when the import is not the whole
     * statement.
     */
    const awaitFix = (call: TSESTree.ImportExpression): Rule.ReportFixer | undefined => {
      let top: TSESTree.Node = call;
      for (
        let at = parentOf(top);
        at !== undefined &&
        ((at.type === AST_NODE_TYPES.MemberExpression && at.object === top) ||
          (at.type === AST_NODE_TYPES.CallExpression && at.callee === top) ||
          at.type === AST_NODE_TYPES.ChainExpression);
        at = parentOf(at)
      ) {
        top = at;
      }
      const parent = parentOf(top);
      const text = context.sourceCode.text.slice(...top.range);
      if (
        parent?.type === AST_NODE_TYPES.UnaryExpression &&
        parent.operator === 'void' &&
        parentOf(parent)?.type === AST_NODE_TYPES.ExpressionStatement
      ) {
        return (fixer) => fixer.replaceTextRange(parent.range, `await ${text}`);
      }
      if (parent?.type === AST_NODE_TYPES.ExpressionStatement) {
        return (fixer) => fixer.insertTextBeforeRange(top.range, 'await ');
      }
      return undefined;
    };
    const isHook = (method: TSESTree.MethodDefinition): boolean =>
      method.decorators.some((d) => {
        const found = classShapes.nameOf(context, d);
        return found !== undefined && HOOK_DECORATORS.includes(found.name);
      });
    return {
      ImportExpression(node) {
        const call = node as unknown as TSESTree.ImportExpression;
        let child: TSESTree.Node = call;
        let isNested = false;
        for (let at = parentOf(call); at !== undefined; child = at, at = parentOf(at)) {
          if (
            at.type === AST_NODE_TYPES.AwaitExpression ||
            at.type === AST_NODE_TYPES.ReturnStatement ||
            (at.type === AST_NODE_TYPES.CallExpression &&
              context.sourceCode.text.slice(...at.callee.range).endsWith('.defer')) ||
            // An arrow function's expression body is its return value.
            (at.type === AST_NODE_TYPES.ArrowFunctionExpression && at.body === child)
          ) {
            return;
          }
          if (at.type === AST_NODE_TYPES.MethodDefinition) {
            if (!isHook(at)) {
              return;
            }
            const cls = at.parent.parent;
            const fix = isNested || !at.value.async ? undefined : awaitFix(call);
            context.report({
              node,
              messageId: 'unwaited',
              data: {
                name: cls.id?.name ?? 'class',
                member: context.sourceCode.text.slice(...at.key.range),
              },
              ...(fix === undefined ? {} : { suggest: [{ messageId: 'awaitIt', fix }] }),
            });
            return;
          }
          // The method's own function is not a nested one.
          if (FUNCTIONS.has(at.type) && parentOf(at)?.type !== AST_NODE_TYPES.MethodDefinition) {
            isNested = true;
          }
        }
      },
    };
  },
};
