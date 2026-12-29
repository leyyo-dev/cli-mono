import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { editDistance } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { classShapes } from '../class-shape.ts';
import { moduleClasses } from '../module-classes.ts';
import { packageSources } from '../package-sources.ts';
import { sourceFiles } from '../source-files.ts';
import { stringNodes } from '../string-nodes.ts';
import { TEXT_FILE, textFiles } from '../text-files.ts';

/** The methods of `i18n` that take a root and a key, and `entries`, which takes a root. */
const LOOKUPS: ReadonlySet<string> = new Set(['find', 'show', 'languageOf', 'entries']);
/** The plural forms of a text, picked by `params.count`. */
const PLURALS = ['zero', 'one', 'two', 'few', 'many', 'other'];

/**
 * `leyyo/text-key` (i18n-154): a text read by a key that `src/assets/i18n/en.json` of the package
 * does not have, `i18n.show('velo.shop.StockNote', 'delivry')`. A key is a string, so a mistyped
 * one compiles and the caller reads the key itself. Only the roots of the package's own FQN prefix
 * are judged, given as a string, as `FQN.of('StockNote')` or as a constant of the file with one of
 * them; the texts of other packages, computed keys and tests are left alone.
 *
 * It says nothing in a package without the file, nor in one that adds a text server
 * (`i18n.useRemote(...)`): its keys may come while the application runs (`txt.1.8`). A missing
 * variation (`mark#hint`) is reported in `i18n.show` only: `i18n.find` is how a text that may be
 * missing is asked for. The near key is a suggestion, never a fix: the file may be the wrong side.
 */
export const textKey: Rule.RuleModule = {
  meta: {
    type: 'problem',
    hasSuggestions: true,
    docs: { description: 'Read a text by a key the English file has', url: RULES_URL },
    schema: [],
    messages: {
      root: "{{file}} has no texts under '{{root}}'",
      key: "{{file}} has no text '{{key}}' under '{{root}}'",
      near: "Write '{{near}}'",
    },
  },
  create(context) {
    const prefix = sourceFiles.fqnPrefixOf(context.filename);
    const dir = sourceFiles.packageOf(context.filename);
    if (prefix === undefined || dir === undefined || !sourceFiles.isShipped(context.filename)) {
      return {};
    }
    const { program } = moduleClasses.linted(context);
    const report = (
      node: TSESTree.Node,
      messageId: 'root' | 'key',
      data: Record<string, string>,
      near: string | undefined,
    ): void => {
      if (packageSources.has(dir, /\.\s*useRemote\s*\(/)) {
        return;
      }
      context.report({
        loc: node.loc,
        messageId,
        data: { file: TEXT_FILE, ...data },
        ...(near === undefined || !stringNodes.isString(node)
          ? {}
          : {
              suggest: [
                {
                  messageId: 'near',
                  data: { near },
                  fix: stringNodes.replace(context, node, near),
                },
              ],
            }),
      });
    };
    return {
      CallExpression(node) {
        const call = node as unknown as TSESTree.CallExpression;
        const { callee } = call;
        if (
          callee.type !== AST_NODE_TYPES.MemberExpression ||
          callee.property.type !== AST_NODE_TYPES.Identifier ||
          !LOOKUPS.has(callee.property.name) ||
          !isI18n(context, callee.object)
        ) {
          return;
        }
        const method = callee.property.name;
        const [rootNode, keyNode] = call.arguments;
        const root = moduleClasses.fqnIn(valueOf(program, rootNode), prefix);
        const texts = root?.startsWith(`${prefix}.`) === true ? textFiles.keysOf(dir) : undefined;
        if (rootNode === undefined || root === undefined || texts === undefined) {
          return;
        }
        const keys = texts.get(root);
        if (keys === undefined) {
          report(rootNode, 'root', { root }, nearOf(root, texts.keys()));
          return;
        }
        if (method === 'entries' || !stringNodes.isString(keyNode)) {
          return;
        }
        const key = stringNodes.valueOf(keyNode);
        const plain = key.includes('#') && method !== 'show' ? key.slice(0, key.indexOf('#')) : key;
        if (!keys.has(key) && !keys.has(plain) && !PLURALS.some((p) => keys.has(`${plain}#${p}`))) {
          report(keyNode, 'key', { root, key }, nearOf(key, keys));
        }
      },
    };
  },
};

/** Whether a node is `i18n` of `@leyyo/common-i18n`. */
function isI18n(context: Rule.RuleContext, node: TSESTree.Expression): boolean {
  const found = classShapes.nameOf(context, node);
  return found?.name === 'i18n' && found.from === '@leyyo/common-i18n';
}

/** The value of a constant the file declares at its top, else the node itself. */
function valueOf(
  program: TSESTree.Program,
  node: TSESTree.CallExpressionArgument | undefined,
): TSESTree.Node | undefined {
  if (node?.type !== AST_NODE_TYPES.Identifier) {
    return node;
  }
  for (const statement of program.body) {
    const declaration =
      statement.type === AST_NODE_TYPES.ExportNamedDeclaration ? statement.declaration : statement;
    if (declaration?.type === AST_NODE_TYPES.VariableDeclaration && declaration.kind === 'const') {
      for (const d of declaration.declarations) {
        if (d.id.type === AST_NODE_TYPES.Identifier && d.id.name === node.name) {
          return d.init ?? undefined;
        }
      }
    }
  }
  return undefined;
}

/** The one name at most two edits away that is nearest; `undefined` without one. */
function nearOf(name: string, known: Iterable<string>): string | undefined {
  return [...known]
    .map((k) => ({ k, distance: editDistance(name, k) }))
    .filter((k) => k.distance <= 2)
    .sort((a, b) => a.distance - b.distance)[0]?.k;
}
