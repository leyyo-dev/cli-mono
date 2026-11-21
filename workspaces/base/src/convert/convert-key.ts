// leyyo-define:literal
const ITEMS = [
  'problem',
  'fix',
  'why',
  'was',
  'from',
  'to',
  'derived',
  'workaround',
  'clients',
  'deploy',
] as const;
/** A key of the `> key: value` lines of a marker of `leyyo convert`, in the order they are written. */
export type ConvertKey = (typeof ITEMS)[number];
/** The keys of the `>` lines, in the order they are written. */
export const ConvertKeyItems: readonly [ConvertKey, ...ConvertKey[]] = ITEMS;
