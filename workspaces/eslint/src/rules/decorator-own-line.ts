import type { AST, Rule } from 'eslint';
import type { TSESTree } from '@typescript-eslint/types';
import { RULES_URL } from '../constants.ts';

/** A class or a class member that may carry decorators. */
type Decorated = TSESTree.Node & { readonly decorators?: readonly TSESTree.Decorator[] };

/**
 * The nodes whose decorators are checked: classes and their members. The decorators of parameters
 * (`constructor(@Inject(X) x: X)`, `find(@Body() body: B)`) stay inline, as TypeScript, Angular
 * and NestJS write them, and are never visited.
 */
const DECORATED = [
  'ClassDeclaration',
  'ClassExpression',
  'PropertyDefinition',
  'MethodDefinition',
  'AccessorProperty',
  'TSAbstractPropertyDefinition',
  'TSAbstractMethodDefinition',
  'TSAbstractAccessorProperty',
].join(', ');

/**
 * `leyyo/decorator-own-line` (cli-672): every decorator of a class or of a class member stands on
 * its own line above it, also a single one: `@Field()` on one line and `name: string;` on the next,
 * never `@Field() name: string;`. The fix breaks the line after each decorator that shares its last
 * line with the next decorator, the `export`/`class` keyword or the member, and indents the new
 * line like the first decorator. A decorator that spans lines (an object argument) only needs what
 * follows it on a new line. Decorators of parameters are not checked.
 */
export const decoratorOwnLine: Rule.RuleModule = {
  meta: {
    type: 'layout',
    fixable: 'whitespace',
    docs: {
      description: 'Put every decorator of a class or a class member on its own line',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      ownLine: 'put the decorator {{name}} on its own line, above what it decorates',
    },
  },
  create(context) {
    const source = context.sourceCode;
    /** The whitespace that starts the line of `line` (1-based). */
    const indentOf = (line: number): string => /^\s*/.exec(source.lines[line - 1] ?? '')?.[0] ?? '';
    return {
      [DECORATED](node: Rule.Node) {
        const decorators = (node as unknown as Decorated).decorators ?? [];
        const first = decorators[0];
        if (first === undefined) {
          return;
        }
        const indent = indentOf(first.loc.start.line);
        const gaps: { readonly decorator: TSESTree.Decorator; readonly range: AST.Range }[] = [];
        for (const decorator of decorators) {
          const next = source.getTokenAfter(decorator as never, { includeComments: true });
          // A comment token types its place as optional; every token of a parsed file has one.
          const loc = next?.loc;
          const range = next?.range;
          if (loc != null && range !== undefined && loc.start.line === decorator.loc.end.line) {
            gaps.push({ decorator, range: [decorator.range[1], range[0]] });
          }
        }
        const [at] = gaps;
        if (at === undefined) {
          return;
        }
        context.report({
          loc: at.decorator.loc,
          messageId: 'ownLine',
          data: { name: source.getText(at.decorator as never).replace(/\(.*$/s, '') },
          fix: (fixer) => gaps.map((g) => fixer.replaceTextRange(g.range, `\n${indent}`)),
        });
      },
    };
  },
};
