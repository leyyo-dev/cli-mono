/** The groups of the help screen, in their order, with their commands in theirs (cli-1087). */
const GROUPS: Readonly<Record<string, readonly string[]>> = {
  Create: ['new', 'generate', 'convert'],
  Develop: ['dev', 'start', 'build', 'extract', 'fill', 'proto', 'run', 'migrate', 'seed'],
  Inspect: ['doctor', 'explain', 'list'],
  Packages: ['add', 'update', 'info', 'search', 'codemod'],
  'Commit and publish': [
    'status',
    'stage',
    'unstage',
    'commit',
    'version',
    'bump',
    'reset',
    'publish',
    'sync',
  ],
};

/** The group of what stands in no other one. */
const REST = 'Tools';

/**
 * The commands other commands, hooks and the repositories of leyyo call: they work as any other,
 * but the help, the docs and the messages of other commands do not name them.
 */
const INTERNAL: readonly string[] = [
  'id',
  'banner',
  'guard',
  'clean-check',
  'hub',
  'assets',
  'minify',
];

/**
 * The short names (the user, 2026-12-28): only of a command typed often that does nothing to undo.
 * What touches git, the registry, a database or the whole project is typed in full.
 */
const SHORT: Readonly<Record<string, string>> = {
  generate: 'g',
  extract: 'x',
  explain: 'e',
  version: 'v',
  build: 'b',
  dev: 'd',
};

/** How wide `<command> --help` writes its text. */
const WIDTH = 100;

/** An option as the help of a command of a package shows it. */
interface CommandHelpOption {
  readonly name: string;
  /** What its value is; missing for one without a value. */
  readonly value?: string;
  readonly summary: string;
}

/** A part of a command that a package brings: `schema` of `leyyo sync`. */
interface CommandHelpPart {
  readonly name: string;
  readonly summary: string;
  readonly package: string;
  /** How to get it, when the project does not have the package. */
  readonly add?: string;
}

/** A command as the help shows it; `leyyo help --json` gives these to tools. */
export interface CommandHelp {
  readonly name: string;
  /** Its short name, when it has one: `g` of `generate`. */
  readonly short?: string;
  /** The heading it stands under. */
  readonly group: string;
  /** What it does, in one line. */
  readonly summary: string;
  /** The words and flags it takes, and the details. */
  readonly details: string;
  /** Its flags without the dashes; missing for one that reads its flags itself. */
  readonly flags?: readonly string[];
  /** The package that brings it (`leyyo.cli`); missing for a command of the CLI. */
  readonly package?: string;
  /** The options of its own and the shared ones it supports; only of what a package brings. */
  readonly options?: readonly CommandHelpOption[];
  /** What packages bring to it, also those the project could add. */
  readonly parts?: readonly CommandHelpPart[];
}

/** What the help says of a command, as the command states it. */
interface Described {
  readonly summary: string;
  readonly description: string;
  readonly flags?: readonly string[];
}

/** The help of the command line: one screen, and the details per command. */
export interface HelpTool {
  /** The long name of a word of the command line: `generate` for `g`; the word itself otherwise. */
  longOf(word: string): string;
  /** Whether the command is one the help leaves out. */
  isInternal(name: string): boolean;
  /**
   * The commands in the order of the screen, of `leyyo-all` (`isGrouped` false) in their own; the
   * internal ones alone with `isInternal`.
   */
  of(
    commands: Readonly<Record<string, Described>>,
    options: { readonly isGrouped: boolean; readonly isInternal?: boolean },
  ): CommandHelp[];
  /** The screen: a heading per group, a line per command. */
  screen(program: string, commands: readonly CommandHelp[]): string;
  /** The page of one command: its line, its details and its flags. */
  page(program: string, command: CommandHelp): string;
}

class HelpToolImpl implements HelpTool {
  longOf(word: string): string {
    return Object.entries(SHORT).find(([, short]) => short === word)?.[0] ?? word;
  }

  isInternal(name: string): boolean {
    return INTERNAL.includes(name);
  }

  of(
    commands: Readonly<Record<string, Described>>,
    options: { readonly isGrouped: boolean; readonly isInternal?: boolean },
  ): CommandHelp[] {
    const entry = (name: string, group: string): CommandHelp[] => {
      const command = commands[name];
      const short = options.isGrouped ? SHORT[name] : undefined;
      return command === undefined
        ? []
        : [
            {
              name,
              ...(short === undefined ? {} : { short }),
              group,
              summary: command.summary,
              details: command.description,
              ...(command.flags === undefined ? {} : { flags: command.flags }),
            },
          ];
    };
    const names = Object.keys(commands);
    if (options.isInternal === true) {
      return names.filter((n) => this.isInternal(n)).flatMap((n) => entry(n, 'Internal'));
    }
    if (!options.isGrouped) {
      return names.flatMap((n) => entry(n, 'Every project'));
    }
    const grouped = Object.values(GROUPS).flat();
    return [
      ...Object.entries(GROUPS).flatMap(([group, own]) => own.flatMap((n) => entry(n, group))),
      ...names
        .filter((n) => !grouped.includes(n) && !this.isInternal(n))
        .flatMap((n) => entry(n, REST)),
    ];
  }

  screen(program: string, commands: readonly CommandHelp[]): string {
    const width = Math.max(0, ...commands.map((c) => this._nameOf(c).length));
    const groups = [...new Set(commands.map((c) => c.group))];
    return [
      `${program} <command> [flags]`,
      ...groups.flatMap((group) => [
        '',
        group,
        ...commands
          .filter((c) => c.group === group)
          .map(
            (c) =>
              `  ${this._nameOf(c).padEnd(width)}  ${c.summary}${c.package === undefined ? '' : ` (${c.package})`}`,
          ),
      ]),
      '',
      `${program} <command> --help shows the flags and the details; ${program} help --json gives the list to tools.`,
      `${program} --version prints the version of the installed ${program}.`,
      '',
    ].join('\n');
  }

  page(program: string, command: CommandHelp): string {
    const flags = (command.flags ?? []).map((f) =>
      f === 'workspace' ? '-w, --workspace' : `--${f}`,
    );
    return [
      `${program} ${this._nameOf(command)}  ${command.summary}`,
      ...(command.details === command.summary ? [] : ['', ...this._wrap(command.details)]),
      ...(flags.length === 0 ? [] : ['', ...this._wrap(`Flags: ${flags.join(', ')}`)]),
      ...this._table(
        'Options',
        (command.options ?? []).map((o) => [
          `--${o.name}${o.value === undefined ? '' : ` <${o.value}>`}`,
          o.summary,
        ]),
      ),
      ...this._table(
        'From packages',
        (command.parts ?? []).map((p) => [
          p.name,
          `${p.summary} (${p.add === undefined ? p.package : `add it with ${p.add}`})`,
        ]),
      ),
      ...(command.package === undefined ? [] : ['', `Brought by ${command.package}.`]),
      '',
    ].join('\n');
  }

  private _table(title: string, rows: readonly (readonly [string, string])[]): string[] {
    const width = Math.max(0, ...rows.map(([name]) => name.length));
    return rows.length === 0
      ? []
      : ['', title, ...rows.map(([name, text]) => `  ${name.padEnd(width)}  ${text}`)];
  }

  private _nameOf(command: CommandHelp): string {
    return command.short === undefined ? command.name : `${command.name} (${command.short})`;
  }

  private _wrap(text: string): string[] {
    return text.split('\n').flatMap((paragraph) => {
      const lines: string[] = [];
      let line = '';
      for (const word of paragraph.split(' ')) {
        if (line !== '' && line.length + 1 + word.length > WIDTH) {
          lines.push(line);
          line = word;
        } else {
          line = line === '' ? word : `${line} ${word}`;
        }
      }
      return [...lines, line];
    });
  }
}

/** The help of the command line. */
export const helpTool: HelpTool = new HelpToolImpl();
