import fs from 'node:fs';
import path from 'node:path';
import { ts } from 'ts-morph';
import { readEnv } from './dev-env.ts';
import { staticProject } from './static-project.ts';

/**
 * An exception of the transport policy of `@leyyo/core` written in a project: a connection that
 * may leave the machine without verified TLS.
 */
export interface TransportExceptionEntry {
  /** The file and its line, relative to the root: `.env:4`, `src/db.ts:12`. */
  readonly file: string;
  /**
   * What sets it: a `<PREFIX>_INSECURE_REASON` key, `insecure` (the option in code) or
   * `TRANSPORT_TRUSTED_HOSTS`.
   */
  readonly key: string;
  /** The reason as written; `undefined` when the code gives no literal (`insecure: options.insecure`). */
  readonly reason: string | undefined;
  /** The patterns of `TRANSPORT_TRUSTED_HOSTS`, as written; only on that key. */
  readonly hosts?: string;
}

/** What `transportExceptions.find` found in a package: the exceptions and what to warn of. */
export interface TransportExceptionScan {
  readonly exceptions: readonly TransportExceptionEntry[];
  /** A blank reason or trusted hosts without a reason; `file` as in the entries. */
  readonly warnings: readonly { readonly file: string; readonly message: string }[];
}

/**
 * The transport exceptions of a package, read statically for `leyyo doctor` (common-1660): what
 * `transportPolicy.exceptions()` and the health check `transport-exceptions` list at runtime.
 *
 * - every `<PREFIX>_INSECURE_REASON` key of the env files (`.env`, `.env.*`) and the config files
 *   (`config/*.json`, their flat keys) of the package; a blank one in an example file
 *   (`.env.example`, `.env.sample`, `.env.template`) is a placeholder and skipped;
 * - the same keys in the `config.preset({ ... })` calls of the code of `src` (common-2069,
 *   `staticProject.presets`), which give them as the environment would;
 * - every `insecure:` option in the code of `src`, with its `reason` when it is a literal;
 * - `TRANSPORT_TRUSTED_HOSTS`, with `TRANSPORT_TRUSTED_REASON` of the same file, else of its base
 *   file (`.env` for an env file, `config/default.json` for a config file).
 *
 * A blank reason is a warning (the core refuses it in `staging` and `production`,
 * `leyyo.core.transport.no-reason`), and so is an `insecure` without `reason` (no exception at
 * all) and trusted hosts without a reason.
 */
export interface TransportExceptions {
  /**
   * The exceptions of the package in `folder` of `root` (`''` for the root); `sources` are its
   * `.ts` files of `src`, absolute, as doctor reads them.
   */
  find(root: string, folder: string, sources: readonly string[]): TransportExceptionScan;
}

/** A key of a connection's exception: `ORDERS_DB_INSECURE_REASON`. */
const INSECURE_KEY = /^[A-Z0-9_]+_INSECURE_REASON$/;
const TRUSTED_HOSTS = 'TRANSPORT_TRUSTED_HOSTS';
const TRUSTED_REASON = 'TRANSPORT_TRUSTED_REASON';
/** Env files whose blank values are placeholders, not settings. */
const EXAMPLE_FILES = new Set(['.env.example', '.env.sample', '.env.template']);
const BLANK =
  'the reason of the transport exception is blank; the core refuses a blank reason in staging and production (leyyo.core.transport.no-reason)';
const NO_REASON =
  'insecure has no reason, so the core takes it as no exception; give insecure: { reason } or drop it';
const NO_TRUSTED_REASON = `${TRUSTED_HOSTS} is set without ${TRUSTED_REASON}; the core refuses it in staging and production (leyyo.core.transport.no-reason)`;

/** A variable of an env or config file. */
interface Setting {
  readonly key: string;
  readonly value: string;
  readonly line: number;
}

/** The variables of one env or config file. */
interface SettingsFile {
  /** Relative to the root. */
  readonly file: string;
  readonly isExample: boolean;
  /** A file of `config/`, not an env file. */
  readonly isConfig: boolean;
  /** `.env` or `config/default.json`: the trusted reason falls back to it. */
  readonly isBase: boolean;
  readonly settings: readonly Setting[];
}

class TransportExceptionsImpl implements TransportExceptions {
  find(root: string, folder: string, sources: readonly string[]): TransportExceptionScan {
    const exceptions: TransportExceptionEntry[] = [];
    const warnings: { file: string; message: string }[] = [];
    const files = this._settingsFiles(root, folder);
    for (const file of files) {
      // An env file falls back to `.env`, a config file to `config/default.json`.
      const base = files.find((f) => f.isBase && f.isConfig === file.isConfig)?.settings ?? [];
      for (const setting of file.settings) {
        const at = `${file.file}:${String(setting.line)}`;
        const isBlank = setting.value.trim() === '';
        if (INSECURE_KEY.test(setting.key)) {
          if (isBlank && file.isExample) {
            continue;
          }
          exceptions.push({ file: at, key: setting.key, reason: setting.value });
          if (isBlank) {
            warnings.push({ file: at, message: `${setting.key}: ${BLANK}` });
          }
        } else if (setting.key === TRUSTED_HOSTS && !isBlank) {
          const reason =
            file.settings.find((s) => s.key === TRUSTED_REASON) ??
            base.find((s) => s.key === TRUSTED_REASON);
          exceptions.push({
            file: at,
            key: TRUSTED_HOSTS,
            reason: reason?.value,
            hosts: setting.value,
          });
          if (reason === undefined) {
            warnings.push({ file: at, message: NO_TRUSTED_REASON });
          } else if (reason.value.trim() === '' && !file.isExample) {
            warnings.push({ file: at, message: `${TRUSTED_REASON}: ${BLANK}` });
          }
        }
      }
    }
    this._presetExceptions(root, folder, exceptions, warnings);
    for (const source of sources) {
      this._codeExceptions(root, source, exceptions, warnings);
    }
    return { exceptions, warnings };
  }

  /**
   * The exceptions given in code as the environment would give them: the keys of the
   * `config.preset({ ... })` calls of the package's sources. A value that is computed has no
   * reason to read (`reason` is `undefined`) and is not judged.
   */
  private _presetExceptions(
    root: string,
    folder: string,
    exceptions: TransportExceptionEntry[],
    warnings: { file: string; message: string }[],
  ): void {
    const { entries } = staticProject.presets(path.join(root, folder));
    const reason = entries.find((e) => e.key === TRUSTED_REASON);
    for (const entry of entries) {
      const at = path.join(folder, entry.file);
      if (INSECURE_KEY.test(entry.key)) {
        exceptions.push({ file: at, key: entry.key, reason: entry.value });
        if (entry.value?.trim() === '') {
          warnings.push({ file: at, message: `${entry.key}: ${BLANK}` });
        }
      } else if (entry.key === TRUSTED_HOSTS && entry.value?.trim() !== '') {
        exceptions.push({
          file: at,
          key: TRUSTED_HOSTS,
          reason: reason?.value,
          ...(entry.value === undefined ? {} : { hosts: entry.value }),
        });
        if (reason === undefined) {
          warnings.push({ file: at, message: NO_TRUSTED_REASON });
        } else if (reason.value?.trim() === '') {
          warnings.push({ file: at, message: `${TRUSTED_REASON}: ${BLANK}` });
        }
      }
    }
  }

  /** The env files (`.env`, `.env.*`) and config files (`config/*.json`) of a package. */
  private _settingsFiles(root: string, folder: string): SettingsFile[] {
    const dir = path.join(root, folder);
    if (!fs.existsSync(dir)) {
      return [];
    }
    const env = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && (e.name === '.env' || e.name.startsWith('.env.')))
      .map((e) => e.name)
      .sort()
      .map((name) => ({
        file: path.join(folder, name),
        isExample: EXAMPLE_FILES.has(name),
        isConfig: false,
        isBase: name === '.env',
        settings: readEnv(fs.readFileSync(path.join(dir, name), 'utf8')),
      }));
    const configDir = path.join(dir, 'config');
    const config = fs.existsSync(configDir)
      ? fs
          .readdirSync(configDir, { withFileTypes: true })
          .filter((e) => e.isFile() && e.name.endsWith('.json'))
          .map((e) => e.name)
          .sort()
          .map((name) => ({
            file: path.join(folder, 'config', name),
            isExample: false,
            isConfig: true,
            isBase: name === 'default.json',
            settings: this._jsonSettings(fs.readFileSync(path.join(configDir, name), 'utf8')),
          }))
      : [];
    return [...env, ...config];
  }

  /**
   * The flat string keys of a config file (`{ "ORDERS_DB_INSECURE_REASON": "..." }`), each with
   * the line its key stands on; a file that is no JSON object gives none.
   */
  private _jsonSettings(text: string): Setting[] {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return [];
    }
    if (typeof json !== 'object' || json === null || Array.isArray(json)) {
      return [];
    }
    const lines = text.split(/\r?\n/);
    return Object.entries(json)
      .filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === 'string' &&
          (INSECURE_KEY.test(entry[0]) ||
            entry[0] === TRUSTED_HOSTS ||
            entry[0] === TRUSTED_REASON),
      )
      .map(([key, value]) => ({
        key,
        value,
        line: lines.findIndex((l) => l.includes(`"${key}"`)) + 1,
      }));
  }

  /** The `insecure:` options of the code of one file. */
  private _codeExceptions(
    root: string,
    file: string,
    exceptions: TransportExceptionEntry[],
    warnings: { file: string; message: string }[],
  ): void {
    const text = fs.readFileSync(file, 'utf8');
    if (!/\binsecure\s*:/.test(text)) {
      return;
    }
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && this._nameOf(node.name) === 'insecure') {
        const value = node.initializer;
        if (!this._isNothing(value)) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          const at = `${path.relative(root, file)}:${String(line)}`;
          const given = ts.isObjectLiteralExpression(value)
            ? this._reasonOf(value)
            : { isGiven: true, reason: undefined };
          exceptions.push({ file: at, key: 'insecure', reason: given.reason });
          if (!given.isGiven) {
            warnings.push({ file: at, message: NO_REASON });
          } else if (given.reason?.trim() === '') {
            warnings.push({ file: at, message: `insecure: ${BLANK}` });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  /**
   * The `reason` of an `insecure: { reason }` object: whether it has one, and its text when it is
   * a literal.
   */
  private _reasonOf(value: ts.ObjectLiteralExpression): {
    readonly isGiven: boolean;
    readonly reason: string | undefined;
  } {
    const property = value.properties.find(
      (p) => p.name !== undefined && this._nameOf(p.name) === 'reason',
    );
    if (property === undefined) {
      return { isGiven: false, reason: undefined };
    }
    const initializer = ts.isPropertyAssignment(property) ? property.initializer : undefined;
    const isLiteral =
      initializer !== undefined &&
      (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer));
    return { isGiven: true, reason: isLiteral ? initializer.text : undefined };
  }

  /** `undefined`, `null` or a boolean: no exception. */
  private _isNothing(value: ts.Expression): boolean {
    return (
      (ts.isIdentifier(value) && value.text === 'undefined') ||
      value.kind === ts.SyntaxKind.NullKeyword ||
      value.kind === ts.SyntaxKind.TrueKeyword ||
      value.kind === ts.SyntaxKind.FalseKeyword
    );
  }

  /** The text of a property name: an identifier or a string literal. */
  private _nameOf(name: ts.PropertyName): string | undefined {
    return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
  }
}

/** The transport exceptions of a package, read statically. */
export const transportExceptions: TransportExceptions = new TransportExceptionsImpl();
