/**
 * The words of a name, lowercase: `order-locked`, `OrderLocked`, `order_locked` and
 * `ORDER_LOCKED` → `['order', 'locked']`; acronyms stay one word (`HTTPClient` → `http`, `client`),
 * digits stay with their word (`S3` → `s3`, `Http2Server` → `http2`, `server`).
 */
export function wordsOf(name: string): string[] {
  return (name.match(/[A-Z]+[0-9]*(?![a-z])|[A-Z]?[a-z0-9]+/g) ?? []).map((w) => w.toLowerCase());
}

/** `['order', 'locked']` → `OrderLocked`. */
export function pascalOf(words: readonly string[]): string {
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
}

/** `['order', 'locked']` → `orderLocked`. */
export function camelOf(words: readonly string[]): string {
  const pascal = pascalOf(words);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

/** `['order', 'locked']` → `order-locked`. */
export function kebabOf(words: readonly string[]): string {
  return words.join('-');
}

/** `['order', 'locked']` → `ORDER_LOCKED`. */
export function upperSnakeOf(words: readonly string[]): string {
  return words.join('_').toUpperCase();
}

/** `['order', 'locked']` → `Order locked`. */
export function sentenceOf(words: readonly string[]): string {
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A noun with its article: `order` → `an order`, `user` → `a user`. */
export function withArticle(noun: string): string {
  return /^[aeio]/.test(noun) ? `an ${noun}` : `a ${noun}`;
}

/** The plural of an English word, good enough for paths: `order` → `orders`, `entry` → `entries`. */
export function pluralOf(word: string): string {
  if (/[^aeiou]y$/.test(word)) {
    return `${word.slice(0, -1)}ies`;
  }
  return /(s|x|z|ch|sh)$/.test(word) ? `${word}es` : `${word}s`;
}

/**
 * The words of a name without its suffix: `OrderLockedError` and `OrderLocked` with the suffix
 * `error` both → `['order', 'locked']`.
 */
export function baseWordsOf(name: string, suffix: string | undefined): string[] {
  const words = wordsOf(name);
  const tail = suffix === undefined ? [] : wordsOf(suffix);
  const hasTail =
    tail.length > 0 &&
    words.length > tail.length &&
    tail.every((w, index) => words[words.length - tail.length + index] === w);
  return hasTail ? words.slice(0, words.length - tail.length) : words;
}
