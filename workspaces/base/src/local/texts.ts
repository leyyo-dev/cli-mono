import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import type { Manifest } from '../manifest/manifest.ts';
import {
  textCatalogFiles,
  textCheck,
  type TextCatalog,
  type TextCatalogType,
  type TextValue,
} from '@leyyo/i18n';
import { CliCommandError } from '../cli-command.error.ts';

/** A language code: `en`, `tr`, `pt-BR`. */
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
/** The parts of an entity's root in the asset texts and the catalogs they become (`txt.1.8`). */
const ENTITY_PARTS: Readonly<
  Record<string, { readonly part: string; readonly type: TextCatalogType }>
> = {
  meta: { part: 'meta', type: 'entity' },
  property: { part: 'properties', type: 'properties' },
  actions: { part: 'actions', type: 'actions' },
};
/** The suffix of the root of a package's error texts (`leyyo.entity.error`). */
const ERROR_ROOT = '.error';
/** The environment key of the token `send` gives the text server (`Authorization: Bearer`). */
export const TEXT_SERVER_TOKEN = 'LEYYO_TEXT_SERVER_TOKEN';
/** How long a call of the text server may take: 30 seconds. */
const TEXT_SERVER_TIMEOUT_MS = 30_000;
/** The hosts plain `http` may go to: this machine only. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** What `exportTexts` takes. */
export interface TextsExportOptions {
  /** The languages of the files; a text missing in one is written empty, for a translator. */
  readonly languages: readonly string[];
  /** The folder the files go to; made when missing. */
  readonly out: string;
}

/** What `sendTexts` did with one catalog. */
export interface TextsSent {
  readonly name: string;
  /** The texts it added (`key.language`); none when the server had them all. */
  readonly added: readonly string[];
  /** Whether the server lacked the whole catalog. */
  readonly isNew: boolean;
}

/** A catalog being built: its type and its texts by key and language. */
interface Draft {
  readonly type: TextCatalogType;
  readonly values: Map<string, Map<string, string>>;
}

/**
 * The catalogs of a project as files (`TextCatalogFile` of `@leyyo/i18n`), one per catalog:
 * the texts of its packages' `src/assets/i18n/{language}.json` (the roots of the leyyo `txt` rule
 * turned into catalogs: `{fqn}.error` → `{fqn}#errors`, an entity's `meta` / `property` / `actions`
 * → `#meta` / `#properties` / `#actions`, a literal or an enum → its FQN), and from the sources what
 * has no text yet (the exported error classes with their default message as `en`, the values of
 * literals and enums, the fields of entities). Every key gets a text per language, empty when
 * none is known.
 * @throws {DeveloperError} `leyyo.cli.texts.invalid-languages`.
 * @returns The files written, relative to `out`.
 */
export function exportTexts(
  dirs: readonly string[],
  manifests: readonly Manifest[],
  options: TextsExportOptions,
): string[] {
  const languages = [...new Set(options.languages)];
  if (languages.length === 0 || !languages.every((l) => LANGUAGE.test(l))) {
    throw new DeveloperError(
      'leyyo.cli.texts.invalid-languages',
      'leyyo texts export needs the languages of the files',
      {
        languages: options.languages,
        hint: 'Every file holds a text per language; the languages are codes such as en, tr or pt-BR.',
        fix: 'Name them with commas: leyyo texts export --languages en,tr [--out texts].',
      },
    );
  }
  const drafts = new Map<string, Draft>();
  const put = (
    name: string,
    type: TextCatalogType,
    key: string,
    language?: string,
    text?: string,
  ): void => {
    let draft = drafts.get(name);
    if (draft === undefined) {
      draft = { type, values: new Map() };
      drafts.set(name, draft);
    }
    let value = draft.values.get(key);
    if (value === undefined) {
      value = new Map();
      draft.values.set(key, value);
    }
    if (language !== undefined && text !== undefined && text !== '' && !value.has(language)) {
      value.set(language, text);
    }
  };
  // The texts the packages ship, in every language asked for.
  for (const dir of dirs) {
    for (const language of languages) {
      const file = path.join(dir, 'src', 'assets', 'i18n', `${language}.json`);
      if (!fs.existsSync(file)) {
        continue;
      }
      const roots = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      for (const [root, body] of Object.entries(roots)) {
        if (!isObject(body)) {
          continue;
        }
        const parts = Object.entries(body).filter(
          ([part, v]) => part in ENTITY_PARTS && isObject(v),
        );
        if (root.endsWith(ERROR_ROOT)) {
          for (const [key, text] of strings(body)) {
            put(`${root.slice(0, -ERROR_ROOT.length)}#errors`, 'errors', key, language, text);
          }
        } else if (parts.length > 0) {
          for (const [part, texts] of parts) {
            const target = ENTITY_PARTS[part];
            if (target !== undefined && isObject(texts)) {
              for (const [key, text] of strings(texts)) {
                put(`${root}#${target.part}`, target.type, key, language, text);
              }
            }
          }
        } else {
          for (const [key, text] of strings(body)) {
            put(root, 'enum', key, language, text);
          }
        }
      }
    }
  }
  // What the sources define and has no text yet.
  for (const manifest of manifests) {
    for (const e of manifest.entries) {
      if (e.fqn === undefined || !e.isExported) {
        continue;
      }
      if (e.kind === 'error') {
        const at = e.fqn.lastIndexOf('.');
        put(`${e.fqn.slice(0, at)}#errors`, 'errors', e.name, 'en', e.message);
      } else if (e.kind === 'literal' || e.kind === 'enum') {
        for (const value of e.values ?? []) {
          put(e.fqn, 'enum', value);
        }
      } else if (e.kind === 'entity') {
        for (const field of e.fields ?? []) {
          put(`${e.fqn}#properties`, 'properties', field.name);
        }
      }
    }
  }
  fs.mkdirSync(options.out, { recursive: true });
  const written: string[] = [];
  for (const [name, draft] of [...drafts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const values: Record<string, TextValue> = {};
    for (const [key, texts] of draft.values) {
      values[key] = Object.fromEntries(languages.map((l) => [l, texts.get(l) ?? '']));
    }
    const file = `${name}.json`;
    const body = textCatalogFiles.of({ name, type: draft.type, values });
    fs.writeFileSync(path.join(options.out, file), `${JSON.stringify(body, null, 2)}\n`);
    written.push(file);
  }
  return written;
}

/**
 * Sends catalog files to a text server: for each one it reads the server's catalog
 * (`GET /leyyo/text-catalogs/:name`, 404 when it has none), adds only the texts the server lacks
 * (`textCatalogFiles.merge`, an existing text is never overwritten) and writes it back
 * (`PUT`) when anything was added. The token of `LEYYO_TEXT_SERVER_TOKEN` goes as a bearer token,
 * so the URL is `https`, or plain `http` only to this machine (`localhost`, `127.0.0.1`, `[::1]`).
 * Each call ends after `timeoutMs` (`TEXT_SERVER_TIMEOUT_MS` by default).
 * @param sources Files, or folders whose `.json` files are taken.
 * @throws {DeveloperError} `leyyo.cli.texts.invalid-url` for a URL that is not `https` or local.
 * @throws {TextFileVersionError}, {InvalidTextError} for a file that is not a catalog file.
 * @throws {CliCommandError} when the server answers a call with an error, or not in time.
 */
export async function sendTexts(
  sources: readonly string[],
  url: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  timeoutMs: number = TEXT_SERVER_TIMEOUT_MS,
): Promise<TextsSent[]> {
  checkServerUrl(url);
  const files = sources.flatMap((s) =>
    fs.statSync(s).isDirectory()
      ? fs
          .readdirSync(s)
          .filter((f) => f.endsWith('.json'))
          .sort()
          .map((f) => path.join(s, f))
      : [s],
  );
  const token = env[TEXT_SERVER_TOKEN];
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...(token === undefined || token === '' ? {} : { authorization: `Bearer ${token}` }),
  };
  const base = url.replace(/\/+$/, '');
  const sent: TextsSent[] = [];
  for (const file of files) {
    const incoming = textCatalogFiles.read(JSON.parse(fs.readFileSync(file, 'utf8')) as unknown);
    const address = `${base}/leyyo/text-catalogs/${encodeURIComponent(incoming.name)}`;
    const read = await call(address, 'GET', { headers }, timeoutMs);
    let current: TextCatalog | undefined;
    if (read.status !== 404) {
      check(read, 'GET', address);
      current = textCheck.catalog(await read.json());
    }
    const merged = textCatalogFiles.merge(current, incoming);
    if (merged.added.length > 0) {
      const write = await call(
        address,
        'PUT',
        {
          method: 'PUT',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({
            type: merged.catalog.type,
            values: merged.catalog.values,
            by: 'leyyo texts send',
          }),
        },
        timeoutMs,
      );
      check(write, 'PUT', address);
    }
    sent.push({ name: incoming.name, added: merged.added, isNew: current === undefined });
  }
  return sent;
}

/**
 * The URL of a text server, checked: `https`, or plain `http` to this machine only, since the token
 * goes with every call.
 * @throws {DeveloperError} `leyyo.cli.texts.invalid-url`.
 */
function checkServerUrl(url: string): void {
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    parsed = undefined;
  }
  const isSafe =
    parsed !== undefined &&
    (parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        (LOCAL_HOSTS.has(parsed.hostname) || parsed.hostname.endsWith('.localhost'))));
  if (!isSafe) {
    throw new DeveloperError(
      'leyyo.cli.texts.invalid-url',
      `The text server URL must be https, or http to this machine: ${url}`,
      {
        url,
        hint: 'leyyo texts send sends the token of LEYYO_TEXT_SERVER_TOKEN with every call; over plain http to another host anyone on the way could read it.',
        fix: 'Give an https URL (--url https://texts.example.com), or http://localhost:<port> for a local server.',
      },
    );
  }
}

/**
 * A call of the text server that ends after `timeoutMs`.
 * @throws {CliCommandError} when it cannot be made or does not end in time.
 */
async function call(
  address: string,
  method: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  try {
    return await fetch(address, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw CliCommandError.from(e, {
      command: `${method} ${address}`,
      project: 'the text server',
    });
  }
}

/** Fails on an answer that is not a success. */
function check(answer: Response, method: string, address: string): void {
  if (!answer.ok) {
    throw new CliCommandError({
      command: `${method} ${address} (${String(answer.status)})`,
      project: 'the text server',
    });
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The string values of an object, by key. */
function strings(body: Record<string, unknown>): [string, string][] {
  return Object.entries(body).flatMap(([k, v]) =>
    typeof v === 'string' ? [[k, v] as [string, string]] : [],
  );
}
