import fs from 'node:fs';
import path from 'node:path';

/** The fields of a package.json that tell whether a package keeps the texts of its errors. */
export interface ErrorTextsJson {
  readonly keywords?: readonly string[];
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

/**
 * Whether a package keeps the texts of its errors and validators in `src/assets/i18n/en.json`
 * (cli-461, the user 2026-12-16). The message of `@ErrorDef` / `defineValidator` stays in the code
 * always; the language file is only read through the i18n packages, so it is kept by:
 * - a component (the leyyo `key` types `x-be-component`, `x-nj-component`, `x-js-component`,
 *   `x-ng-component`): its texts serve the applications that use it, which may read them
 *   (the leyyo `txt.1.1`, `txt.1.5`);
 * - a package that depends on the i18n packages at runtime (`dependencies` or
 *   `peerDependencies`): `@leyyo/common-i18n`, which reads the language files, or a package of
 *   leyyo/i18n-mono (`@leyyo/i18n`, `@leyyo/i18n-client`, ...), which works with it.
 *
 * A development dependency does not count (it is not there when the service runs), and neither
 * does an existing `src/assets/i18n` folder: the generator writes it for the texts of literals and
 * enums too, so it says nothing about whether anything reads it.
 */
export interface ErrorTexts {
  /** Whether the package of this package.json keeps them. */
  isKept(json: ErrorTextsJson): boolean;
  /** Whether the package in `dir` keeps them; `false` without a readable package.json. */
  isKeptIn(dir: string): boolean;
}

const COMPONENTS: readonly string[] = [
  'x-be-component',
  'x-nj-component',
  'x-js-component',
  'x-ng-component',
];
const I18N_PACKAGE = /^@leyyo\/(?:common-i18n|i18n(?:-[a-z0-9-]+)?)$/;

class ErrorTextsImpl implements ErrorTexts {
  isKept(json: ErrorTextsJson): boolean {
    if ((json.keywords ?? []).some((k) => COMPONENTS.includes(k))) {
      return true;
    }
    return [json.dependencies, json.peerDependencies].some((deps) =>
      Object.keys(deps ?? {}).some((name) => I18N_PACKAGE.test(name)),
    );
  }

  isKeptIn(dir: string): boolean {
    try {
      return this.isKept(
        JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as ErrorTextsJson,
      );
    } catch {
      return false;
    }
  }
}

/** Whether a package keeps the texts of its errors in its language file. */
export const errorTexts: ErrorTexts = new ErrorTextsImpl();
