import path from 'node:path';
import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { linkedDir } from '@leyyo/cli-manifest/names';
import { RULES_URL } from '../constants.ts';
import { packageManifests } from '../package-manifests.ts';

/**
 * `leyyo/prefer-interface` (cli-789): a class of an installed package that is imported for its type
 * only, while the package exports its interface (`SlugToolImpl`, `SlugTool`), is imported as the
 * interface: a change inside the class then never reaches the importer. The pairs come from
 * the `leyyo.manifest.json` the package ships (`exports`). A class that is extended, created or
 * used as a value in any other way is left alone, and so is a package without a manifest.
 */
export const preferInterface: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Import the interface of a class that is used as a type only',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      preferInterface:
        "{{name}} is used as a type only, and {{from}} exports its interface: import type { {{pair}} } from '{{from}}'",
    },
  },
  create(context) {
    const dir = path.dirname(context.filename);
    return {
      ImportDeclaration(node: Rule.Node) {
        const declaration = node as unknown as TSESTree.ImportDeclaration;
        const from = declaration.source.value;
        const name = packageManifests.packageOf(from);
        const folder = name === undefined ? undefined : linkedDir(dir, name);
        const pairs =
          folder === undefined
            ? undefined
            : packageManifests.read(folder).exports?.[from]?.interfaces;
        if (pairs === undefined) {
          return;
        }
        for (const specifier of declaration.specifiers) {
          if (specifier.type !== AST_NODE_TYPES.ImportSpecifier) {
            continue;
          }
          const { imported } = specifier;
          const cls = imported.type === AST_NODE_TYPES.Identifier ? imported.name : imported.value;
          const pair = Object.hasOwn(pairs, cls) ? pairs[cls] : undefined;
          if (pair === undefined) {
            continue;
          }
          const references = context.sourceCode
            .getDeclaredVariables(specifier as never)
            .flatMap((v) => v.references as readonly TypedReference[]);
          // `typeof SlugToolImpl` and `extends` are values; an unused import is another rule's.
          if (
            references.length > 0 &&
            references.every((r) => r.isTypeReference === true && r.isValueReference !== true)
          ) {
            context.report({
              node: specifier,
              messageId: 'preferInterface',
              data: { name: cls, pair, from },
            });
          }
        }
      },
    };
  },
};

/** A reference as the scope manager of typescript-eslint gives it; ESLint's types do not say it. */
interface TypedReference {
  readonly isTypeReference?: boolean;
  readonly isValueReference?: boolean;
}
