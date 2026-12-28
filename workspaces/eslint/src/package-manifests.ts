import fs from 'node:fs';
import path from 'node:path';

/** A decorator definition of a manifest, as far as the rules read it. */
interface ManifestObject {
  readonly name: string;
  readonly kind: string;
  readonly targets?: readonly string[];
}

/** The `leyyo.manifest.json` of a package, as far as the rules read it. */
interface ShippedManifest {
  readonly entries?: readonly ManifestObject[];
  /** The exports by entry point; missing in the manifest of an older build. */
  readonly exports?: Readonly<
    Record<string, { readonly interfaces?: Readonly<Record<string, string>> } | undefined>
  >;
}

/** The manifests the packages a linted file imports ship, each read once per folder. */
export interface PackageManifests {
  /** The package of an import: `@leyyo/server/testing` -> `@leyyo/server`; none if relative. */
  packageOf(from: string): string | undefined;
  /**
   * The manifest in a package folder (`dist/`, or its root); an empty one for a package without
   * one or with one that cannot be read.
   */
  read(dir: string): ShippedManifest;
}

class PackageManifestsImpl implements PackageManifests {
  private readonly _known = new Map<string, ShippedManifest>();

  packageOf(from: string): string | undefined {
    if (from.startsWith('.') || from.startsWith('/') || from.startsWith('node:')) {
      return undefined;
    }
    const parts = from.split('/');
    return from.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  }

  read(dir: string): ShippedManifest {
    let known = this._known.get(dir);
    if (known === undefined) {
      const file = ['dist/leyyo.manifest.json', 'leyyo.manifest.json']
        .map((f) => path.join(dir, f))
        .find((f) => fs.existsSync(f));
      known = file === undefined ? {} : this._parsed(file);
      this._known.set(dir, known);
    }
    return known;
  }

  /** The JSON of a file. One that cannot be read judges nothing; `leyyo doctor` reports it. */
  private _parsed(file: string): ShippedManifest {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as ShippedManifest;
    } catch {
      return {};
    }
  }
}

/** The manifests of the packages a linted file imports. */
export const packageManifests: PackageManifests = new PackageManifestsImpl();
