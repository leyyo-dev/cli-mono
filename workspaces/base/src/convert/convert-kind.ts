// samet-define:literal
const ITEMS = [
  'replaced',
  'new',
  'moved',
  'redundant',
  'manual',
  'unsupported',
  'unknown',
  'review',
  'contract',
  'config',
] as const;
/**
 * The kind of an item of `leyyo convert`: the notes `replaced`, `new`, `moved` and `redundant`,
 * which `leyyo convert clear` removes, and the open kinds, which only the developer closes.
 */
export type ConvertKind = (typeof ITEMS)[number];
/** The kinds of `leyyo convert`, for checks and listings. */
export const ConvertKindItems: readonly [ConvertKind, ...ConvertKind[]] = ITEMS;
