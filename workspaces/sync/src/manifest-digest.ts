import { createHash } from 'node:crypto';

/** The content id of a manifest (`dist/leyyo.manifest.json`) and of a dependency document. */
export interface ManifestDigest {
  /**
   * `sha256:<hex>` of the manifest as canonical JSON (RFC 8785): the same for the same content,
   * whatever the order of its keys or its indentation, so a server in any language finds it too.
   */
  of(manifest: object): string;
  /**
   * The same of a CycloneDX document without `metadata.tools`: the version of the tool that wrote
   * it changes with every upgrade, the dependencies do not.
   */
  ofSbom(sbom: Readonly<Record<string, unknown>>): string;
}

class ManifestDigestImpl implements ManifestDigest {
  of(manifest: object): string {
    return this._digest(manifest);
  }

  ofSbom(sbom: Readonly<Record<string, unknown>>): string {
    const metadata = sbom['metadata'];
    return this._digest(
      typeof metadata === 'object' && metadata !== null
        ? { ...sbom, metadata: { ...metadata, tools: undefined } }
        : sbom,
    );
  }

  private _digest(value: unknown): string {
    return `sha256:${createHash('sha256').update(this._canonical(value)).digest('hex')}`;
  }

  /** RFC 8785: keys by their UTF-16 units, no space; numbers and texts as `JSON.stringify` does. */
  private _canonical(value: unknown): string {
    if (Array.isArray(value)) {
      return `[${value.map((v) => this._canonical(v ?? null)).join(',')}]`;
    }
    if (typeof value === 'object' && value !== null) {
      const parts = Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => `${JSON.stringify(k)}:${this._canonical(v)}`);
      return `{${parts.join(',')}}`;
    }
    return JSON.stringify(value);
  }
}

/** The content id of a manifest. */
export const manifestDigest: ManifestDigest = new ManifestDigestImpl();
