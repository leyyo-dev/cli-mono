import fs from 'node:fs';
import path from 'node:path';
import { installedDir } from '@leyyo/cli-manifest';

/** What `bundleAssets.copy` copied. */
export interface BundleAssetsResult {
  /** The packages whose `dist/assets` were copied, by name. */
  readonly packages: readonly string[];
  /** Whether the application's own `dist/assets` was copied. */
  readonly isAppCopied: boolean;
}

/** What `bundleAssets.generate` wrote. */
export interface BundleModuleResult {
  /** The packages whose `dist/assets` went into the module, by name. */
  readonly packages: readonly string[];
  /** Whether the application's own `dist/assets` went into the module. */
  readonly isAppIncluded: boolean;
  /** The number of files in the module. */
  readonly files: number;
  /** The size of the files in the module, before encoding. */
  readonly sizeBytes: number;
}

/**
 * Puts the assets of an application and of every package it runs on next to a bundle (esbuild,
 * serverless), where `import.meta.url` of every package is the bundle: each package's
 * `dist/assets` goes into a folder of its own (`assets/@leyyo/core/i18n/en.json`), which
 * `packageAssets` of `@leyyo/core` reads, and the application's own `dist/assets` (with its merged
 * `leyyo/types.json`) into `assets` itself.
 */
export interface BundleAssets {
  /**
   * Copies the assets of the application in `appDir` and of its `dependencies` (and theirs, as
   * Node.js finds them) into `<outDir>/assets`.
   */
  copy(appDir: string, outDir: string): BundleAssetsResult;

  /**
   * Writes the files of the application in `appDir` and of the packages it runs on as one module
   * (`file`, `.js` or `.ts`), for a runtime without a file system (Cloudflare Workers, Vercel
   * Edge): its default export is the map of `BundledAssetSource` of `@leyyo/core`, which the
   * bundle gives to `packageAssets.useSource(new BundledAssetSource(files))` before anything
   * reads an asset. The keys:
   *
   * | Key | Files |
   * | --- | --- |
   * | `<package>/<path>` | the `dist/assets` of every package found from the application's `dependencies` and `peerDependencies` (and theirs) |
   * | `app/<path>` | the application's own `dist/assets` |
   * | `config/<file>` | the `*.json` files of the application's `config` folder |
   * | `node_modules/<package>/package.json` | the package.json of every package found, so `installed` finds it with its version |
   * | `node_modules/<package>/dist/assets/leyyo/types.json` | the records of a package that has them, for the packages a `types.json` refers to |
   * | `node_modules/<package>/<path>` | the files a package or the application names in `leyyo.bundleFiles` of its package.json (`{ "swagger-ui-dist": ["swagger-ui.css"] }`), read from the package installed for it |
   *
   * Text (UTF-8) stays a string; any other file is a `Uint8Array` decoded from base64 when the
   * module loads. The keys are sorted, so the same files give the same module.
   */
  generate(appDir: string, file: string): BundleModuleResult;

  /**
   * The bundles in `outDir` (its `.js` and `.mjs` files) that call `require` of a CommonJS package
   * through esbuild's shim, which throws `Dynamic require of "..." is not supported`, and define no
   * `require` of their own (the `createRequire` banner). In an ES module bundle such a call fails
   * when it runs: for an area that loads on its first request, at that request, not at the start.
   * Paths are relative to `outDir`, sorted.
   */
  findDynamicRequires(outDir: string): string[];

  /**
   * The classes of the application in `appDir` (the ones its `types.json` of `leyyo extract` names as
   * classes: the controllers of its handlers, the classes that inject) whose names the bundles in `outDir` (its
   * `.js` and `.mjs` files) no longer carry: no `class Name`, no `var Name = class` and no call
   * that names it (`__name(this, "Name")`, which esbuild writes with `keepNames`). Leyyo finds a
   * class by its name, and a renamed class takes the new name as its FQN: a lazy controller or a
   * unit then fails at its first request (`leyyo.core.unit.entry-missing`), and an eager one
   * answers under an FQN its logs, config and errors do not expect. A class of another module with
   * the same name that kept it hides a rename. The classes of the packages installed
   * from a registry, whose records `types.json` holds too, are left out; those of another workspace
   * of the monorepo count. Empty when the application has no `types.json` or
   * `outDir` no bundle. Sorted.
   */
  findRenamedClasses(appDir: string, outDir: string): string[];
}

/** esbuild's shim for a `require` of an ES module bundle, as it writes it. */
const DYNAMIC_REQUIRE = 'Dynamic require of "';
/**
 * A `require` the bundle defines itself before the shim: the banner of the README,
 * `createRequire` under another name (`import { createRequire as __cr } ...`), or a `require`
 * declared there.
 */
const OWN_REQUIRE = /\bcreateRequire\b|\b(?:const|let|var)\s+require\s*=/;

/** A package found from the application, and where it is installed. */
interface FoundPackage {
  readonly name: string;
  readonly dir: string;
}

class BundleAssetsImpl implements BundleAssets {
  findRenamedClasses(appDir: string, outDir: string): string[] {
    const records = path.join(appDir, 'dist', 'assets', 'leyyo', 'types.json');
    if (!fs.existsSync(records) || !fs.existsSync(outDir)) {
      return [];
    }
    const text = this._bundlesOf(outDir)
      .map((name) => fs.readFileSync(path.join(outDir, name), 'utf8'))
      .join('\n');
    if (text === '') {
      return [];
    }
    // `leyyo extract` merges the records of the installed packages into those of the application;
    // a class of a package the bundle does not hold is not a renamed one. A workspace of the same
    // monorepo is code of the application: its real folder is outside node_modules.
    const ofPackages = new Set(
      this._packagesOf(appDir)
        .filter((i) => i.dir.split(path.sep).includes('node_modules'))
        .map((i) => path.join(i.dir, 'dist', 'assets', 'leyyo', 'types.json'))
        .filter((i) => fs.existsSync(i))
        .flatMap((i) => this._ownersOf(i)),
    );
    const names = this._ownersOf(records)
      .filter((i) => !ofPackages.has(i))
      .map((i) => i.slice(i.lastIndexOf('.') + 1))
      .filter((i) => /^[A-Za-z_$][\w$]*$/.test(i));
    return [...new Set(names)]
      .filter((name) => {
        const quoted = name.replace(/[$]/g, '\\$');
        return (
          !new RegExp(
            `class\\s+${quoted}\\b|\\b(?:var|let|const)\\s+${quoted}\\s*=\\s*class\\b`,
          ).test(text) && !text.includes(`"${name}")`)
        );
      })
      .sort();
  }

  /** The `.js` and `.mjs` files at the top of `outDir`: the entry and its chunks. */
  private _bundlesOf(outDir: string): string[] {
    return fs
      .readdirSync(outDir, { withFileTypes: true })
      .filter((i) => i.isFile() && /\.m?js$/.test(i.name))
      .map((i) => i.name);
  }

  /** The FQNs of the classes a `types.json` holds: those of its handlers and of its injections. */
  private _ownersOf(file: string): string[] {
    const records = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      handlers?: Record<string, unknown>;
      injects?: Record<string, unknown>;
    };
    // Only the owners: a handler's class and a class that injects are classes; a type or what is
    // injected may be an interface, which has no name at runtime.
    return [
      ...Object.keys(records.handlers ?? {}).map((i) => i.slice(0, i.lastIndexOf('.'))),
      ...Object.keys(records.injects ?? {}).filter((i) => !i.startsWith('#')),
    ];
  }

  findDynamicRequires(outDir: string): string[] {
    if (!fs.existsSync(outDir)) {
      return [];
    }
    return this._bundlesOf(outDir)
      .filter((name) => {
        const text = fs.readFileSync(path.join(outDir, name), 'utf8');
        const shim = text.indexOf(DYNAMIC_REQUIRE);
        // The banner stands at the top, before esbuild's helpers; a package bundled below that
        // uses `createRequire` for itself gives the shim no `require`.
        return shim >= 0 && !OWN_REQUIRE.test(text.slice(0, shim));
      })
      .sort();
  }

  copy(appDir: string, outDir: string): BundleAssetsResult {
    const target = path.join(outDir, 'assets');
    const packages: string[] = [];
    for (const found of this._packagesOf(appDir)) {
      const assets = path.join(found.dir, 'dist', 'assets');
      if (fs.existsSync(assets)) {
        fs.cpSync(assets, path.join(target, ...found.name.split('/')), { recursive: true });
        packages.push(found.name);
      }
    }
    const own = path.join(appDir, 'dist', 'assets');
    const isAppCopied = fs.existsSync(own);
    if (isAppCopied) {
      fs.cpSync(own, target, { recursive: true });
    }
    return { packages: packages.sort(), isAppCopied };
  }

  generate(appDir: string, file: string): BundleModuleResult {
    const files = new Map<string, Buffer>();
    const packages: string[] = [];
    const found = this._packagesOf(appDir);
    for (const { name, dir } of found) {
      if (this._addFolder(files, path.join(dir, 'dist', 'assets'), name)) {
        packages.push(name);
      }
      const installed = `node_modules/${name}`;
      this._addFile(files, path.join(dir, 'package.json'), `${installed}/package.json`);
      this._addFile(
        files,
        path.join(dir, 'dist', 'assets', 'leyyo', 'types.json'),
        `${installed}/dist/assets/leyyo/types.json`,
      );
    }
    for (const dir of [appDir, ...found.map((f) => f.dir)]) {
      for (const [name, paths] of Object.entries(this._bundleFilesOf(dir))) {
        const installed = installedDir(dir, name);
        if (installed === undefined) {
          continue;
        }
        const real = fs.realpathSync(installed);
        this._addFile(files, path.join(real, 'package.json'), `node_modules/${name}/package.json`);
        for (const one of paths) {
          this._addFile(files, path.join(real, ...one.split('/')), `node_modules/${name}/${one}`);
        }
      }
    }
    const isAppIncluded = this._addFolder(files, path.join(appDir, 'dist', 'assets'), 'app');
    const config = path.join(appDir, 'config');
    if (fs.existsSync(config)) {
      for (const entry of fs.readdirSync(config, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.json')) {
          this._addFile(files, path.join(config, entry.name), `config/${entry.name}`);
        }
      }
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, this._module(files, file.endsWith('.ts')));
    let sizeBytes = 0;
    for (const content of files.values()) {
      sizeBytes += content.length;
    }
    return { packages: packages.sort(), isAppIncluded, files: files.size, sizeBytes };
  }

  /**
   * The packages found from the application in `appDir`: its `dependencies` and
   * `peerDependencies`, and theirs, as Node.js finds them; each installed folder once.
   */
  private _packagesOf(appDir: string): FoundPackage[] {
    const out: FoundPackage[] = [];
    const seen = new Set<string>();
    const queue: { readonly from: string; readonly name: string }[] = this._dependenciesOf(
      appDir,
    ).map((name) => ({ from: appDir, name }));
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const dir = installedDir(next.from, next.name);
      if (dir === undefined) {
        continue;
      }
      const real = fs.realpathSync(dir);
      if (seen.has(real)) {
        continue;
      }
      seen.add(real);
      out.push({ name: next.name, dir: real });
      queue.push(...this._dependenciesOf(real).map((name) => ({ from: real, name })));
    }
    return out;
  }

  /** Adds every file below `dir` under `prefix`; answers whether the folder exists. */
  private _addFolder(files: Map<string, Buffer>, dir: string, prefix: string): boolean {
    if (!fs.existsSync(dir)) {
      return false;
    }
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        const full = path.join(entry.parentPath, entry.name);
        const relative = path.relative(dir, full).split(path.sep).join('/');
        files.set(`${prefix}/${relative}`, fs.readFileSync(full));
      }
    }
    return true;
  }

  /** Adds the file at `full` under `key` when it exists. */
  private _addFile(files: Map<string, Buffer>, full: string, key: string): void {
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      files.set(key, fs.readFileSync(full));
    }
  }

  /** The source of the module: text as strings, other files as base64. */
  private _module(files: ReadonlyMap<string, Buffer>, isTs: boolean): string {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const lines: string[] = [];
    let hasBytes = false;
    for (const key of [...files.keys()].sort()) {
      const content = files.get(key) ?? Buffer.alloc(0);
      let text: string | undefined;
      try {
        text = decoder.decode(content);
      } catch {
        text = undefined;
      }
      if (text !== undefined && !text.includes('\u0000')) {
        lines.push(`  ${JSON.stringify(key)}: ${JSON.stringify(text)},`);
      } else {
        hasBytes = true;
        lines.push(
          `  ${JSON.stringify(key)}: bytes(${JSON.stringify(content.toString('base64'))}),`,
        );
      }
    }
    const head = [
      '// Generated by leyyo-build assets --module; do not edit.',
      '// packageAssets.useSource(new BundledAssetSource(files)) of @leyyo/core reads it.',
    ];
    if (hasBytes) {
      head.push(
        isTs
          ? 'const bytes = (base64: string): Uint8Array =>\n  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));'
          : 'const bytes = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));',
      );
    }
    head.push(
      isTs
        ? 'const files: Readonly<Record<string, string | Uint8Array>> = {'
        : '/** @type {Readonly<Record<string, string | Uint8Array>>} */\nconst files = {',
    );
    return `${[...head, ...lines, '};', 'export default files;'].join('\n')}\n`;
  }

  /** The `leyyo.bundleFiles` of the package.json in `dir`: files of installed packages, by package. */
  private _bundleFilesOf(dir: string): Record<string, readonly string[]> {
    const file = path.join(dir, 'package.json');
    if (!fs.existsSync(file)) {
      return {};
    }
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      leyyo?: { bundleFiles?: Record<string, unknown> };
    };
    const out: Record<string, readonly string[]> = {};
    for (const [name, paths] of Object.entries(json.leyyo?.bundleFiles ?? {})) {
      if (Array.isArray(paths)) {
        out[name] = paths.filter((one): one is string => typeof one === 'string');
      }
    }
    return out;
  }

  /** The runtime dependencies of the package in `dir`: `dependencies` and `peerDependencies`. */
  private _dependenciesOf(dir: string): string[] {
    const file = path.join(dir, 'package.json');
    if (!fs.existsSync(file)) {
      return [];
    }
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    return [...Object.keys(json.dependencies ?? {}), ...Object.keys(json.peerDependencies ?? {})];
  }
}

/**
 * Copies the assets of an application and its packages next to a bundle, or writes them as the
 * module of `BundledAssetSource`.
 */
export const bundleAssets: BundleAssets = new BundleAssetsImpl();
