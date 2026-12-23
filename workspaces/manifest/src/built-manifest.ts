import { dependencyFile } from './dependency-file.ts';
import { MANIFEST_FILE } from './installed.ts';
import type { Manifest } from './manifest.ts';
import { packageReading } from './package-reading.ts';

/** The manifest an installed package was published with (`dist/leyyo.manifest.json`). */
export interface BuiltManifest {
  /**
   * The built manifest of the package in `dir`; `undefined` when it has none, or one that is no
   * JSON or no manifest, which `dependencyFile.collect` tells of.
   */
  read(dir: string): Manifest | undefined;
}

class BuiltManifestImpl implements BuiltManifest {
  read(dir: string): Manifest | undefined {
    return packageReading.once(`built:${dir}`, () => {
      const json = dependencyFile.read(dir, MANIFEST_FILE);
      if (json === undefined) {
        return undefined;
      }
      const name = (json['package'] as { name?: unknown } | null | undefined)?.name;
      if (!Array.isArray(json['entries']) || typeof name !== 'string') {
        dependencyFile.report(dir, MANIFEST_FILE, 'it names no package or lists no entries');
        return undefined;
      }
      return json as unknown as Manifest;
    });
  }
}

/** The manifests installed packages were published with. */
export const builtManifest: BuiltManifest = new BuiltManifestImpl();
