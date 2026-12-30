import fs from 'node:fs';
import path from 'node:path';
import { MANIFEST_FILE, SUMMARY_FILE } from './installed.ts';
import { manifestDigest } from './manifest-digest.ts';
import type { Manifest } from './manifest.ts';

/**
 * The summary of a manifest (`dist/leyyo.summary.json`): what a running service reads of a
 * package at its start, and nothing else. It has exactly the values the manifest carries for
 * these keys, with the digest of the manifest, and is derived from the manifest just built, never the other way; the details of
 * the manifest are read only when a developer asks for them (the tools read the manifest).
 */
export interface ManifestSummary {
  /** The format of the summary; raised when it changes. */
  readonly version: 1;
  /** `package` of the manifest. */
  readonly package: Manifest['package'];
  /** `namespace` of the manifest: the prefix and what it was derived from; missing without one. */
  readonly namespace?: NonNullable<Manifest['namespace']>;
  /** `project` of the manifest; missing when none is given. */
  readonly project?: string;
  /**
   * The content id of the manifest (`manifestDigest`): a running service names with it the
   * manifest it was built with. Missing in a summary of an older build.
   */
  readonly manifest?: { readonly digest: string };
}

/** What is wrong with the written summary of a package (`ManifestSummaries.problemOf`). */
export type SummaryProblem = 'missing' | 'differs';

/** Derives, writes, reads and checks the summary of a manifest. */
export interface ManifestSummaries {
  /** The summary of a manifest. */
  of(manifest: Manifest): ManifestSummary;
  /** The text of the file: the summary as indented JSON with a final line break. */
  textOf(manifest: Manifest): string;
  /** Writes the summary of `manifest` to `dist/leyyo.summary.json` of `dir`; answers the file. */
  write(dir: string, manifest: Manifest): string;
  /** The written summary of the package in `dir`; `undefined` without a readable one. */
  read(dir: string): ManifestSummary | undefined;
  /**
   * Whether the written summary of the package in `dir` is the one of its written manifest:
   * `missing` without the file, `differs` when it is not what the manifest gives. `undefined`
   * when it is right, and for a package without a written manifest (not built).
   */
  problemOf(dir: string): SummaryProblem | undefined;
}

class ManifestSummariesImpl implements ManifestSummaries {
  of(manifest: Manifest): ManifestSummary {
    return {
      version: 1,
      package: manifest.package,
      ...(manifest.namespace === undefined ? {} : { namespace: manifest.namespace }),
      ...(manifest.project === undefined ? {} : { project: manifest.project }),
      manifest: { digest: manifestDigest.of(manifest) },
    };
  }

  textOf(manifest: Manifest): string {
    return `${JSON.stringify(this.of(manifest), null, 2)}\n`;
  }

  write(dir: string, manifest: Manifest): string {
    const file = path.join(dir, SUMMARY_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, this.textOf(manifest));
    return file;
  }

  read(dir: string): ManifestSummary | undefined {
    return this._json(path.join(dir, SUMMARY_FILE)) as ManifestSummary | undefined;
  }

  problemOf(dir: string): SummaryProblem | undefined {
    const manifest = this._json(path.join(dir, MANIFEST_FILE)) as Manifest | undefined;
    if (manifest === undefined) {
      return undefined;
    }
    const file = path.join(dir, SUMMARY_FILE);
    if (!fs.existsSync(file)) {
      return 'missing';
    }
    const written = this._json(file);
    return written !== undefined && JSON.stringify(written) === JSON.stringify(this.of(manifest))
      ? undefined
      : 'differs';
  }

  /** The JSON object of `file`; `undefined` when it is missing, broken or not an object. */
  private _json(file: string): unknown {
    try {
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return typeof json === 'object' && json !== null ? json : undefined;
    } catch {
      return undefined;
    }
  }
}

/** The summaries of manifests. */
export const manifestSummaries: ManifestSummaries = new ManifestSummariesImpl();
