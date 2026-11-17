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
}

class BundleAssetsImpl implements BundleAssets {
  copy(appDir: string, outDir: string): BundleAssetsResult {
    const target = path.join(outDir, 'assets');
    const packages: string[] = [];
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
      const assets = path.join(real, 'dist', 'assets');
      if (fs.existsSync(assets)) {
        fs.cpSync(assets, path.join(target, ...next.name.split('/')), { recursive: true });
        packages.push(next.name);
      }
      queue.push(...this._dependenciesOf(real).map((name) => ({ from: real, name })));
    }
    const own = path.join(appDir, 'dist', 'assets');
    const isAppCopied = fs.existsSync(own);
    if (isAppCopied) {
      fs.cpSync(own, target, { recursive: true });
    }
    return { packages: packages.sort(), isAppCopied };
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

/** Copies the assets of an application and its packages next to a bundle. */
export const bundleAssets: BundleAssets = new BundleAssetsImpl();
