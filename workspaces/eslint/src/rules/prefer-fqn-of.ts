import path from 'node:path';
import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { sourceNames } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { sourceFiles } from '../source-files.ts';
import { stringNodes, type StringNode } from '../string-nodes.ts';

/** The calls and decorators whose string arguments are FQNs. */
const FQN_CALLEES = new Set([
  'Fqn',
  'Config',
  'Settings',
  'Entity',
  'defineLiteral',
  'defineEnum',
  'defineRule',
  'defineUnit',
  'defineAslRules',
  'defineView',
  'defineGroup',
  'builtin',
  'token',
]);

/**
 * `leyyo/prefer-fqn-of`: an FQN of the package's own scope is not typed by hand. In a package with
 * `src/fqn.ts` (`export const FQN = defineFqnScope('<prefix>')`), a string `'<prefix>.Name'` where
 * an FQN is given (the arguments of `@Fqn`, `@Config`, `@Settings`, `@Entity`, `defineLiteral`,
 * `defineEnum`, `defineRule`, `defineUnit`, `defineAslRules`, `defineView`, `defineGroup`,
 * `builtin`, `token`, and an `fqn:` property) gets a suggestion `FQN.of('Name')`, which adds the
 * import of `FQN` when the file has none. Only those places and only the package's own prefix:
 * FQNs of other packages, texts and keys stay as they are.
 */
export const preferFqnOf: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    hasSuggestions: true,
    docs: {
      description: "Write an FQN of the package's own scope as FQN.of('Name'), not by hand",
      url: RULES_URL,
    },
    schema: [],
    messages: {
      typed: "the FQN '{{fqn}}' is typed by hand; write FQN.of('{{rest}}') of src/fqn.ts",
      useFqnOf: "Write FQN.of('{{rest}}')",
    },
  },
  create(context) {
    const fqnFile = sourceFiles.fqnFileOf(context.filename);
    const prefix = sourceFiles.fqnPrefixOf(context.filename);
    if (
      fqnFile === undefined ||
      prefix === undefined ||
      sourceFiles.isTest(context.filename) ||
      path.resolve(context.filename) === path.resolve(fqnFile)
    ) {
      return {};
    }
    const program = context.sourceCode.ast as unknown as TSESTree.Program;
    /** Whether the file has `FQN` already: imported or declared at the top. */
    const hasFqn = program.body.some(
      (s) =>
        (s.type === AST_NODE_TYPES.ImportDeclaration &&
          s.specifiers.some((i) => i.local.name === 'FQN')) ||
        (s.type === AST_NODE_TYPES.ExportNamedDeclaration &&
          s.declaration?.type === AST_NODE_TYPES.VariableDeclaration &&
          s.declaration.declarations.some(
            (d) => d.id.type === AST_NODE_TYPES.Identifier && d.id.name === 'FQN',
          )),
    );
    const importFix = (fixer: Rule.RuleFixer): Rule.Fix | undefined => {
      if (hasFqn) {
        return undefined;
      }
      let specifier = path
        .relative(path.dirname(path.resolve(context.filename)), path.resolve(fqnFile))
        .split(path.sep)
        .join('/');
      specifier = specifier.startsWith('.') ? specifier : `./${specifier}`;
      const line = `import { FQN } from '${specifier}';\n`;
      const imports = program.body.filter((s) => s.type === AST_NODE_TYPES.ImportDeclaration);
      const last = imports.at(-1);
      return last === undefined
        ? fixer.insertTextBeforeRange([0, 0], line)
        : fixer.insertTextAfterRange(last.range, `\n${line.trimEnd()}`);
    };
    const check = (node: StringNode): void => {
      const fqn = stringNodes.valueOf(node);
      const rest = sourceNames.fqnRestOf(fqn, prefix);
      if (rest === undefined) {
        return;
      }
      context.report({
        loc: node.loc,
        messageId: 'typed',
        data: { fqn, rest },
        suggest: [
          {
            messageId: 'useFqnOf',
            data: { rest },
            fix: (fixer) => {
              const fixes = [fixer.replaceTextRange(node.range, `FQN.of('${rest}')`)];
              const added = importFix(fixer);
              return added === undefined ? fixes : [added, ...fixes];
            },
          },
        ],
      });
    };
    return {
      CallExpression(node) {
        const call = node as unknown as TSESTree.CallExpression;
        if (call.callee.type !== AST_NODE_TYPES.Identifier || !FQN_CALLEES.has(call.callee.name)) {
          return;
        }
        for (const arg of call.arguments) {
          if (stringNodes.isString(arg)) {
            check(arg);
          }
        }
      },
      Property(node) {
        const property = node as unknown as TSESTree.Property;
        const isFqnKey =
          !property.computed &&
          ((property.key.type === AST_NODE_TYPES.Identifier && property.key.name === 'fqn') ||
            (property.key.type === AST_NODE_TYPES.Literal && property.key.value === 'fqn'));
        if (isFqnKey && stringNodes.isString(property.value)) {
          check(property.value);
        }
      },
    };
  },
};
