import type { Manifest } from './manifest.ts';

/**
 * What `leyyo sync manifest` sends for one package: `PUT /leyyo/manifest/{package}/{version}`
 * (`docs/design.md`, "The manifests, on a server"). The package, its version and the digest name
 * the publication; the source says where it came from and is no part of its identity.
 */
export interface ManifestPublication {
  /** The format of this body; the one of the manifest is `manifest.version`. */
  readonly format: 1;
  /** `project` of the manifest; missing when none is given. */
  readonly project?: string;
  readonly package: string;
  readonly version: string;
  /** `manifestDigest.of(manifest)`: `sha256:<64 hex>`. */
  readonly digest: string;
  readonly source: ManifestSource;
  /** The reader that found the manifest to be that of the sources. */
  readonly generator: { readonly name: string; readonly version: string };
  /** `dist/leyyo.manifest.json`, as it was built. */
  readonly manifest: Manifest;
  /**
   * What the package resolved to when it was sent. Missing when it could not be read: the server
   * then does not know the dependencies, which is not the same as none.
   */
  readonly dependencies?: ManifestDependencies;
}

/**
 * A snapshot of the dependencies of a package. It has a digest of its own: the lockfile may change
 * while the manifest stays, so a server keeps several for one publication, each once.
 */
export interface ManifestDependencies {
  /** `manifestDigest.ofSbom(sbom)`. */
  readonly digest: string;
  /**
   * The dependencies and the optional ones, deep, without the development ones and the package's
   * own peers, which its application installs.
   */
  readonly scope: 'production';
  /**
   * Where the versions were read: a lockfile, which names the packages of every platform, or the
   * installed tree.
   */
  readonly source: 'package-lock.json' | 'node_modules';
  /**
   * CycloneDX JSON (`metadata.component` is the package). It names versions and who needs whom,
   * not where each is installed: two copies of one version are one component.
   */
  readonly sbom: Readonly<Record<string, unknown>>;
}

/** Where a manifest was built from: with `file` and `line` of an entry, the address of its code. */
export interface ManifestSource {
  /** `repository` of the package.json, without a user; missing when none is given. */
  readonly repository?: string;
  /** The folder of the package in the repository (`workspaces/base`); missing at its root. */
  readonly directory?: string;
  /** The full id of the commit. */
  readonly commit: string;
}

/** What the server answers once the publication is kept: 201 `created`, 200 `same`, 409 `conflict`. */
export interface ManifestPublicationResult {
  /**
   * `created`: the version is new. `same`: it was there with this digest. `conflict`: it was there
   * with another one, which stays.
   */
  readonly outcome: 'created' | 'same' | 'conflict';
  readonly package: string;
  readonly version: string;
  /** The digest the server holds for the version. */
  readonly digest: string;
  /**
   * What became of `dependencies`: a new snapshot, or one it had. Missing when none was sent, on a
   * conflict, and from a server that keeps none.
   */
  readonly dependencies?: 'created' | 'same';
}
