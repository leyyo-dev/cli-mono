import type { Shell } from '../shell.ts';
import { compareSemver } from '@leyyo/cli-manifest';
import { registryArgs } from './registry-args.ts';

/** How long one question to a registry may take. */
const TIMEOUT_MS = 60_000;

/** Whom `registryView` asks. */
interface RegistryQuestion {
  readonly shell: Shell;
  /** The folder npm runs in: its `.npmrc` counts. */
  readonly root: string;
  /** The registry; the one npm is configured with by default. */
  readonly url?: string | undefined;
}

/**
 * What a registry says of a package, the one place `npm view` is run: the registry goes to the
 * package's scope too, and every question has the same time limit.
 */
export interface RegistryView {
  /** The latest version; `undefined` when the registry does not know it or does not answer. */
  latest(to: RegistryQuestion, name: string): string | undefined;
  /**
   * Whether the registry has `name@version`.
   * @throws {CliCommandError} when it does not answer: no answer is not a "no".
   */
  has(to: RegistryQuestion, label: string): boolean;
  /**
   * The versions of a package, lowest first; none when the registry does not know it.
   * @throws {CliCommandError} when it does not answer.
   */
  versions(to: RegistryQuestion, name: string): string[];
  /** The peer dependencies of `name@version`; none when the registry does not answer. */
  peers(to: RegistryQuestion, label: string): Readonly<Record<string, string>>;
  /** Whether a failed npm command says the registry has no such package or version (`E404`). */
  isNotFound(e: unknown): boolean;
}

class RegistryViewImpl implements RegistryView {
  latest(to: RegistryQuestion, name: string): string | undefined {
    try {
      const version = this._ask(to, name, 'version');
      return /^\d+\.\d+\.\d+/.test(version) ? version : undefined;
    } catch {
      return undefined;
    }
  }

  has(to: RegistryQuestion, label: string): boolean {
    try {
      return this._ask(to, label, 'version') !== '';
    } catch (e) {
      if (this.isNotFound(e)) {
        return false;
      }
      throw e;
    }
  }

  versions(to: RegistryQuestion, name: string): string[] {
    let output: string;
    try {
      output = this._ask(to, name, 'versions', '--json');
    } catch (e) {
      if (this.isNotFound(e)) {
        return [];
      }
      throw e;
    }
    const parsed: unknown = JSON.parse(output === '' ? '[]' : output);
    // One version comes as a string, several as an array.
    const list: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
    return list.filter((v): v is string => typeof v === 'string').sort(compareSemver);
  }

  peers(to: RegistryQuestion, label: string): Readonly<Record<string, string>> {
    try {
      const output = this._ask(to, label, 'peerDependencies', '--json');
      const parsed: unknown = JSON.parse(output === '' ? '{}' : output);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? Object.fromEntries(
            Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
          )
        : {};
    } catch {
      return {};
    }
  }

  isNotFound(e: unknown): boolean {
    const all = [e, ...((e as { $causes?: readonly unknown[] }).$causes ?? [])];
    // The error of the child process carries npm's stderr as a Buffer; ours carry a message.
    const textOf = (v: unknown): string =>
      typeof v === 'string' ? v : Buffer.isBuffer(v) ? v.toString('utf8') : '';
    return all.some((c) => {
      const { stderr, message } = c as { stderr?: unknown; message?: unknown };
      return /\bE404\b|404 Not Found|is not in this registry/i.test(
        `${textOf(stderr)} ${textOf(message)}`,
      );
    });
  }

  private _ask(to: RegistryQuestion, label: string, ...what: readonly string[]): string {
    return to.shell.capture(
      'npm',
      [
        'view',
        label,
        ...what,
        '--loglevel',
        'error',
        ...(to.url === undefined ? [] : registryArgs(label, to.url)),
      ],
      to.root,
      TIMEOUT_MS,
    );
  }
}

/** What a registry says of a package. */
export const registryView: RegistryView = new RegistryViewImpl();
