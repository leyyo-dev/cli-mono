import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import {
  manifestDigest,
  packageJson,
  type ManifestPublication,
  type ManifestSource,
} from '@leyyo/cli-manifest';
import cliPackage from '../../package.json' with { type: 'json' };
import type { Shell } from '../shell.ts';
import { tryGit } from './git.ts';
import type { SyncPackage } from './sync-kinds.ts';
import type { SyncServer } from './sync-server.ts';

/** The word of `leyyo sync` that publishes the manifests themselves. */
export const MANIFEST_WORD = 'manifest';

/** What became of the manifest of a package. */
export interface ManifestSyncResult {
  readonly package: string;
  readonly version: string;
  readonly digest: string;
  /** `failed`: the server refused this one; the others went on. */
  readonly outcome: 'created' | 'same' | 'conflict' | 'failed';
  /** Why it failed. */
  readonly reason?: string;
}

/**
 * Publishes the built manifests of packages with a server, each version once and for good
 * (`leyyo sync manifest`; `docs/design.md`, "The manifests, on a server").
 */
export interface SyncManifest {
  /**
   * The publications of the packages; calls no server.
   * @throws {DeveloperError} `leyyo.cli.sync.no-commit`, `leyyo.cli.sync.uncommitted`.
   */
  publications(packages: readonly SyncPackage[], shell: Shell): ManifestPublication[];
  /** Sends them, one call each: a refused one does not stop the others. */
  send(
    publications: readonly ManifestPublication[],
    server: SyncServer,
  ): Promise<ManifestSyncResult[]>;
}

class SyncManifestImpl implements SyncManifest {
  publications(packages: readonly SyncPackage[], shell: Shell): ManifestPublication[] {
    return packages.map(({ dir, name, version, manifest }) => ({
      format: 1,
      ...(manifest.project === undefined ? {} : { project: manifest.project }),
      package: name,
      version,
      digest: manifestDigest.of(manifest),
      source: this._sourceOf(dir, name, shell),
      generator: { name: cliPackage.name, version: cliPackage.version },
      manifest,
    }));
  }

  async send(
    publications: readonly ManifestPublication[],
    server: SyncServer,
  ): Promise<ManifestSyncResult[]> {
    const results: ManifestSyncResult[] = [];
    for (const publication of publications) {
      const { package: name, version, digest } = publication;
      const answer = await server.publish(publication);
      results.push({ package: name, version, digest, ...answer });
    }
    return results;
  }

  private _sourceOf(dir: string, name: string, shell: Shell): ManifestSource {
    const commit = tryGit(shell, dir, 'rev-parse', 'HEAD');
    if (commit === undefined || commit === '') {
      throw new DeveloperError('leyyo.cli.sync.no-commit', `${name} is in no commit`, {
        dir,
        hint: 'A published manifest names the commit it was built from, so its files and lines can be opened.',
        fix: 'Run leyyo sync manifest in a git checkout of the project.',
      });
    }
    const changed = tryGit(shell, dir, 'status', '--porcelain', '--', '.');
    if (changed !== '') {
      throw new DeveloperError(
        'leyyo.cli.sync.uncommitted',
        `${name} has changes that are not committed`,
        {
          dir,
          changed: changed?.split('\n').slice(0, 10),
          hint: 'The manifest would name a commit that does not hold what it says.',
          fix: 'Commit the changes of the package, build it again and run leyyo sync manifest.',
        },
      );
    }
    const repository = this._repositoryOf(dir);
    const directory = tryGit(shell, dir, 'rev-parse', '--show-prefix')?.replace(/\/$/, '') ?? '';
    return {
      ...(repository === undefined ? {} : { repository }),
      ...(directory === '' ? {} : { directory }),
      commit,
    };
  }

  /** `repository` of the nearest package.json that has one, without a user or a password. */
  private _repositoryOf(dir: string): string | undefined {
    for (let at = dir; ; at = path.dirname(at)) {
      const json = packageJson.read(at) as { repository?: unknown } | undefined;
      const given = json?.repository;
      const url = typeof given === 'string' ? given : (given as { url?: unknown } | undefined)?.url;
      if (typeof url === 'string' && url !== '') {
        return url.replace(/^([\w+]+:\/\/)[^/?#]*@/, '$1');
      }
      if (path.dirname(at) === at) {
        return undefined;
      }
    }
  }
}

/** Publishes the built manifests of packages with a server. */
export const syncManifest: SyncManifest = new SyncManifestImpl();
