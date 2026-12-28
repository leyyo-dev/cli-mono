import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { RULES_URL } from '../constants.ts';
import { sourceFiles } from '../source-files.ts';

/** Whether a module specifier names the package's `src/leyyo/namespace.ts`. */
const isNamespace = (specifier: string): boolean => /(^|\/)namespace(\.ts|\.js)?$/.test(specifier);

/** The name of a specifier written as an identifier. */
const nameOf = (node: TSESTree.Identifier | TSESTree.StringLiteral): string =>
  node.type === AST_NODE_TYPES.Identifier ? node.name : node.value;

/**
 * `leyyo/namespace-private`: the namespace of a package (`FQN` of `src/leyyo/namespace.ts`) is used
 * inside it only and never leaves it: no module re-exports `FQN` or its file
 * (`export { FQN }`, `export * from './namespace.ts'`). Another package that needs an FQN reads it
 * from an exported class with `getFqn(cls)` of `@leyyo/core`, never builds names in someone
 * else's namespace.
 */
export const namespacePrivate: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: "Never export the package's namespace (FQN of src/leyyo/namespace.ts)",
      url: RULES_URL,
    },
    schema: [],
    messages: {
      exported:
        'the namespace of the package (FQN of src/leyyo/namespace.ts) is exported here; keep it inside the package, others read an FQN with getFqn(cls)',
    },
  },
  create(context) {
    if (
      sourceFiles.relativeOf(context.filename) === undefined ||
      sourceFiles.isTest(context.filename)
    ) {
      return {};
    }
    const isOwnFile = sourceFiles.isNamespaceFile(context.filename);
    /** The local names bound to the namespace by an import of its file. */
    const imported = new Set<string>();
    return {
      ImportDeclaration: (node: unknown) => {
        const decl = node as TSESTree.ImportDeclaration;
        if (isNamespace(decl.source.value)) {
          for (const s of decl.specifiers) {
            if (s.type !== AST_NODE_TYPES.ImportSpecifier || nameOf(s.imported) === 'FQN') {
              imported.add(s.local.name);
            }
          }
        }
      },
      ExportAllDeclaration: (node: unknown) => {
        const decl = node as TSESTree.ExportAllDeclaration;
        if (!isOwnFile && isNamespace(decl.source.value)) {
          context.report({ loc: decl.loc, messageId: 'exported' });
        }
      },
      ExportNamedDeclaration: (node: unknown) => {
        const decl = node as TSESTree.ExportNamedDeclaration;
        if (isOwnFile) {
          return;
        }
        const fromNamespace = decl.source !== null && isNamespace(decl.source.value);
        for (const s of decl.specifiers) {
          const local = nameOf(s.local);
          // Another file may be named namespace.ts and hold no FQN (a type, a marker).
          if (fromNamespace ? local === 'FQN' : imported.has(local)) {
            context.report({ loc: s.loc, messageId: 'exported' });
          }
        }
      },
    };
  },
};
