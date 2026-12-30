import { BaseError, DeveloperError, NotFoundError } from '@leyyo/core';
import { HttpClient, type HttpResponse } from '@leyyo/http';
import type { ManifestPublication } from '@leyyo/cli-manifest';
import { CliCommandError } from '../cli-command.error.ts';

/** The environment key of the token of the server (`Authorization: Bearer`). */
export const SYNC_TOKEN = 'LEYYO_SYNC_TOKEN';
/** The environment key of the address of the server. */
export const SYNC_URL = 'LEYYO_SYNC_URL';
/** How long a call may take: 30 seconds. */
const TIMEOUT_MS = 30_000;
/** The hosts plain `http` may go to: this machine only. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** One definition of a package, as the server keeps it (`docs/design.md`, "The contract"). */
export interface SyncDefinition {
  /** Unique in the kind and the package. */
  readonly name: string;
  readonly definition: Readonly<Record<string, unknown>>;
}

/** What the server holds of a package. */
export interface SyncState {
  /** The highest version registered; `null` for a package never registered. */
  readonly version: string | null;
  readonly definitions: readonly (SyncDefinition & { readonly isUnused: boolean })[];
}

/** What a path answers and its version. */
export interface SyncVersioned {
  readonly body: unknown;
  /** Its strong `ETag`. */
  readonly version: string;
}

/** Where and how the server is called. */
export interface SyncServerOptions {
  readonly url: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 30 seconds by default. */
  readonly timeoutMs?: number;
}

/**
 * The server `leyyo sync` registers with, through `HttpClient` of `@leyyo/http` (the provider is the
 * application's: the `leyyo` bin attaches `@leyyo/http-fetch`). The token goes with every call and
 * is never printed.
 */
export class SyncServer {
  private readonly _client: HttpClient;

  /**
   * @throws {DeveloperError} `leyyo.cli.sync.invalid-url` for an address that is not `https` or this
   * machine, or that holds a user.
   */
  constructor(options: SyncServerOptions) {
    this._checkUrl(options.url);
    const token = options.env[SYNC_TOKEN];
    this._client = new HttpClient({
      baseUrl: options.url.replace(/\/+$/, ''),
      timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
      tokenProvider: () => (token === undefined || token === '' ? undefined : token),
    });
  }

  /** What the server holds of a package; `undefined` when it does not know the kind (404). */
  async read(kind: string, name: string): Promise<SyncState | undefined> {
    const at = this._pathOf(kind, name);
    const body = await this.get(at);
    return body === undefined ? undefined : this._stateOf(body, at);
  }

  /** Registers every definition of a version. */
  async register(
    kind: string,
    name: string,
    version: string,
    definitions: readonly SyncDefinition[],
  ): Promise<void> {
    await this.put(this._pathOf(kind, name), { format: 1, version, definitions });
  }

  /** The body a path answers; `undefined` for a 404. */
  async get(at: string): Promise<unknown> {
    return (await this._read(at))?.body;
  }

  private async _read(
    at: string,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<HttpResponse | undefined> {
    try {
      return await this._client.get(at, { headers });
    } catch (e) {
      if (this._statusOf(e) === 404) {
        return undefined;
      }
      throw this._failure('GET', at, e);
    }
  }

  /**
   * The body a path answers with its version (`ETag`); `undefined` for a 404.
   * @throws {DeveloperError} `leyyo.cli.sync.no-version` for an answer without a strong `ETag`: a write
   * after it could not say what it was read from.
   */
  async getVersioned(at: string): Promise<SyncVersioned | undefined> {
    // Uncompressed: a proxy that compresses an answer makes its ETag weak.
    const found = await this._read(at, { 'Accept-Encoding': 'identity' });
    if (found === undefined) {
      return undefined;
    }
    const version = Object.entries(found.headers).find(([n]) => n.toLowerCase() === 'etag')?.[1];
    if (typeof version !== 'string' || !/^"[^"]*"$/.test(version)) {
      throw new DeveloperError(
        'leyyo.cli.sync.no-version',
        `The answer of ${this._client.baseUrl}${at} has no strong ETag`,
        {
          hint: 'The ETag is the version of the texts; the write names it in If-Match, so a text saved in between is never lost. A weak one (W/"...") does not count: it says nothing of the exact texts.',
          fix: 'Let the server answer a strong ETag (the contract of @leyyo/i18n), and the proxy before it pass that on.',
        },
      );
    }
    return { body: found.body, version };
  }

  /**
   * Writes a body to a path while it is still at `version`, or while there is nothing for
   * `undefined`; `false` when another writer was first (412), nothing is written then.
   */
  async putVersioned(at: string, body: unknown, version: string | undefined): Promise<boolean> {
    const headers = version === undefined ? { 'If-None-Match': '*' } : { 'If-Match': version };
    try {
      await this._client.put(at, body, { headers });
      return true;
    } catch (e) {
      if (this._statusOf(e) === 412) {
        return false;
      }
      throw this._failure('PUT', at, e);
    }
  }

  /** Writes a body to a path. */
  async put(at: string, body: unknown): Promise<void> {
    try {
      await this._client.put(at, body);
    } catch (e) {
      throw this._failure('PUT', at, e);
    }
  }

  /**
   * Publishes the manifest of a version. A server that keeps another one for the version answers
   * `conflict`; one it refuses for itself (403, 422) is `failed`, so the next one still goes.
   * @throws {DeveloperError} `leyyo.cli.sync.not-taken` for a server without the route,
   * `leyyo.cli.sync.refused` for a token it does not know, `leyyo.cli.sync.wrong-answer`.
   */
  async publish(publication: ManifestPublication): Promise<{
    outcome: 'created' | 'same' | 'conflict' | 'failed';
    reason?: string;
    dependencies?: 'created' | 'same';
  }> {
    const { package: name, version, digest } = publication;
    const at = `/leyyo/manifest/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;
    let answer: { outcome?: unknown; digest?: unknown; dependencies?: unknown } | undefined;
    try {
      answer = (await this._client.put(at, publication)).body as typeof answer;
    } catch (e) {
      const status = this._statusOf(e);
      if (status === 409) {
        return { outcome: 'conflict' };
      }
      if (status === 404) {
        throw new DeveloperError(
          'leyyo.cli.sync.not-taken',
          'The server does not take manifests (404)',
          {
            hint: 'It has no route /leyyo/manifest/{package}/{version}, or the address is another service.',
            fix: `Check the address (--url, ${SYNC_URL} or leyyo.sync of package.json).`,
          },
        );
      }
      if (status === 403 || status === 400 || status === 413 || status === 422) {
        return { outcome: 'failed', reason: `the server answered ${String(status)}` };
      }
      throw this._failure('PUT', at, e);
    }
    const outcome = answer?.outcome;
    if ((outcome !== 'created' && outcome !== 'same') || answer?.digest !== digest) {
      throw new DeveloperError(
        'leyyo.cli.sync.wrong-answer',
        `The answer of ${this._client.baseUrl}${at} does not say that the manifest is kept`,
        {
          hint: 'It answers { outcome: "created" | "same", package, version, digest } with the digest it was sent, once the manifest is stored.',
          fix: `Check the address (--url, ${SYNC_URL} or leyyo.sync of package.json).`,
        },
      );
    }
    const kept = answer.dependencies;
    return kept === 'created' || kept === 'same' ? { outcome, dependencies: kept } : { outcome };
  }

  private _pathOf(kind: string, name: string): string {
    return `/leyyo/sync/${kind}/${encodeURIComponent(name)}`;
  }

  private _statusOf(e: unknown): number | undefined {
    if (e instanceof NotFoundError) {
      return 404;
    }
    const status = e instanceof BaseError ? (e.params['status'] ?? e.params['$status']) : undefined;
    return typeof status === 'number' ? status : undefined;
  }

  private _failure(method: string, at: string, e: unknown): unknown {
    if (e instanceof DeveloperError) {
      return e;
    }
    const status = this._statusOf(e);
    const call = `${method} ${this._client.baseUrl}${at}`;
    if (status === 401 || status === 403) {
      return new DeveloperError(
        'leyyo.cli.sync.refused',
        `The server refused the token (${String(status)}): ${call}`,
        {
          status,
          hint: `The token comes from ${SYNC_TOKEN} only; 401 is a missing or an unknown one, 403 one without the right to register definitions.`,
          fix: `Set ${SYNC_TOKEN} to a token of this server, in the secrets of the pipeline.`,
        },
      );
    }
    return CliCommandError.from(e, {
      command: `${call}${status === undefined ? '' : ` (${String(status)})`}`,
      project: 'the server',
    });
  }

  private _stateOf(body: unknown, at: string): SyncState {
    const { version, definitions } = (body ?? {}) as { version?: unknown; definitions?: unknown };
    const isState =
      (version === null || typeof version === 'string') &&
      Array.isArray(definitions) &&
      definitions.every(
        (d: unknown) =>
          this._isObject(d) &&
          this._isObject(d['definition']) &&
          typeof d['name'] === 'string' &&
          typeof d['isUnused'] === 'boolean',
      );
    if (!isState) {
      throw new DeveloperError(
        'leyyo.cli.sync.wrong-answer',
        `The answer of ${this._client.baseUrl}${at} is not that of a sync server`,
        {
          hint: 'It answers { version, definitions: [{ name, definition, isUnused }] }; a page of a proxy or another service answers something else.',
          fix: `Check the address (--url, ${SYNC_URL} or leyyo.sync of package.json).`,
        },
      );
    }
    return body as SyncState;
  }

  private _isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
  }

  private _checkUrl(url: string): void {
    const parsed = URL.canParse(url) ? new URL(url) : undefined;
    const isSafe =
      parsed?.username === '' &&
      parsed.password === '' &&
      (parsed.protocol === 'https:' ||
        (parsed.protocol === 'http:' &&
          (LOCAL_HOSTS.has(parsed.hostname) || parsed.hostname.endsWith('.localhost'))));
    if (!isSafe) {
      throw new DeveloperError(
        'leyyo.cli.sync.invalid-url',
        // The address itself may hold a password, so only its host is told.
        `The address of the server must be https, or http to this machine, without a user: ${parsed?.host ?? 'no URL'}`,
        {
          hint: `The token of ${SYNC_TOKEN} goes with every call; over plain http to another host anyone on the way could read it.`,
          fix: 'Give an https address (--url https://registry.example.com), or http://localhost:<port> for a local server.',
        },
      );
    }
  }
}
