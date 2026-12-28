import fs from 'node:fs';
import path from 'node:path';
import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { FQN_CALLEES, sourceNames } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { sourceFiles } from '../source-files.ts';
import { stringNodes, type StringNode } from '../string-nodes.ts';

/**
 * `leyyo/prefer-fqn-of`: an FQN of the package's own scope is not typed by hand. In a package with
 * `src/leyyo/namespace.ts` (`export const FQN = defineNamespace('<prefix>')`), a string
 * `'<prefix>.Name'` where an FQN is given (the arguments of `@Fqn`, `@Config`, `@Settings`,
 * `@Entity`, `defineLiteral`, `defineEnum`, `defineRule`, `defineUnit`, `defineAslRules`,
 * `defineView`, `defineGroup`, `builtin`, `token`, and an `fqn:` property) becomes
 * `FQN.of('Name')`, which adds the import of `FQN` when the file has none; `--fix` writes it. Only
 * those places and only the package's own prefix: FQNs of other packages, texts and keys stay as
 * they are. In a package with no namespace file a decorator or a `define...` call with a typed FQN
 * is reported too: `leyyo codemod layout` writes the file.
 */
export const preferFqnOf: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: {
      description: "Write an FQN of the package's own scope as FQN.of('Name'), not by hand",
      url: RULES_URL,
    },
    schema: [],
    messages: {
      typed:
        "the FQN '{{fqn}}' is typed by hand; write FQN.of('{{rest}}') of the namespace file of the package",
      missing:
        "the FQN '{{fqn}}' is typed by hand and the package has no src/leyyo/namespace.ts; run leyyo codemod layout",
    },
  },
  create(context) {
    const fqnFile = sourceFiles.fqnFileOf(context.filename);
    const prefix = sourceFiles.fqnPrefixOf(context.filename);
    if (
      fqnFile === undefined ||
      sourceFiles.isTest(context.filename) ||
      path.resolve(context.filename) === path.resolve(fqnFile)
    ) {
      return {};
    }
    if (prefix === undefined) {
      return fs.existsSync(fqnFile) ? {} : withoutNamespace(context);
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
        fix: (fixer) => {
          const fixes = [fixer.replaceTextRange(node.range, `FQN.of('${rest}')`)];
          const added = importFix(fixer);
          return added === undefined ? fixes : [added, ...fixes];
        },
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

/** A package without a namespace file: the FQNs its own decorators and definers are given. */
function withoutNamespace(context: Rule.RuleContext): Rule.RuleListener {
  return {
    CallExpression(node) {
      const call = node as unknown as TSESTree.CallExpression;
      if (call.callee.type !== AST_NODE_TYPES.Identifier) {
        return;
      }
      const { name } = call.callee;
      const isDefinition =
        call.parent.type === AST_NODE_TYPES.Decorator || name.startsWith('define');
      if (!isDefinition || !FQN_CALLEES.has(name)) {
        return;
      }
      for (const arg of call.arguments) {
        const fqn = stringNodes.isString(arg) ? stringNodes.valueOf(arg) : '';
        if (/^[a-z][\w-]*(?:\.[a-z][\w-]*)+\.[A-Z]/.test(fqn)) {
          context.report({ loc: arg.loc, messageId: 'missing', data: { fqn } });
        }
      }
    },
  };
}
