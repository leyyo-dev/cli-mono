import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ts } from 'ts-morph';
import { logger } from '@leyyo/core';
import { CliCommandError } from '../cli-command.error.ts';
import type { Shell } from '../shell.ts';
import { compareSemver, readPackage, satisfies } from './version.ts';
import { registryArgs } from './registry-args.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('Floors'));

/** How long a registry may take to answer one question about a dependency: 60 seconds. */
const REGISTRY_TIMEOUT_MS = 60_000;

/** The version of the layout of a cached export list; another one is read again. */
const CACHE_VERSION = 1;

/** The names an entry of a package exports, read from its declaration files. */
interface EntryExports {
  /** Every exported name: values and types. */
  readonly names: readonly string[];
  /**
   * The packages it re-exports everything of (`export * from '@x/y'`); their names are not in
   * `names`, so a name missing there may still be exported.
   */
  readonly open: readonly string[];
}

/** The export lists of a package version, by entry (`.`, `./testing`). */
type PackageExports = Readonly<Record<string, EntryExports>>;

/** A name a package imports that the lowest version its range accepts does not export. */
interface FloorProblem {
  /** The importing package (`@leyyo/cache`). */
  readonly package: string;
  /** Its package.json, relative to the root of the project. */
  readonly file: string;
  /** The dependency (`@leyyo/core`) and where the range is (`peerDependencies`). */
  readonly dependency: string;
  readonly kind: 'dependencies' | 'peerDependencies';
  readonly range: string;
  /** The lowest registry version the range accepts; `undefined` when none does. */
  readonly floor: string | undefined;
  /** The entry the names are imported from (`.`, `./testing`). */
  readonly entry: string;
  /** The names that version does not export. */
  readonly missing: readonly string[];
  /** The range to write: `^` of the installed version the build used, when it has them. */
  readonly raiseTo: string | undefined;
}

/** A package of the project to check: its folder (with `package.json` and `src`). */
interface FloorTarget {
  readonly dir: string;
}

/** Options of `check`. */
interface FloorCheckOptions {
  /** The registry the lowest versions are read from. */
  readonly url: string;
  /** Where the export lists are kept; `~/.cache/leyyo/exports` (`$XDG_CACHE_HOME`) by default. */
  readonly cacheDir?: string;
}

/**
 * The release check of the floors of ranges (common-1595): for every `@leyyo/*` dependency or
 * peer of a package (and those of its own scope), every name the package imports from it must
 * exist in the lowest version its range accepts. A rename shipped without raising the floor makes
 * an application whose lock holds an older version break at start after an upgrade (Y5-08).
 *
 * The export list of a version comes from the declaration files of its registry tarball
 * (`npm pack`, read with the TypeScript checker, so `export *` and `export type *` count), and is
 * cached on disk by `name@version`: a published version never changes.
 */
export interface FloorCheck {
  /**
   * The names the sources of a package (`src/**`, tests and assets left out) import or re-export
   * from the packages `isWanted` accepts, by specifier (`@leyyo/core`, `@leyyo/core/testing`).
   * A default import is `default`; a namespace import (`import * as x`) names nothing.
   */
  importsOf(srcDir: string, isWanted: (name: string) => boolean): Map<string, Set<string>>;
  /** The export lists of `name@version` from the registry, cached. */
  exportsOf(
    shell: Shell,
    cwd: string,
    name: string,
    version: string,
    options: FloorCheckOptions,
  ): PackageExports;
  /** The export lists of an unpacked package folder (with its `package.json`). */
  exportsOfDir(dir: string): PackageExports;
  /** The problems of the packages; none when every floor exports what is imported. */
  check(
    shell: Shell,
    root: string,
    targets: readonly FloorTarget[],
    options: FloorCheckOptions,
  ): FloorProblem[];
}

class FloorCheckImpl implements FloorCheck {
  importsOf(srcDir: string, isWanted: (name: string) => boolean): Map<string, Set<string>> {
    const found = new Map<string, Set<string>>();
    for (const file of this._sources(srcDir)) {
      const source = ts.createSourceFile(
        file,
        fs.readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
        false,
      );
      for (const statement of source.statements) {
        const names = this._namesOf(statement);
        if (names === undefined || !isWanted(this._packageOf(names.specifier))) {
          continue;
        }
        let set = found.get(names.specifier);
        if (set === undefined) {
          set = new Set();
          found.set(names.specifier, set);
        }
        names.names.forEach((n) => set.add(n));
      }
    }
    return found;
  }

  exportsOf(
    shell: Shell,
    cwd: string,
    name: string,
    version: string,
    options: FloorCheckOptions,
  ): PackageExports {
    const cacheDir = options.cacheDir ?? this._defaultCacheDir();
    const file = path.join(cacheDir, `${name.replace('/', '+')}@${version}.json`);
    try {
      const cached = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        version?: number;
        entries?: PackageExports;
      };
      if (cached.version === CACHE_VERSION && cached.entries !== undefined) {
        return cached.entries;
      }
    } catch {
      // Not cached yet, or a broken file: read it again.
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-floors-'));
    try {
      const output = shell.capture(
        'npm',
        [
          'pack',
          `${name}@${version}`,
          ...registryArgs(name, options.url),
          '--pack-destination',
          tmp,
          '--json',
          '--loglevel',
          'error',
        ],
        cwd,
        REGISTRY_TIMEOUT_MS,
      );
      const packed = JSON.parse(output) as readonly { readonly filename?: string }[];
      const tarball = packed[0]?.filename;
      if (tarball === undefined) {
        throw new CliCommandError({ command: `npm pack ${name}@${version}`, project: cwd });
      }
      shell.capture('tar', ['-xzf', path.join(tmp, path.basename(tarball)), '-C', tmp], tmp);
      const entries = this.exportsOfDir(path.join(tmp, 'package'));
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify({ version: CACHE_VERSION, entries })}\n`);
      return entries;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  exportsOfDir(dir: string): PackageExports {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      readonly exports?: unknown;
      readonly types?: string;
      readonly typings?: string;
      readonly main?: string;
    };
    const entries: Record<string, EntryExports> = {};
    for (const [entry, typesFile] of this._typeEntries(pkg)) {
      const full = path.join(dir, typesFile);
      if (fs.existsSync(full)) {
        entries[entry] = this._exportsOfFile(full);
      }
    }
    return entries;
  }

  check(
    shell: Shell,
    root: string,
    targets: readonly FloorTarget[],
    options: FloorCheckOptions,
  ): FloorProblem[] {
    const problems: FloorProblem[] = [];
    const versionsByName = new Map<string, readonly string[]>();
    for (const target of targets) {
      const pkg = readPackage(path.join(target.dir, 'package.json'));
      const name = pkg?.name;
      if (pkg === undefined || name === undefined) {
        continue;
      }
      const scopes = new Set(['@leyyo', name.startsWith('@') ? name.split('/')[0] : '@leyyo']);
      const ranges = new Map<string, { range: string; kind: FloorProblem['kind'] }>();
      for (const kind of ['dependencies', 'peerDependencies'] as const) {
        for (const [dep, range] of Object.entries(pkg[kind] ?? {})) {
          if (scopes.has(dep.split('/')[0] ?? '') && dep !== name) {
            ranges.set(dep, { range, kind });
          }
        }
      }
      if (ranges.size === 0) {
        continue;
      }
      const imports = this.importsOf(path.join(target.dir, 'src'), (dep) => ranges.has(dep));
      const file = path.relative(root, path.join(target.dir, 'package.json')).split(path.sep);
      for (const [specifier, names] of imports) {
        const dep = this._packageOf(specifier);
        const use = ranges.get(dep);
        if (use === undefined || names.size === 0) {
          continue;
        }
        let versions = versionsByName.get(dep);
        if (versions === undefined) {
          versions = this._versionsOf(shell, root, dep, options.url);
          versionsByName.set(dep, versions);
        }
        const floor = versions.find((v) => satisfies(v, use.range));
        const installed = this._installedVersion(root, target.dir, dep);
        const entry = specifier === dep ? '.' : `.${specifier.slice(dep.length)}`;
        const base = {
          package: name,
          file: file.join('/'),
          dependency: dep,
          kind: use.kind,
          range: use.range,
          entry,
          raiseTo:
            installed === undefined || !satisfies(installed, use.range)
              ? undefined
              : `^${installed}`,
        };
        if (floor === undefined) {
          // A package of the project released in the same run: its floor is this release.
          if (installed !== undefined && satisfies(installed, use.range)) {
            log.info('floor released together, not read', { package: name, dependency: dep });
            continue;
          }
          problems.push({ ...base, floor: undefined, missing: [...names].sort() });
          continue;
        }
        const exported = this.exportsOf(shell, root, dep, floor, options)[entry];
        const missing =
          exported === undefined
            ? [...names]
            : [...names].filter((n) => !exported.names.includes(n));
        if (missing.length === 0) {
          continue;
        }
        if (exported !== undefined && exported.open.length > 0) {
          log.warn('names not found in the floor, which re-exports other packages', {
            package: name,
            dependency: `${dep}@${floor}`,
            names: missing,
            open: exported.open,
          });
          continue;
        }
        problems.push({ ...base, floor, missing: missing.sort() });
      }
    }
    return problems;
  }

  /** The source files of a package: `.ts`, `.mts`, `.cts`, `.tsx`; tests and assets left out. */
  private _sources(srcDir: string): string[] {
    if (!fs.existsSync(srcDir)) {
      return [];
    }
    return fs
      .readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
      .filter(
        (f) =>
          /\.(m|c)?tsx?$/.test(f) &&
          !/\.d\.(m|c)?ts$/.test(f) &&
          !/\.(test|spec)\.(m|c)?tsx?$/.test(f) &&
          !f.split(path.sep).includes('assets'),
      )
      .map((f) => path.join(srcDir, f));
  }

  /** What an import or export statement names from a package; `undefined` for others. */
  private _namesOf(
    statement: ts.Statement,
  ): { readonly specifier: string; readonly names: readonly string[] } | undefined {
    const specifier =
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : undefined;
    if (specifier === undefined || specifier.startsWith('.') || specifier.startsWith('node:')) {
      return undefined;
    }
    const names: string[] = [];
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.name !== undefined) {
        names.push('default');
      }
      const bindings = clause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        names.push(...bindings.elements.map((e) => (e.propertyName ?? e.name).text));
      }
    } else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause !== undefined && ts.isNamedExports(clause)) {
        names.push(...clause.elements.map((e) => (e.propertyName ?? e.name).text));
      }
    }
    return { specifier, names };
  }

  /** The package of a specifier: `@leyyo/core/testing` -> `@leyyo/core`. */
  private _packageOf(specifier: string): string {
    const parts = specifier.split('/');
    return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
  }

  /**
   * The declaration file of each entry of a package.json: the `types` condition of `exports`
   * (nested conditions too), else the `.d.ts` beside its JavaScript; without `exports`, `types`,
   * `typings` or `main`.
   */
  private _typeEntries(pkg: {
    readonly exports?: unknown;
    readonly types?: string;
    readonly typings?: string;
    readonly main?: string;
  }): [string, string][] {
    const dtsOf = (js: string): string => js.replace(/\.(m|c)?js$/, '.d.$1ts');
    const typesOf = (value: unknown): string | undefined => {
      if (typeof value === 'string') {
        return value.endsWith('.ts') ? value : dtsOf(value);
      }
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined;
      }
      const conditions = value as Record<string, unknown>;
      const types = conditions['types'];
      if (typeof types === 'string') {
        return types;
      }
      for (const [key, inner] of Object.entries(conditions)) {
        // A condition for the sources of a monorepo is not in the tarball.
        if (key.startsWith('@')) {
          continue;
        }
        const found = typesOf(inner);
        if (found !== undefined) {
          return found;
        }
      }
      return undefined;
    };
    const { exports } = pkg;
    if (typeof exports === 'object' && exports !== null && !Array.isArray(exports)) {
      const map = exports as Record<string, unknown>;
      const isSubpaths = Object.keys(map).some((k) => k.startsWith('.'));
      const pairs = isSubpaths ? Object.entries(map) : [['.', map] as const];
      return pairs.flatMap(([entry, value]) => {
        const types = entry.includes('*') ? undefined : typesOf(value);
        return types === undefined ? [] : [[entry, types] as [string, string]];
      });
    }
    if (typeof exports === 'string') {
      return [['.', dtsOf(exports)]];
    }
    const types =
      pkg.types ?? pkg.typings ?? (pkg.main === undefined ? 'index.d.ts' : dtsOf(pkg.main));
    return [['.', types]];
  }

  /** The names a declaration file exports, read by the TypeScript checker. */
  private _exportsOfFile(file: string): EntryExports {
    const program = ts.createProgram([file], {
      noEmit: true,
      skipLibCheck: true,
      types: [],
      allowImportingTsExtensions: true,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ESNext,
    });
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(file);
    const symbol = source === undefined ? undefined : checker.getSymbolAtLocation(source);
    const names = symbol === undefined ? [] : checker.getExportsOfModule(symbol).map((s) => s.name);
    const open = new Set<string>();
    const inside = path.dirname(file);
    for (const sf of program.getSourceFiles()) {
      if (!sf.fileName.startsWith(inside)) {
        continue;
      }
      for (const statement of sf.statements) {
        if (
          ts.isExportDeclaration(statement) &&
          statement.exportClause === undefined &&
          statement.moduleSpecifier !== undefined &&
          ts.isStringLiteral(statement.moduleSpecifier) &&
          !statement.moduleSpecifier.text.startsWith('.')
        ) {
          open.add(statement.moduleSpecifier.text);
        }
      }
    }
    return { names: [...new Set(names)].sort(), open: [...open].sort() };
  }

  /** The versions of a package on the registry, lowest first; none when it does not know it. */
  private _versionsOf(shell: Shell, cwd: string, name: string, url: string): string[] {
    let output: string;
    try {
      output = shell.capture(
        'npm',
        ['view', name, 'versions', '--json', ...registryArgs(name, url), '--loglevel', 'error'],
        cwd,
        REGISTRY_TIMEOUT_MS,
      );
    } catch (e) {
      if (isNotFound(e)) {
        return [];
      }
      throw e;
    }
    const parsed: unknown = JSON.parse(output === '' ? '[]' : output);
    const list: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
    return list
      .filter((v): v is string => typeof v === 'string')
      .sort((a, b) => compareSemver(a, b));
  }

  /** The version of `name` the package resolves from its folder up to the root; else `undefined`. */
  private _installedVersion(root: string, dir: string, name: string): string | undefined {
    for (let at = path.resolve(dir); ; at = path.dirname(at)) {
      const version = readPackage(path.join(at, 'node_modules', name, 'package.json'))?.version;
      if (version !== undefined) {
        return version;
      }
      if (at === path.resolve(root) || path.dirname(at) === at) {
        return undefined;
      }
    }
  }

  private _defaultCacheDir(): string {
    const base = process.env['XDG_CACHE_HOME'] ?? '';
    return path.join(base === '' ? path.join(os.homedir(), '.cache') : base, 'leyyo', 'exports');
  }
}

/** The release check of the floors of ranges. */
export const floorCheck: FloorCheck = new FloorCheckImpl();

/** Whether a failed `npm view` says the registry has no such package or version (`E404`). */
export function isNotFound(e: unknown): boolean {
  const all = [e, ...((e as { $causes?: readonly unknown[] }).$causes ?? [])];
  // The error of the child process carries npm's stderr as a Buffer; ours carry a message.
  const textOf = (v: unknown): string =>
    typeof v === 'string' ? v : Buffer.isBuffer(v) ? v.toString('utf8') : '';
  return all.some((c) => {
    const { stderr, message } = c as { stderr?: unknown; message?: unknown };
    return /\bE404\b|404 Not Found|is not in this registry/i.test(
      `${textOf(stderr)} ${textOf(message)}`,
    );
  });
}
