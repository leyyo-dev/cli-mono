import type { Manifest, ManifestDeprecation } from '@leyyo/cli-manifest';

/**
 * The warnings of `leyyo-build manifest` on deprecations (common-230): a class or a public member
 * whose `@Deprecated` of `@leyyo/core` and JSDoc `@deprecated` tag disagree. Both are needed: the
 * decorator warns at run time, sends the route headers and gives the manifest its versions; only
 * the tag makes the editor strike a use through. A warning never fails the build.
 */
export interface DeprecationWarnings {
  /** One line per class or member where only one of the two is written: `<file>:<line> warning: ...`. */
  of(manifest: Manifest): readonly string[];
}

class DeprecationWarningsImpl implements DeprecationWarnings {
  of(manifest: Manifest): readonly string[] {
    return (manifest.deprecations ?? []).flatMap((d) => {
      if (d.isTagged === undefined || d.isTagged === d.isDecorated) {
        return [];
      }
      return [`${d.file}:${String(d.line)} warning: ${this._text(d)}`];
    });
  }

  private _text(d: ManifestDeprecation): string {
    if (d.isDecorated) {
      const versions =
        d.since === undefined || d.removeIn === undefined
          ? ''
          : `Since ${d.since}, removed in ${d.removeIn}`;
      const use = d.use === undefined ? '' : `: use ${d.use}`;
      const tag = `@deprecated ${versions}${use}`.trim();
      return `${d.fqn} has @Deprecated but no JSDoc @deprecated tag, so the editor does not strike its uses through; add "${tag}." to its JSDoc.`;
    }
    return `${d.fqn} has the JSDoc @deprecated tag but no @Deprecated of @leyyo/core, so nothing warns at run time, a route sends no headers and the manifest has no versions; add @Deprecated({ since, removeIn, use }).`;
  }
}

/** The deprecation warnings of the build: `deprecationWarnings.of(manifest)`. */
export const deprecationWarnings: DeprecationWarnings = new DeprecationWarningsImpl();
