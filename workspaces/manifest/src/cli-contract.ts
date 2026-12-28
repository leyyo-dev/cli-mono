/**
 * The version of the contract between the leyyo CLI and what a package brings to it (the leyyo rule
 * `cli.4`). It goes up only when an entry written for the old one would no longer work.
 */
export const CLI_CONTRACT = 1;

/** An option of a command or a part, by its name without the dashes. */
export interface CliOption {
  /** What it does, in a line of the help. */
  readonly summary: string;
  /** What its value is (`file`, `code`); left out for an option without a value. */
  readonly value?: string;
}

/**
 * The options that have one spelling and one meaning in every command (`cli.4.3`). A command of a
 * package names the ones it supports in `shared`, and never describes one of its own by the name.
 */
export const CLI_SHARED_OPTIONS = {
  'dry-run': { summary: 'shows what it would do; writes and sends nothing' },
  check: { summary: 'fails when something is out of date; writes and sends nothing' },
  json: { summary: 'prints JSON, for tools' },
  out: { summary: 'the file or folder it writes to', value: 'path' },
} as const satisfies Readonly<Record<string, CliOption>>;

/** The name of a shared option. */
export type CliSharedOption = keyof typeof CLI_SHARED_OPTIONS;

/** What everything a package brings declares; the CLI reads it without loading the package. */
export interface CliPartDeclaration {
  /** The contract its entry is written for: `CLI_CONTRACT`. */
  readonly contract: number;
  /** What it does, in one line of the help. */
  readonly summary: string;
  /** The details, for `--help`; the summary without it. */
  readonly description?: string;
  /** The options of its own. */
  readonly options?: Readonly<Record<string, CliOption>>;
}

/** A command of its own: `leyyo openapi`. */
export interface CliCommandDeclaration extends CliPartDeclaration {
  /** The words it takes, as the help writes them (`preview <name>`); none without it. */
  readonly usage?: string;
  /** The shared options it supports; any other one is refused, never ignored. */
  readonly shared?: readonly CliSharedOption[];
  /** The packages whose areas it reads (the leyyo rule `prd.4.3`). */
  readonly covers?: readonly string[];
}

/**
 * What a kind does under `leyyo sync` (`leyyo sync schema`). Its entry only makes the definitions; the
 * server, the comparison, `--dry-run`, `--check`, `--out` and the removal of credentials are the CLI's.
 */
export interface CliSyncDeclaration {
  /** The options of its own. */
  readonly options?: Readonly<Record<string, CliOption>>;
  /**
   * The kinds of the manifest it makes definitions of (`dto`, `entity`): a package that exports none
   * has no definitions, and the entry does not run for it. Without it, the entry always runs.
   */
  readonly reads?: readonly string[];
}

/**
 * A kind of definition (`schema`), declared once by its word, with a part for each command of the CLI
 * it has something for. The word means the same under each of them. Its options stand in the part.
 */
export interface CliKindDeclaration extends Omit<CliPartDeclaration, 'options'> {
  readonly sync?: CliSyncDeclaration;
}

/** `leyyo.cli` of the package.json of a package: what it brings to the CLI. */
export interface CliDeclaration {
  /** The file the CLI runs, relative to the package: `./dist/cli.js`. */
  readonly entry: string;
  /** Its commands, by the word that runs each. */
  readonly commands?: Readonly<Record<string, CliCommandDeclaration>>;
  /** Its kinds, by the word that names each under the commands of the CLI. */
  readonly kinds?: Readonly<Record<string, CliKindDeclaration>>;
}

/** A definition of the project as the CLI found it in the sources. */
export interface CliDefinition {
  /** The stereotype: `controller`, `dto`, `listener`... */
  readonly kind: string;
  readonly name: string;
  /** The folder of its package. */
  readonly dir: string;
  /** Its file, relative to its package: `src/order.controller.ts`. */
  readonly file: string;
}

/**
 * What an entry gets, in a JSON file named by its first argument. It runs in a process of its own in
 * the project's folder, so the project's own packages run it (the leyyo rule `prd.4.2`).
 */
export interface CliRequest {
  readonly contract: number;
  /** The command: `openapi`, or `sync` for a kind of it. */
  readonly command: string;
  /** The words that followed the command. */
  readonly words: readonly string[];
  /** The options that were given, already checked: a text, or `true` for one without a value. */
  readonly options: Readonly<Record<string, string | true>>;
  /** What the packages of the project define, read from their sources. */
  readonly definitions: readonly CliDefinition[];
  /** From the package.json of the project. */
  readonly project: {
    readonly name?: string;
    readonly version?: string;
    readonly description?: string;
  };
}

/** What the entry of a kind of `leyyo sync` gets, once per package. */
export interface CliSyncRequest extends CliRequest {
  readonly command: 'sync';
  /** The word of the kind: `schema`. */
  readonly kind: string;
  /** The file the entry writes a `CliSyncResult` to, as JSON. */
  readonly result: string;
}

/**
 * The definitions a kind made, by a name unique in the kind and the package (an FQN). A JSON Schema
 * in a definition stands under `schema`: the CLI takes the defaults of its secret fields out.
 */
export type CliSyncResult = Readonly<Record<string, Readonly<Record<string, unknown>>>>;
