/** One definition of a package, as the server keeps it (`docs/design.md`, "The contract"). */
export interface SyncDefinition {
  /** Unique in the kind and the package. */
  readonly name: string;
  readonly definition: Readonly<Record<string, unknown>>;
}

/** A definition the server holds. */
export interface SyncHeldDefinition extends SyncDefinition {
  /** The highest version registered no longer has it. */
  readonly isUnused: boolean;
}

/** What the server holds of a package. */
export interface SyncState {
  /** The highest version registered; `null` for a package never registered. */
  readonly version: string | null;
  readonly definitions: readonly SyncHeldDefinition[];
}
