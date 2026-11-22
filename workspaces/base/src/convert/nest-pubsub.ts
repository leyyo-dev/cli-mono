// The PubSub of `graphql-subscriptions` (and `graphql-redis-subscriptions`) that NestJS
// subscriptions iterate, and its counterpart in leyyo/pubsub-mono: the connection `pubsubs.get()`
// (`main`), its channels and `iterate`, the async iterator a converted subscription loops over
// (todo [23]; the user's choices of 2026-11-22: the main connection, `{type plural}.{trigger in
// kebab-case}` channels).

import { Node, SyntaxKind, type ClassDeclaration, type SourceFile } from 'ts-morph';

/** The packages of a PubSub of NestJS and the class each exports. */
export const PUBSUB_MODULES: Readonly<Record<string, string>> = {
  'graphql-subscriptions': 'PubSub',
  'graphql-redis-subscriptions': 'RedisPubSub',
};

/** The methods of a PubSub that answer an async iterator of a trigger. */
const ITERATOR_METHODS: ReadonlySet<string> = new Set(['asyncIterableIterator', 'asyncIterator']);

/** A channel of `@leyyo/pubsub`: kebab-case segments, at least two, separated by dots. */
const CHANNEL = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)+$/;

/** The words of a name in lowercase: `commentAdded`, `COMMENT_ADDED` → `comment`, `added`. */
function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w !== '')
    .map((w) => w.toLowerCase());
}

/** The plural of an English word, by its ending. */
function pluralOf(word: string): string {
  if (/[^aeiou]y$/.test(word)) {
    return `${word.slice(0, -1)}ies`;
  }
  return /(s|x|z|ch|sh)$/.test(word) ? `${word}es` : `${word}s`;
}

/**
 * The channel of a trigger of a PubSub: the trigger itself when it is a channel already, else
 * `{type plural}.{trigger in kebab-case}` (`Comment`, `commentAdded` → `comments.comment-added`);
 * `undefined` without a type or with a trigger without letters.
 */
export function channelOf(trigger: string, type: string | undefined): string | undefined {
  if (CHANNEL.test(trigger)) {
    return trigger;
  }
  const words = wordsOf(trigger);
  const typeWords = type === undefined ? [] : wordsOf(type);
  const last = typeWords.pop();
  if (words.length === 0 || last === undefined) {
    return undefined;
  }
  return `${[...typeWords, pluralOf(last)].join('-')}.${words.join('-')}`;
}

/** Whether `name` is a class of a PubSub of NestJS imported in `sf`. */
function isPubsubClass(sf: SourceFile, name: string): boolean {
  return sf.getImportDeclarations().some((d) => {
    const cls = PUBSUB_MODULES[d.getModuleSpecifierValue()];
    return (
      cls !== undefined &&
      d
        .getNamedImports()
        .some((n) => n.getName() === cls && (n.getAliasNode()?.getText() ?? cls) === name)
    );
  });
}

/** Whether a node is `new PubSub(...)` / `new RedisPubSub(...)` of the imports of its file. */
export function isPubsubNew(node: Node | undefined): boolean {
  return (
    node !== undefined &&
    Node.isNewExpression(node) &&
    isPubsubClass(node.getSourceFile(), node.getExpression().getText())
  );
}

/** Whether a type text names a PubSub class of NestJS imported in `sf`. */
export function isPubsubType(sf: SourceFile, type: string | undefined): boolean {
  return type !== undefined && isPubsubClass(sf, type.trim());
}

/** The type of a resolver class: `@Resolver(() => Comment)`, `@Resolver(Comment)`. */
export function resolverTypeOf(cls: ClassDeclaration): string | undefined {
  const d = cls.getDecorators().find((x) => x.getName() === 'Resolver');
  const [arg] = d?.getArguments() ?? [];
  if (arg !== undefined && Node.isArrowFunction(arg) && Node.isIdentifier(arg.getBody())) {
    return arg.getBody().getText();
  }
  if (arg !== undefined && (Node.isIdentifier(arg) || Node.isStringLiteral(arg))) {
    return Node.isStringLiteral(arg) ? arg.getLiteralText() : arg.getText();
  }
  return undefined;
}

/** The trigger of `pubSub.asyncIterableIterator('t')`, when it is one string literal. */
export function iteratorTriggerOf(node: Node): string | undefined {
  if (!Node.isCallExpression(node)) {
    return undefined;
  }
  const callee = node.getExpression();
  const [arg, ...more] = node.getArguments();
  if (
    !Node.isPropertyAccessExpression(callee) ||
    !ITERATOR_METHODS.has(callee.getName()) ||
    arg === undefined ||
    more.length > 0 ||
    !(Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))
  ) {
    return undefined;
  }
  return arg.getLiteralText();
}

/**
 * The channels of the triggers the subscriptions of the project iterate, by trigger: the type of
 * the resolver (else of the subscription's thunk) names the domain. The first subscription of a
 * trigger decides.
 */
export function channelsOf(files: readonly SourceFile[]): Map<string, string> {
  const channels = new Map<string, string>();
  for (const sf of files) {
    for (const cls of sf.getClasses()) {
      const type = resolverTypeOf(cls);
      for (const method of cls.getMethods()) {
        const sub = method.getDecorators().find((d) => d.getName() === 'Subscription');
        if (sub === undefined) {
          continue;
        }
        const [thunk] = sub.getArguments();
        const own =
          thunk !== undefined && Node.isArrowFunction(thunk) && Node.isIdentifier(thunk.getBody())
            ? thunk.getBody().getText()
            : undefined;
        for (const call of method.getDescendantsOfKind(SyntaxKind.CallExpression)) {
          const trigger = iteratorTriggerOf(call);
          const channel = trigger === undefined ? undefined : channelOf(trigger, type ?? own);
          if (trigger !== undefined && channel !== undefined && !channels.has(trigger)) {
            channels.set(trigger, channel);
          }
        }
      }
    }
  }
  return channels;
}
