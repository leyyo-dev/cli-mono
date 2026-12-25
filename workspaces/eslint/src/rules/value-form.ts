import type { Rule } from 'eslint';
import { AST_NODE_TYPES, AST_TOKEN_TYPES, type TSESTree } from '@typescript-eslint/types';
import { RULES_URL } from '../constants.ts';
import { stringNodes, type StringNode } from '../string-nodes.ts';

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The marker of a literal (`lit.1.8`). */
const LITERAL = /^\s*leyyo-define:literal\s*$/;
/** The comment that gives the reason of another form (`lit.2.3`). */
const FORM = /^\s*leyyo-define:value-form\b\s*(?:--\s*(.*\S)?)?\s*$/;
/** A JSDoc that names the source of the values (`@see ISO 4217`, `lit.2.1`, `lit.2.2`). */
const SEE = /^[\s*]*@see\s+[^\s*]/m;
/** The most values a message names. */
const SHOWN = 3;

/** The array of a literal's list, without `as const` and `satisfies`. */
function arrayOf(
  node: TSESTree.Expression | null | undefined,
): TSESTree.ArrayExpression | undefined {
  let at = node;
  while (
    at?.type === AST_NODE_TYPES.TSAsExpression ||
    at?.type === AST_NODE_TYPES.TSSatisfiesExpression
  ) {
    at = at.expression;
  }
  return at?.type === AST_NODE_TYPES.ArrayExpression ? at : undefined;
}

/**
 * `leyyo/value-form` (`lit.2.3`): the values of a marked literal (`// leyyo-define:literal`) and of
 * an enum are kebab-case, or say why not: `// leyyo-define:value-form -- <reason>` above them, or a
 * `@see` in their JSDoc for the form of a standard or a type (`lit.2.1`, `lit.2.2`). A list without
 * the marker is no literal and is left alone. No fix: a value is a contract with whoever stored it.
 */
export const valueForm: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Write the values of a literal or an enum in kebab-case, or give the reason',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      form: '{{values}} of {{name}}: values are kebab-case, or have a reason above them: // leyyo-define:value-form -- <reason> (@see in the JSDoc for the form of a standard)',
      noReason:
        'a value-form comment gives its reason: // leyyo-define:value-form -- the codes of the bank',
    },
  },
  create(context) {
    const commentsOf = (node: TSESTree.Node): readonly TSESTree.Comment[] =>
      context.sourceCode.getCommentsBefore(node as never) as unknown as TSESTree.Comment[];
    const isMarker = (c: TSESTree.Comment): boolean =>
      c.type === AST_TOKEN_TYPES.Line && LITERAL.test(c.value);
    const check = (
      name: string,
      values: readonly StringNode[],
      own: readonly TSESTree.Comment[],
      docs: readonly TSESTree.Comment[],
    ): void => {
      const form = own.find((c) => c.type === AST_TOKEN_TYPES.Line && FORM.test(c.value));
      if (form !== undefined) {
        if (FORM.exec(form.value)?.[1] === undefined) {
          context.report({ loc: form.loc, messageId: 'noReason' });
        }
        return;
      }
      const others = values.filter((v) => !KEBAB.test(stringNodes.valueOf(v)));
      const [first] = others;
      if (first === undefined || docs.some((c) => c.value.startsWith('*') && SEE.test(c.value))) {
        return;
      }
      const shown = others.slice(0, SHOWN).map((v) => `'${stringNodes.valueOf(v)}'`);
      const more = others.length > SHOWN ? ` and ${String(others.length - SHOWN)} more` : '';
      context.report({
        loc: first.loc,
        messageId: 'form',
        data: { name, values: `${shown.join(', ')}${more}` },
      });
    };
    return {
      Program(program) {
        const { body } = program as unknown as TSESTree.Program;
        body.forEach((statement, index) => {
          const declaration =
            statement.type === AST_NODE_TYPES.ExportNamedDeclaration
              ? statement.declaration
              : statement;
          const own = commentsOf(statement);
          if (declaration?.type === AST_NODE_TYPES.TSEnumDeclaration) {
            const values = declaration.body.members
              .map((m) => m.initializer)
              .filter((v) => stringNodes.isString(v));
            check(declaration.id.name, values, own, own);
            return;
          }
          if (
            declaration?.type !== AST_NODE_TYPES.VariableDeclaration ||
            !own.some((c) => isMarker(c))
          ) {
            return;
          }
          const [variable] = declaration.declarations;
          const values = arrayOf(variable.init)?.elements.filter((e) => stringNodes.isString(e));
          if (variable.id.type !== AST_NODE_TYPES.Identifier || values === undefined) {
            return;
          }
          // The marker covers the list, its type and `{Domain}Items` (`g:lit.1.1`): the JSDoc of any.
          const rest = body.slice(index + 1).map((s) => ({ s, comments: commentsOf(s) }));
          const end = rest.findIndex(
            ({ s, comments }) =>
              comments.some((c) => isMarker(c)) ||
              (s.type !== AST_NODE_TYPES.ExportNamedDeclaration &&
                s.type !== AST_NODE_TYPES.TSTypeAliasDeclaration),
          );
          const covered = (end === -1 ? rest : rest.slice(0, end)).slice(0, 2);
          const type = covered
            .map(({ s }) => (s.type === AST_NODE_TYPES.ExportNamedDeclaration ? s.declaration : s))
            .find((d) => d?.type === AST_NODE_TYPES.TSTypeAliasDeclaration);
          // Without a type (lit case 2) the marker covers only the list itself.
          const docs =
            type === undefined ? own : [...own, ...covered.flatMap(({ comments }) => comments)];
          check(type?.id.name ?? variable.id.name, values, own, docs);
        });
      },
    };
  },
};
