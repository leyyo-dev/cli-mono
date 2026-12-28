import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import {
  CLI_CONTRACT,
  CLI_SHARED_OPTIONS,
  dependencyFile,
  installedDir,
  packageJson,
  readManifest,
  type CliDeclaration,
  type CliOption,
  type CliPartDeclaration,
  type CliRequest,
} from '@leyyo/cli-manifest';
import { NO_TIMEOUT, type Shell } from '../shell.ts';

/**
 * What a package of the project brings to the CLI (the leyyo rules `cli.4` and `prd.4.2`): a command
 * of its own, or a kind of a command of the CLI. It is declared under `leyyo.cli` of its
 * package.json (`CliDeclaration` of `@leyyo/cli-manifest`), so nothing of it is loaded to list it.
 */
export interface Contribution {
  /** Its command, or the command of the CLI it is a kind of: `sync`; empty for none of this CLI. */
  readonly command: string;
  /** The word of the kind (`schema`); missing for a command of its own. */
  readonly kind?: string;
  /** The package that brings it. */
  readonly pkg: string;
  /** Its entry, a file of that package in the project's `node_modules`. */
  readonly entry: string;
  readonly contract: number | undefined;
  readonly summary: string;
  readonly description: string;
  /** The words it takes; missing when it takes none. */
  readonly usage?: string;
  /** The options of its own. */
  readonly options: Readonly<Record<string, CliOption>>;
  /** The shared options it supports. */
  readonly shared: readonly string[];
  /** The kinds of the manifest it needs one of; missing when it always runs. */
  readonly reads?: readonly string[];
}

/** What a leyyo package brings, for the projects that lack the package (`prd.4.3`, `prd.4.5`). */
interface KnownContribution {
  readonly command: string;
  readonly kind?: string;
  readonly pkg: string;
  readonly summary?: string;
  readonly reads?: readonly string[];
}

/** The words and options of a command line, as the entry of a contribution gets them. */
interface ContributionArgs {
  readonly words: readonly string[];
  readonly options: Readonly<Record<string, string | true>>;
}

/** What `contributions.run` takes. */
interface ContributionRun extends ContributionArgs {
  /** The package folders of the project whose sources are read. */
  readonly dirs: readonly string[];
  /** The folder the entry runs in, the project's root. */
  readonly root: string;
  /** Builds the project first (`npm run build`). */
  readonly isBuild: boolean;
  /** The file a kind writes its result to. */
  readonly result?: string;
}

/** What the packages of a project bring to the CLI. */
export interface Contributions {
  /** Everything the leyyo packages bring, also those the project lacks. */
  readonly known: readonly KnownContribution[];
  /**
   * What the dependencies of `dirs` (and of the root above them) declare, read without loading any
   * code, in the order of the package names.
   */
  of(dirs: readonly string[], root: string): Contribution[];
  /**
   * The command `command`, or its kind `kind`.
   * @throws {DeveloperError} `leyyo.cli.contribution-clash` when two packages bring the word, for a
   * kind also under different commands.
   */
  find(all: readonly Contribution[], command: string, kind?: string): Contribution | undefined;
  /** The error for what a known package brings, when the project lacks it. */
  missing(command: string, kind?: string): DeveloperError | undefined;
  /**
   * The words and options of `args`, what followed the command.
   * @throws {DeveloperError} `leyyo.cli.unknown-flag`, `leyyo.cli.option-value` or
   * `leyyo.cli.unexpected-word` for what the command does not take.
   */
  parse(contribution: Contribution, args: readonly string[]): ContributionArgs;
  /**
   * Runs the entry in a process of its own in the project's folder, so the project's own packages
   * (one `@leyyo/core`) run it. It gets a `CliRequest` in a JSON file named by its first argument.
   * @throws {DeveloperError} `leyyo.cli.contribution-contract` for another version of the contract,
   * `leyyo.cli.contribution-options` when it describes a shared option as its own.
   */
  run(shell: Shell, contribution: Contribution, run: ContributionRun): void;
  /**
   * A new file for a run (its request, its result) in the project's `node_modules/.cache/leyyo/`, not
   * in the temp folder of the machine: when Ctrl-C kills the CLI while the entry runs, its `finally`
   * never runs, and the file it leaves stays in the project (`leyyo clean --modules` takes it). The
   * files of runs a day ago or earlier are removed first, so they never pile up.
   */
  file(root: string): string;
}

const KNOWN: readonly KnownContribution[] = [
  { command: 'openapi', pkg: '@leyyo/doc-openapi' },
  { command: 'asyncapi', pkg: '@leyyo/doc-asyncapi' },
  { command: 'ui', pkg: '@leyyo/doc' },
  { command: 'template', pkg: '@leyyo/template' },
  {
    command: 'sync',
    kind: 'schema',
    pkg: '@leyyo/doc',
    summary: 'the DTOs and entities as JSON Schema',
    reads: ['dto', 'entity'],
  },
];

/** How long a request file stays before the next run counts it as left behind: a day. */
const REQUEST_STALE_MS = 24 * 60 * 60 * 1000;

const SHARED: Readonly<Record<string, CliOption | undefined>> = CLI_SHARED_OPTIONS;

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const textsOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const lineOf = (command: string, kind?: string): string =>
  `leyyo ${command}${kind === undefined ? '' : ` ${kind}`}`;

class ContributionsImpl implements Contributions {
  readonly known = KNOWN;

  of(dirs: readonly string[], root: string): Contribution[] {
    // Each from the first package that declares it: npm may nest a copy in one workspace only.
    const names = new Map<string, string>();
    for (const from of new Set([...dirs, root])) {
      const json = packageJson.read(from);
      for (const deps of [json?.dependencies, json?.devDependencies, json?.peerDependencies]) {
        for (const name of Object.keys(deps ?? {})) {
          const dir = names.has(name) ? undefined : installedDir(from, name);
          if (dir !== undefined) {
            names.set(name, dir);
          }
        }
      }
    }
    return [...names]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([pkg, dir]) => this._declaredBy(pkg, dir));
  }

  find(all: readonly Contribution[], command: string, kind?: string): Contribution | undefined {
    // A word of a kind has one owner, whatever commands its parts belong to.
    const [first, second] = all.filter((c) =>
      kind === undefined ? c.kind === undefined && c.command === command : c.kind === kind,
    );
    if (first !== undefined && second !== undefined) {
      const line = kind === undefined ? lineOf(command) : `the kind ${kind}`;
      throw new DeveloperError(
        'leyyo.cli.contribution-clash',
        `${first.pkg} and ${second.pkg} both bring ${line}`,
        {
          word: kind ?? command,
          packages: [first.pkg, second.pkg],
          hint: 'A word has one owner, under every command: from two packages it could mean two sets of things, and removing one of them would take half of its commands away.',
          fix: 'Remove one of the two packages, or name the workspace that has only one: -w <workspace>.',
        },
      );
    }
    return first?.command === command ? first : undefined;
  }

  missing(command: string, kind?: string): DeveloperError | undefined {
    const pkg = KNOWN.find((k) => k.command === command && k.kind === kind)?.pkg;
    const line = lineOf(command, kind);
    return pkg === undefined
      ? undefined
      : new DeveloperError(
          'leyyo.cli.contribution-missing',
          `${line} comes with ${pkg}, which this project does not have`,
          {
            command: line,
            package: pkg,
            hint: 'What loads the code of the project comes with the package of its capability, from the project itself (the leyyo rule prd.4.2); the CLI keeps none of its own.',
            fix: `Add it as a development dependency: leyyo add ${pkg} --dev, then run ${line} again.`,
          },
        );
  }

  parse(contribution: Contribution, args: readonly string[]): ContributionArgs {
    const words: string[] = [];
    const options: Record<string, string | true> = {};
    for (let at = 0; at < args.length; at++) {
      const arg = args[at] ?? '';
      if (arg === '--') {
        words.push(...args.slice(at + 1));
        break;
      }
      if (!arg.startsWith('-') || arg === '-') {
        words.push(arg);
        continue;
      }
      const [name = '', ...rest] = arg.replace(/^--/, '').split('=');
      const option =
        (Object.hasOwn(contribution.options, name) ? contribution.options[name] : undefined) ??
        (contribution.shared.includes(name) ? SHARED[name] : undefined);
      if (option === undefined) {
        throw this._unknownOption(contribution, arg.split('=')[0] ?? arg);
      }
      const given = rest.length === 0 ? undefined : rest.join('=');
      if (option.value !== undefined) {
        const next = given ?? args[++at];
        if (next === undefined || next === '' || (given === undefined && next.startsWith('--'))) {
          throw this._valueMismatch(contribution, `--${name} needs a value: ${option.value}`, name);
        }
        options[name] = next;
      } else if (given === undefined || given === 'true') {
        options[name] = true;
      } else if (given !== 'false') {
        throw this._valueMismatch(contribution, `--${name} takes no value`, name);
      }
    }
    if (words.length > 0 && contribution.usage === undefined) {
      const line = lineOf(contribution.command);
      throw new DeveloperError(
        'leyyo.cli.unexpected-word',
        `${line} takes no word: ${words.join(' ')}`,
        {
          command: line,
          words,
          hint: 'A word the command does not take is refused, as it would be ignored.',
          fix: `Leave it out; ${line} --help shows what the command takes.`,
        },
      );
    }
    return { words, options };
  }

  run(shell: Shell, contribution: Contribution, run: ContributionRun): void {
    this._check(contribution);
    if (run.isBuild) {
      shell.run('npm', ['run', 'build'], run.root);
    }
    const definitions = run.dirs.flatMap((dir) =>
      readManifest(dir).entries.map((e) => ({ kind: e.kind, name: e.name, dir, file: e.file })),
    );
    const own = (packageJson.read(run.dirs.length === 1 ? (run.dirs[0] ?? run.root) : run.root) ??
      {}) as Readonly<Record<string, unknown>>;
    const project = Object.fromEntries(
      ['name', 'version', 'description']
        .filter((k) => typeof own[k] === 'string')
        .map((k) => [k, own[k]]),
    );
    const request: CliRequest = {
      contract: CLI_CONTRACT,
      command: contribution.command,
      ...(contribution.kind === undefined ? {} : { kind: contribution.kind }),
      words: run.words,
      options: run.options,
      definitions,
      project,
      ...(run.result === undefined ? {} : { result: run.result }),
    };
    const file = this.file(run.root);
    fs.writeFileSync(file, JSON.stringify(request));
    try {
      // What a package brings (a doc server, a watcher) runs as long as it needs.
      shell.run(process.execPath, [contribution.entry, file], run.root, process.env, NO_TIMEOUT);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  file(root: string): string {
    const folder = path.join(root, 'node_modules', '.cache', 'leyyo');
    fs.mkdirSync(folder, { recursive: true });
    const now = Date.now();
    for (const name of fs.readdirSync(folder)) {
      const old = path.join(folder, name);
      // A file another run removes at the same time has no stat; it is gone either way.
      const mtimeMs = fs.statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? now;
      if (name.startsWith('cli-request-') && now - mtimeMs >= REQUEST_STALE_MS) {
        fs.rmSync(old, { force: true });
      }
    }
    return path.join(folder, `cli-request-${String(process.pid)}-${randomUUID()}.json`);
  }

  /** What the package.json of an installed package declares; other than declared, it is left out. */
  private _declaredBy(pkg: string, dir: string): Contribution[] {
    const leyyo = dependencyFile.read(dir, 'package.json')?.['leyyo'];
    const cli = isObject(leyyo) && isObject(leyyo['cli']) ? leyyo['cli'] : undefined;
    if (typeof cli?.['entry'] !== 'string') {
      return [];
    }
    const { entry, commands, kinds } = cli as Partial<CliDeclaration> & { entry: string };
    const file = path.join(dir, entry);
    const read = (command: string, kind: string | undefined, spec: unknown): Contribution[] => {
      if (!isObject(spec)) {
        return [];
      }
      const { contract, summary, description, options } = spec as Partial<CliPartDeclaration>;
      const line = typeof summary === 'string' ? summary : `(${pkg})`;
      return [
        {
          command,
          ...(kind === undefined ? {} : { kind }),
          pkg,
          entry: file,
          contract: typeof contract === 'number' ? contract : undefined,
          summary: line,
          description: typeof description === 'string' ? description : line,
          ...(typeof spec['usage'] === 'string' ? { usage: spec['usage'] } : {}),
          options: isObject(options) ? options : {},
          shared: textsOf(spec['shared']),
          ...(Array.isArray(spec['reads']) ? { reads: textsOf(spec['reads']) } : {}),
        },
      ];
    };
    return [
      ...Object.entries(commands ?? {}).flatMap(([word, spec]) => read(word, undefined, spec)),
      // A kind is declared once, with a part per command; what the parts share stands beside them.
      ...Object.entries(kinds ?? {}).flatMap(([word, spec]) =>
        // Without a part this CLI knows it still owns its word.
        isObject(spec)
          ? read(isObject(spec.sync) ? 'sync' : '', word, { ...spec, ...(spec.sync ?? {}) })
          : [],
      ),
    ];
  }

  /** Before the entry runs: it and the CLI have to mean the same contract. */
  private _check(contribution: Contribution): void {
    const { contract, pkg } = contribution;
    const line = lineOf(contribution.command, contribution.kind);
    if (contract !== CLI_CONTRACT) {
      const isNewer = contract !== undefined && contract > CLI_CONTRACT;
      throw new DeveloperError(
        'leyyo.cli.contribution-contract',
        `${line} of ${pkg} is written for ${contract === undefined ? 'no' : `the ${isNewer ? 'newer' : 'older'}`} contract of the CLI${contract === undefined ? '' : ` ${String(contract)}`}; this CLI has ${String(CLI_CONTRACT)}`,
        {
          command: line,
          package: pkg,
          contract,
          hint: 'The CLI and the package release on their own; what one of them does not know is refused, never skipped.',
          fix: isNewer
            ? 'Update the CLI: npm install -g @leyyo/cli-runner@latest.'
            : `Update the package: leyyo update, or leyyo add ${pkg}@latest --dev.`,
        },
      );
    }
    const taken = Object.keys(contribution.options).filter((o) => Object.hasOwn(SHARED, o));
    if (taken.length > 0) {
      throw new DeveloperError(
        'leyyo.cli.contribution-options',
        `${line} of ${pkg} describes the shared option --${taken.join(', --')} as its own`,
        {
          command: line,
          package: pkg,
          options: taken,
          hint: 'A shared option means the same in every command (the leyyo rule cli.4.3).',
          fix: `Name it in "shared" of leyyo.cli in the package.json of ${pkg}, without a description.`,
        },
      );
    }
  }

  private _unknownOption(contribution: Contribution, flag: string): DeveloperError {
    const line = lineOf(contribution.command);
    const isShared = Object.hasOwn(SHARED, flag.replace(/^--/, ''));
    return new DeveloperError('leyyo.cli.unknown-flag', `${line} takes no ${flag}`, {
      command: contribution.command,
      flag,
      package: contribution.pkg,
      flags: [...Object.keys(contribution.options), ...contribution.shared].map((f) => `--${f}`),
      hint: 'A flag the command does not know is refused before it does anything: ignored, a --dry-run would write for real.',
      fix: isShared
        ? `${line} does not support ${flag}; leave it out.`
        : `Correct the flag or leave it out; ${line} --help shows the ones it takes. A word that starts with a dash goes after --.`,
    });
  }

  private _valueMismatch(
    contribution: Contribution,
    message: string,
    option: string,
  ): DeveloperError {
    const line = lineOf(contribution.command);
    return new DeveloperError('leyyo.cli.option-value', `${line}: ${message}`, {
      command: contribution.command,
      option: `--${option}`,
      hint: 'The value stands after the option or after =: --out file.json, --out=file.json.',
      fix: `${line} --help shows the options with their values.`,
    });
  }
}

/** What the packages of a project bring to the CLI. */
export const contributions: Contributions = new ContributionsImpl();
