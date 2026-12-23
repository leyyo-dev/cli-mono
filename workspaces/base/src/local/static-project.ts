import fs from 'node:fs';
import path from 'node:path';
import { ConfigKeyCaseItems, deployEnvironment, type ConfigKeyCase } from '@leyyo/core';
import { installedDir, MANIFEST_FILE, readManifest, type Manifest } from '@leyyo/cli-manifest';
import { ts } from 'ts-morph';
import { readEnv } from './dev-env.ts';
import { entryImports } from './entry-imports.ts';
import { jsonFile } from './json-file.ts';

/** The variables a question reads, by name. */
type StaticEnv = Readonly<Record<string, string | undefined>>;

/** One place that gives a config key, as far as the files show it. */
export interface ConfigPlace {
  /**
   * The source of `@leyyo/core` it is: the environment of the run, the `.env` of the project, a
   * file of `config/`, or a `config.preset(...)` in code.
   */
  readonly kind: 'env' | 'env-file' | 'config-file' | 'preset';
  /**
   * Where it is written: `.env:3`, `config/default.json`, `src/company.ts:4`,
   * `@acme/base/dist/index.js:1`; `the environment` for a variable of the run.
   */
  readonly file: string;
  /**
   * Of a value a config file gives by section path: the path of the section and the config key
   * below it, as `@leyyo/core` names it (`mrp.work-orders.timeout` of
   * `{ "mrp.work-orders": { "timeout": 34 } }`). Missing for a flat key.
   */
  readonly path?: string;
  /** The value as written; `undefined` when the code computes it (`KEY: proxies()`). */
  readonly value: string | undefined;
  /**
   * Whether it travels with the application: a config file and a preset do, the environment of
   * the run and `.env` (ignored by git, never deployed) do not.
   */
  readonly isShipped: boolean;
  /** A preset with `{ isFixed: true }`: it stands over the environment and the files. */
  readonly isFixed?: true;
  /** The environment whose file it is (`production` of `config/production.json`). */
  readonly environment?: string;
}

/** What the files of a project say of one config key. */
export interface StaticConfig {
  readonly key: string;
  /** Every place that gives it, the strongest first (the order of `config.load` of `@leyyo/core`). */
  readonly places: readonly ConfigPlace[];
  /**
   * The value the application would read as far as the files show: of the strongest place that
   * holds for the environment of the run; `undefined` when none gives it or its value is computed.
   */
  readonly value: string | undefined;
  /**
   * The sources of the project that cannot be read without running the application, as phrases:
   * a `config.preset(...)` whose values are not written out, a config file with a value by a
   * section path or a config key that no manifest names, own config sources, a config package.
   * While there is one, a key no place gives is "not seen statically", never "missing".
   */
  readonly unread: readonly string[];
  /**
   * Why `value` may not be what the application reads: `unread`, a computed value, a file of
   * another environment that gives the key.
   */
  readonly doubts: readonly string[];
}

/** One key of a `config.preset({ ... })` call. */
export interface PresetEntry {
  readonly key: string;
  /** The value as written; `undefined` when it is computed. */
  readonly value: string | undefined;
  /** The file and line: `src/company.ts:4`. */
  readonly file: string;
  readonly isFixed: boolean;
}

/** The presets of some files: their keys, and the calls whose keys cannot be read. */
export interface PresetScan {
  readonly entries: readonly PresetEntry[];
  /** The calls whose values are not written out, as phrases. */
  readonly unread: readonly string[];
}

/** How a project loads a package or a module of one. */
export interface PackageUsage {
  /** A source of the project imports it, or a package of the project's dependency tree brings it. */
  readonly by: 'source' | 'package';
  /**
   * For `package`: the packages from a dependency of the project to the one that brings it
   * (`['@acme/base']`, `['@acme/base', '@leyyo/caller-limit']`).
   */
  readonly via: readonly string[];
}

/**
 * What `leyyo doctor` knows of a project without running it (common-2069): the value of a config
 * key from every static config source of `@leyyo/core`, and whether a package is loaded, also
 * through another package. Every check of doctor that reads a config key or asks "is package X
 * used" asks here, so they all see the same sources.
 */
export interface StaticProject {
  /**
   * The places that give `key` in the project in `dir`: `env` (the variables of the run), its
   * `.env`, the files of `config/` (the flat key, and a value by section path that the config
   * sections of the manifests map to it), and the `config.preset(...)` calls of its sources and
   * of the leyyo packages of its dependency tree.
   */
  config(dir: string, key: string, env?: StaticEnv): StaticConfig;
  /**
   * Runs `work` with one reading of every project it asks about: the dependency tree, the
   * sources, the presets, the config files and the manifests are read once per project, however
   * many keys and packages are asked. Nothing is kept after `work`: the next run reads the files
   * again. Without it every question reads them anew.
   */
  share<T>(work: () => T): T;
  /** The `config.preset(...)` calls of the sources of the project in `dir` (`src`, no tests). */
  presets(dir: string): PresetScan;
  /**
   * How the project in `dir` loads `name`, a package (`@leyyo/caller-ip`) or a module of one
   * (`@leyyo/platform/fly`); `undefined` when nothing shows it. `sources` are the texts of its
   * source files.
   * - a source imports it (a type import loads nothing);
   * - a package: another package brings it through its `dependencies` or `peerDependencies`,
   *   from a dependency of the project that a source imports;
   * - a module of a package: the code of a leyyo package of the dependency tree imports it.
   */
  usage(dir: string, name: string, sources: readonly string[]): PackageUsage | undefined;
}

/** A package of the dependency tree of a project. */
interface TreePackage {
  readonly name: string;
  /** Its folder, links resolved. */
  readonly dir: string;
  readonly json: Readonly<Record<string, unknown>>;
  /** The packages of the tree that depend on it; `''` is the project. */
  readonly dependants: string[];
}

/** A file of `config/` as it is read: its values, and what they give by section path. */
interface ConfigFile {
  /** `default`, or the environment of the file (`production`). */
  readonly name: string;
  /** `config/default.json`. */
  readonly file: string;
  readonly values: Readonly<Record<string, unknown>>;
}

/** A value a config file gives by section path, mapped to the environment key it fills. */
interface PathValue {
  readonly key: string;
  /** `<path>.<config key>`. */
  readonly path: string;
  readonly value: unknown;
}

/** The `@ConfigKey` fields of the config sections with one path, over every manifest. */
interface PathSection {
  /** The environment key of each config key that is written out. */
  readonly byKey: Map<string, string | undefined>;
  /** The fields whose key is their name in the key case of the application. */
  readonly byName: { readonly name: string; readonly env: string | undefined }[];
}

const CORE = '@leyyo/core';
/** The packages that give config values while running (leyyo/app-mono): `@leyyo/app-config*`. */
const CONFIG_PACKAGE = /^@leyyo\/app-config(-|$)/;
const ENV_FILE = '.env';
const CONFIG_DIR = 'config';
const CODE = /\.(ts|mts|js|mjs|cjs)$/;

class StaticProjectImpl implements StaticProject {
  /** What the running `share` has read, by what it is; `undefined` outside one. */
  private _run: Map<string, unknown> | undefined;

  config(dir: string, key: string, env: StaticEnv = process.env): StaticConfig {
    const unread: string[] = [];
    const own = this.presets(dir);
    const tree = this._tree(dir);
    const foreign = this._packagePresets(tree, key);
    unread.push(...own.unread);
    const presets = [...own.entries, ...foreign]
      .filter((e) => e.key === key)
      .map((e): ConfigPlace => ({
        kind: 'preset',
        file: e.file,
        value: e.value,
        isShipped: true,
        ...(e.isFixed ? { isFixed: true as const } : {}),
      }));
    const current = deployEnvironment({ ...env });
    const files = this._configFiles(dir, key, current);
    unread.push(...this._unmapped(dir));
    const fromEnv = env[key];
    const places: ConfigPlace[] = [
      ...presets.filter((p) => p.isFixed === true),
      ...(fromEnv !== undefined && fromEnv !== ''
        ? [{ kind: 'env' as const, file: 'the environment', value: fromEnv, isShipped: false }]
        : []),
      ...this._envFile(dir, key),
      ...files,
      ...presets.filter((p) => p.isFixed !== true),
    ];
    unread.push(...this._ownSources(dir));
    const remote = [...tree.keys()].filter((name) => CONFIG_PACKAGE.test(name)).sort();
    if (remote.length > 0) {
      unread.push(`a config package (${remote.join(', ')}) gives values while running`);
    }
    const holding = places.find((p) => p.environment === undefined || p.environment === current);
    const others = places.filter((p) => p !== holding && p.environment !== undefined);
    const doubts = [
      ...unread,
      ...(holding !== undefined && holding.value === undefined
        ? [`${holding.file} gives ${key} a value that is not written out`]
        : []),
      ...others
        .filter((p) => p.environment !== current)
        .map((p) => `${p.file} gives ${key} for the environment ${p.environment ?? ''}`),
    ];
    return { key, places, value: holding?.value, unread, doubts };
  }

  presets(dir: string): PresetScan {
    return this._once(`presets:${dir}`, () => {
      const entries: PresetEntry[] = [];
      const unread: string[] = [];
      for (const source of this._sources(dir)) {
        this._presetsOf(source.text, source.file, entries, unread);
      }
      return { entries, unread };
    });
  }

  share<T>(work: () => T): T {
    if (this._run !== undefined) {
      return work();
    }
    this._run = new Map();
    try {
      return work();
    } finally {
      this._run = undefined;
    }
  }

  /** `read()`, once per `share` for one `name`; outside a `share`, every time. */
  private _once<T>(name: string, read: () => T): T {
    if (this._run === undefined) {
      return read();
    }
    if (!this._run.has(name)) {
      this._run.set(name, read());
    }
    return this._run.get(name) as T;
  }

  /** The sources of the project that set config sources of their own (`useSources`), as phrases. */
  private _ownSources(dir: string): readonly string[] {
    return this._once(`own-sources:${dir}`, () =>
      this._sources(dir)
        .filter((s) => s.text.includes('useSources(') && this._calls(s.text, 'useSources'))
        .map((s) => `${s.file} sets config sources of its own (useSources)`),
    );
  }

  usage(dir: string, name: string, sources: readonly string[]): PackageUsage | undefined {
    if (sources.some((text) => entryImports.loads(text, name))) {
      return { by: 'source', via: [] };
    }
    const tree = this._tree(dir);
    const owner = this._packageOf(name);
    if (owner === name) {
      const via = this._chainTo(tree, name, sources);
      return via === undefined ? undefined : { by: 'package', via };
    }
    for (const pkg of this._leyyoPackages(tree)) {
      if (pkg.name === owner) {
        continue;
      }
      const loads = this._codeOf(pkg).some(
        (code) => code.text.includes(name) && this._loads(code.text, name),
      );
      if (loads) {
        return { by: 'package', via: [...(this._chainTo(tree, pkg.name) ?? []), pkg.name] };
      }
    }
    return undefined;
  }

  /** The package of a specifier: `@leyyo/platform` of `@leyyo/platform/fly`. */
  private _packageOf(name: string): string {
    return name
      .split('/')
      .slice(0, name.startsWith('@') ? 2 : 1)
      .join('/');
  }

  /**
   * The packages the project in `dir` runs with: its `dependencies` and `peerDependencies`, and
   * theirs, as far as they are installed; by name, each with the packages that depend on it.
   */
  private _tree(dir: string): Map<string, TreePackage> {
    return this._once(`tree:${dir}`, () => this._readTree(dir));
  }

  private _readTree(dir: string): Map<string, TreePackage> {
    const tree = new Map<string, TreePackage>();
    const queue: { readonly from: string; readonly dependant: string; readonly name: string }[] =
      this._needsOf(jsonFile.read(path.join(dir, 'package.json')) ?? {}).map((name) => ({
        from: dir,
        dependant: '',
        name,
      }));
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const known = tree.get(next.name);
      if (known !== undefined) {
        if (!known.dependants.includes(next.dependant)) {
          known.dependants.push(next.dependant);
        }
        continue;
      }
      const installed = installedDir(next.from, next.name) ?? installedDir(dir, next.name);
      const json = installed === undefined ? undefined : jsonFile.read(`${installed}/package.json`);
      if (installed === undefined || json === undefined) {
        continue;
      }
      const real = fs.realpathSync(installed);
      tree.set(next.name, { name: next.name, dir: real, json, dependants: [next.dependant] });
      queue.push(
        ...this._needsOf(json).map((name) => ({ from: real, dependant: next.name, name })),
      );
    }
    return tree;
  }

  /** The names a package needs to run: its `dependencies` and `peerDependencies`. */
  private _needsOf(json: Readonly<Record<string, unknown>>): string[] {
    return ['dependencies', 'peerDependencies'].flatMap((kind) =>
      Object.keys((json[kind] ?? {}) as Record<string, unknown>),
    );
  }

  /**
   * The packages from a dependency of the project to a dependant of `name`, the shortest way;
   * `undefined` when only the project itself depends on it. With `sources`, the first of them
   * is a dependency that a source imports (itself or a module of it): a dependency nothing
   * imports loads nothing.
   */
  private _chainTo(
    tree: ReadonlyMap<string, TreePackage>,
    name: string,
    sources?: readonly string[],
  ): string[] | undefined {
    const isLoaded = (root: string): boolean =>
      sources === undefined ||
      sources.some((text) => entryImports.loads(text, root) || this._loadsModuleOf(text, root));
    const queue: string[][] = (tree.get(name)?.dependants ?? [])
      .filter((d) => d !== '')
      .map((d) => [d]);
    const visited = new Set<string>([name]);
    for (let chain = queue.shift(); chain !== undefined; chain = queue.shift()) {
      const [first = ''] = chain;
      if (visited.has(first)) {
        continue;
      }
      visited.add(first);
      const dependants = tree.get(first)?.dependants ?? [];
      if (dependants.includes('') && isLoaded(first)) {
        return chain;
      }
      queue.push(...dependants.filter((d) => d !== '').map((d) => [d, ...chain]));
    }
    return undefined;
  }

  /** Whether `text` loads a module below the package `root` (`@acme/base/setup`). */
  private _loadsModuleOf(text: string, root: string): boolean {
    const quoted = root.replace(/[/.@-]/g, '\\$&');
    return new RegExp(
      `^\\s*(import\\s+|(import|export)\\s+(?!type\\b)[^;]*?\\bfrom\\s+)['"]${quoted}/`,
      'm',
    ).test(text);
  }

  /** The packages of the tree that can call the core: `@leyyo/core` among what they need. */
  private _leyyoPackages(tree: ReadonlyMap<string, TreePackage>): TreePackage[] {
    return [...tree.values()].filter((p) => this._needsOf(p.json).includes(CORE));
  }

  /** The presets of the leyyo packages of the tree that name `key`. */
  private _packagePresets(tree: ReadonlyMap<string, TreePackage>, key: string): PresetEntry[] {
    const entries: PresetEntry[] = [];
    for (const pkg of this._leyyoPackages(tree)) {
      for (const code of this._codeOf(pkg)) {
        if (code.text.includes(key)) {
          entries.push(
            ...this._once(`package-presets:${pkg.dir}:${code.file}`, () => {
              const found: PresetEntry[] = [];
              // A call of a package whose values are not written out is the package's business.
              this._presetsOf(code.text, `${pkg.name}/${code.file}`, found, []);
              return found;
            }),
          );
        }
      }
    }
    return entries;
  }

  /** The code of an installed package: its build (`dist`), else its sources (`src`, a link). */
  private _codeOf(pkg: TreePackage): { file: string; text: string }[] {
    return this._once(`code:${pkg.dir}`, () => {
      const folder = ['dist', 'src'].find((f) => fs.existsSync(path.join(pkg.dir, f)));
      return folder === undefined ? [] : this._read(pkg.dir, path.join(pkg.dir, folder));
    });
  }

  /** The sources of a project: the code of `src`, without tests. */
  private _sources(dir: string): { file: string; text: string }[] {
    return this._once(`sources:${dir}`, () => this._read(dir, path.join(dir, 'src')));
  }

  /** The code files below `folder`, with their path relative to `root`; no tests, no types. */
  private _read(root: string, folder: string): { file: string; text: string }[] {
    if (!fs.existsSync(folder)) {
      return [];
    }
    return fs
      .readdirSync(folder, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((entry) => {
        const file = path.join(folder, entry.name);
        if (entry.isDirectory()) {
          return entry.name === 'node_modules' || entry.name === 'assets'
            ? []
            : this._read(root, file);
        }
        return CODE.test(entry.name) && !/\.(test|d)\.[a-z]+$/.test(entry.name)
          ? [{ file: path.relative(root, file), text: fs.readFileSync(file, 'utf8') }]
          : [];
      });
  }

  /** `key` in the `.env` of the project. */
  private _envFile(dir: string, key: string): ConfigPlace[] {
    const file = path.join(dir, ENV_FILE);
    const lines = this._once(`env-file:${dir}`, () =>
      fs.existsSync(file) ? readEnv(fs.readFileSync(file, 'utf8')) : [],
    );
    return lines
      .filter((line) => line.key === key && line.value !== '')
      .slice(-1)
      .map((line) => ({
        kind: 'env-file' as const,
        file: `${ENV_FILE}:${String(line.line)}`,
        value: line.value,
        isShipped: false,
      }));
  }

  /**
   * `key` in the files of `config/`, as `fileSource` of `@leyyo/core` reads them: the flat key,
   * and a value by section path (`{ "mrp.work-orders": { "timeout": 34 } }`) that a config
   * section of the manifests maps to it. The files of the run are one source to the core
   * (`default.json`, then the file of the environment over it), and in one source the flat key
   * stands over the value by path; so the order is the flat key of the file of the environment,
   * of `default.json`, the value by path of the two, then the files of other environments.
   */
  private _configFiles(dir: string, key: string, current: string | undefined): ConfigPlace[] {
    const places: { readonly rank: number; readonly place: ConfigPlace }[] = [];
    for (const { name, file, values } of this._configJson(dir)) {
      const rank = name === current ? 0 : name === 'default' ? 1 : 4;
      const environment = name === 'default' ? {} : { environment: name };
      const flat = this._textOf(values[key]);
      if (flat !== undefined) {
        places.push({
          rank,
          place: { kind: 'config-file', file, value: flat, isShipped: true, ...environment },
        });
      }
      for (const given of this._pathValues(dir, file, values).mapped) {
        if (given.key === key && this._isGiven(given.value)) {
          places.push({
            rank: rank + 2,
            place: {
              kind: 'config-file',
              file,
              path: given.path,
              value: this._textOf(given.value),
              isShipped: true,
              ...environment,
            },
          });
        }
      }
    }
    // A stable sort: the files stay in their order (the environment, default, the others by name).
    return places.sort((a, b) => a.rank - b.rank).map((p) => p.place);
  }

  /** What the files of `config/` give by section path that no manifest maps to a key, as phrases. */
  private _unmapped(dir: string): readonly string[] {
    return this._configJson(dir).flatMap(
      ({ file, values }) => this._pathValues(dir, file, values).unmapped,
    );
  }

  /**
   * The files of `config/` that the start would read as objects: the one of `default` first,
   * the others by name. A file that is no JSON object gives nothing: the start refuses it
   * (`leyyo.core.config.invalid-file`).
   */
  private _configJson(dir: string): readonly ConfigFile[] {
    return this._once(`config-files:${dir}`, () => {
      const folder = path.join(dir, CONFIG_DIR);
      if (!fs.existsSync(folder)) {
        return [];
      }
      const rank = (name: string): number => (name === 'default' ? 0 : 1);
      return fs
        .readdirSync(folder, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.json'))
        .map((e) => e.name.slice(0, -'.json'.length))
        .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
        .flatMap((name): ConfigFile[] => {
          const file = path.join(CONFIG_DIR, `${name}.json`);
          try {
            const json: unknown = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
            return this._isObject(json) ? [{ name, file, values: json }] : [];
          } catch {
            return [];
          }
        });
    });
  }

  /**
   * The values a config file gives by section path, as `flattenConfig` of `@leyyo/core` reads
   * them (one level: the root key is the path of a section, the keys below it its config keys):
   * `mapped` with the environment key each fills, `unmapped` as phrases for a path no config
   * section of the manifests has and for a key no `@ConfigKey` field of the section is seen to
   * read (an older manifest carries neither).
   */
  private _pathValues(
    dir: string,
    file: string,
    values: Readonly<Record<string, unknown>>,
  ): { readonly mapped: readonly PathValue[]; readonly unmapped: readonly string[] } {
    return this._once(`path-values:${dir}:${file}`, () => {
      const mapped: PathValue[] = [];
      const unmapped: string[] = [];
      const unknown: string[] = [];
      for (const [root, below] of Object.entries(values)) {
        if (!this._isObject(below)) {
          continue;
        }
        const section = this._sections(dir).get(root);
        if (section === undefined) {
          unknown.push(root);
          continue;
        }
        const keyCase = this._keyCase(dir);
        for (const [name, value] of Object.entries(below)) {
          const field = section.byName.find((f) => this._keyOf(f.name, keyCase) === name);
          if (!section.byKey.has(name) && field === undefined) {
            unmapped.push(
              `${file} gives ${root}.${name}, which no @ConfigKey of the section is seen to read`,
            );
            continue;
          }
          const key = section.byKey.has(name) ? section.byKey.get(name) : field?.env;
          if (key !== undefined) {
            mapped.push({ key, path: `${root}.${name}`, value });
          }
        }
      }
      if (unknown.length > 0) {
        unmapped.unshift(
          `${file} gives values by a section path no manifest names (${unknown.join(', ')})`,
        );
      }
      return { mapped, unmapped };
    });
  }

  /**
   * The config sections with a path, by their path: of the project (read from its sources) and
   * of the packages of its dependency tree (a linked one from its sources, an installed one from
   * its `dist/leyyo.manifest.json`). A manifest written before the path was carried has none.
   */
  private _sections(dir: string): ReadonlyMap<string, PathSection> {
    return this._once(`sections:${dir}`, () => {
      const sections = new Map<string, PathSection>();
      const manifests = [
        ...(fs.existsSync(path.join(dir, 'src')) ? [this._scanned(dir)] : []),
        ...[...this._tree(dir).values()].map((pkg) => this._manifestOf(pkg.dir)),
      ];
      for (const entry of manifests.flatMap((m) => m?.entries ?? [])) {
        if (entry.kind !== 'config' || entry.configPath === undefined) {
          continue;
        }
        const section: PathSection = sections.get(entry.configPath) ?? {
          byKey: new Map(),
          byName: [],
        };
        sections.set(entry.configPath, section);
        for (const field of entry.fields ?? []) {
          if (field.isConfigKey !== true) {
            continue;
          }
          const key =
            field.configKey ??
            (entry.keyCase === undefined
              ? undefined
              : this._keyOf(field.name, entry.keyCase as ConfigKeyCase));
          if (key === undefined) {
            section.byName.push({ name: field.name, env: field.env });
          } else {
            section.byKey.set(key, field.env);
          }
        }
      }
      return sections;
    });
  }

  /** The manifest of an installed package: of its sources when it is a link, else the built one. */
  private _manifestOf(dir: string): Manifest | undefined {
    if (!dir.split(path.sep).includes('node_modules') && fs.existsSync(path.join(dir, 'src'))) {
      return this._scanned(dir);
    }
    return this._once(`manifest:${dir}`, () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_FILE), 'utf8')) as Manifest;
      } catch {
        // No manifest, or one that is no JSON: the package names no section.
        return undefined;
      }
    });
  }

  /** The manifest of a package read from its sources; `undefined` when they cannot be read. */
  private _scanned(dir: string): Manifest | undefined {
    return this._once(`scanned:${dir}`, () => {
      try {
        return readManifest(dir);
      } catch {
        return undefined;
      }
    });
  }

  /**
   * The key case of the application for `@ConfigKey()` fields without a name: `keyCase` of a
   * `config.configure({ keyCase: '...' })` of its sources, else `as-is`, the default of
   * `@leyyo/core`.
   */
  private _keyCase(dir: string): ConfigKeyCase {
    return this._once(`key-case:${dir}`, () => {
      for (const source of this._sources(dir)) {
        const found = /\bconfig\s*\.\s*configure\(\s*\{[^}]*\bkeyCase\s*:\s*['"]([a-z-]+)['"]/.exec(
          source.text,
        );
        if (found?.[1] !== undefined && this._isKeyCase(found[1])) {
          return found[1];
        }
      }
      return 'as-is';
    });
  }

  private _isKeyCase(value: string): value is ConfigKeyCase {
    return (ConfigKeyCaseItems as readonly string[]).includes(value);
  }

  /** The key of a field name in a key case, as `@leyyo/core` builds it (`maxBatch` → `max-batch`). */
  private _keyOf(name: string, keyCase: ConfigKeyCase): string {
    if (keyCase === 'as-is') {
      return name;
    }
    const words = name
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
      .split(/[\s_-]+/)
      .filter((w) => w !== '')
      .map((w) => w.toLowerCase());
    const joined = words.join(keyCase === 'kebab' ? '-' : '_');
    return keyCase === 'upper-snake' ? joined.toUpperCase() : joined;
  }

  private _isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  /** Whether a value of a config file gives its key: the core takes a blank text as unset. */
  private _isGiven(value: unknown): boolean {
    return value !== undefined && !(typeof value === 'string' && value.trim() === '');
  }

  /**
   * A value of a config file as the environment would give it: a text, a number or a boolean as
   * it is, a list of them joined by commas; `undefined` for a blank text and anything else.
   */
  private _textOf(value: unknown): string | undefined {
    const isPlain = (v: unknown): v is string | number | boolean =>
      ['string', 'number', 'boolean'].includes(typeof v);
    if (Array.isArray(value) && value.length > 0 && value.every(isPlain)) {
      return value.map(String).join(',');
    }
    return isPlain(value) && this._isGiven(value) ? String(value) : undefined;
  }

  /**
   * The `x.preset({ ... })` calls of a text: their keys with the values written out. A call of
   * `config` whose keys cannot be read (a variable, a spread, a computed name) is noted in
   * `unread`.
   */
  private _presetsOf(text: string, file: string, entries: PresetEntry[], unread: string[]): void {
    if (!text.includes('preset(')) {
      return;
    }
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
    const at = (node: ts.Node): string =>
      `${file}:${String(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)}`;
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'preset'
      ) {
        const [values, options] = node.arguments;
        const isConfig = /(^|\.)config$/.test(node.expression.expression.getText(source));
        if (values !== undefined && ts.isObjectLiteralExpression(values)) {
          const isFixed = this._isFixed(options);
          for (const property of values.properties) {
            const key =
              property.name !== undefined &&
              (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
                ? property.name.text
                : undefined;
            if (key !== undefined && !ts.isSpreadAssignment(property)) {
              const value = ts.isPropertyAssignment(property)
                ? this._literalOf(property.initializer)
                : undefined;
              entries.push({ key, value, file: at(property), isFixed });
            } else if (isConfig) {
              unread.push(`${at(property)} gives config.preset keys that are not written out`);
            }
          }
        } else if (isConfig && values !== undefined) {
          unread.push(`${at(node)} gives config.preset values that are not written out`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  /** Whether the code of `text` calls a method `name` (`config.useSources(...)`). */
  private _calls(text: string, name: string): boolean {
    const source = ts.createSourceFile('code.ts', text, ts.ScriptTarget.Latest, false);
    const visit = (node: ts.Node): boolean =>
      (ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === name) ||
      (ts.forEachChild(node, visit) ?? false);
    return visit(source);
  }

  /** Whether the options of a preset say `isFixed` (anything but `false`). */
  private _isFixed(options: ts.Expression | undefined): boolean {
    if (options === undefined || !ts.isObjectLiteralExpression(options)) {
      return false;
    }
    return options.properties.some(
      (p) =>
        ts.isPropertyAssignment(p) &&
        (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
        p.name.text === 'isFixed' &&
        p.initializer.kind !== ts.SyntaxKind.FalseKeyword,
    );
  }

  /** The value of a literal as the environment would give it; `undefined` for anything else. */
  private _literalOf(value: ts.Expression): string | undefined {
    if (
      ts.isStringLiteral(value) ||
      ts.isNoSubstitutionTemplateLiteral(value) ||
      ts.isNumericLiteral(value)
    ) {
      return value.text;
    }
    if (value.kind === ts.SyntaxKind.TrueKeyword) {
      return 'true';
    }
    return value.kind === ts.SyntaxKind.FalseKeyword ? 'false' : undefined;
  }

  /**
   * Whether the code of a package loads `name`: an import or re-export that is no type, an
   * `import(...)` or a `require(...)`; read from the syntax, so a comment that names it and
   * minified code are both read right.
   */
  private _loads(text: string, name: string): boolean {
    const source = ts.createSourceFile('code.ts', text, ts.ScriptTarget.Latest, false);
    const isName = (node: ts.Node | undefined): boolean =>
      node !== undefined && ts.isStringLiteralLike(node) && node.text === name;
    const visit = (node: ts.Node): boolean => {
      if (ts.isImportDeclaration(node)) {
        return (
          node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword &&
          isName(node.moduleSpecifier)
        );
      }
      if (ts.isExportDeclaration(node)) {
        return !node.isTypeOnly && isName(node.moduleSpecifier);
      }
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
        isName(node.arguments[0])
      ) {
        return true;
      }
      return ts.forEachChild(node, visit) ?? false;
    };
    return visit(source);
  }
}

/** What `leyyo doctor` knows of a project without running it. */
export const staticProject: StaticProject = new StaticProjectImpl();
