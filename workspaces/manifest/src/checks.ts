import fs from 'node:fs';
import path from 'node:path';
import { dependencyFile } from './dependency-file.ts';
import { errorTexts } from './error-texts.ts';
import { linkedDir } from './installed.ts';
import type { Manifest } from './manifest.ts';
import { manifestRef, type RefTarget } from './manifest-ref.ts';
import { packageJson } from './package-json.ts';

/** A rule the sources of a package break, found in its manifest. */
export interface ManifestProblem {
  /** The rule: `txt.1.5`. */
  readonly rule: string;
  /** The file, relative to the package. */
  readonly file: string;
  readonly message: string;
}

/**
 * The error classes of `@leyyo/core` whose mistakes are a developer's: they have no texts
 * (`txt.1.5`). Neither has an FQN today; one it gets later is its name below `leyyo.core`.
 */
const DEVELOPER_ERRORS: readonly RefTarget[] = ['DeveloperError', 'LateSetupError'].map((name) => ({
  package: '@leyyo/core',
  name,
  fqn: `leyyo.core.${name}`,
}));

type Texts = Record<string, Record<string, string> | undefined>;

function textsOf(dir: string): Texts | undefined {
  const file = path.join(dir, 'src', 'assets', 'i18n', 'en.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Texts;
  } catch {
    return undefined;
  }
}

/**
 * The texts of the packages the package in `dir` depends on: a literal whose list a types-only
 * package exports has its texts there, beside the list.
 */
function dependencyTextsOf(dir: string): Texts[] {
  const json = packageJson.need(dir) as Partial<
    Record<'dependencies' | 'peerDependencies', Record<string, string>>
  >;
  return Object.keys({ ...json.dependencies, ...json.peerDependencies }).flatMap((name) => {
    const folder = linkedDir(dir, name);
    const file = ['src', 'dist']
      .map((sub) => path.join(sub, 'assets', 'i18n', 'en.json'))
      .find((f) => folder !== undefined && fs.existsSync(path.join(folder, f)));
    const texts =
      folder === undefined || file === undefined ? undefined : dependencyFile.read(folder, file);
    return texts === undefined ? [] : [texts as Texts];
  });
}

/** The root key of the error texts of an FQN (`leyyo.bulk.X` → `leyyo.bulk.error`). */
function errorRootOf(fqn: string): string {
  return `${fqn.split('.').slice(0, -1).join('.')}.error`;
}

/**
 * Every exported error, validator, literal and enum has its English texts (`txt.1.5`); the errors
 * and validators only in a package that keeps their texts (`errorTexts`, cli-461).
 */
function checkTexts(dir: string, manifest: Manifest): ManifestProblem[] {
  const texts = textsOf(dir);
  // Read only when a text is missing here.
  let others: Texts[] | undefined;
  // An application without the i18n packages keeps the messages of its errors in the code only.
  const hasErrorTexts = errorTexts.isKeptIn(dir);
  const file = 'src/assets/i18n/en.json';
  const problems: ManifestProblem[] = [];
  for (const e of manifest.entries) {
    if (!e.isExported || e.fqn === undefined) {
      continue;
    }
    // Developer errors have no texts (txt.1.5).
    const isDeveloper = DEVELOPER_ERRORS.some((t) => manifestRef.names(e.parent, manifest, t));
    if ((e.kind === 'error' && !isDeveloper) || e.kind === 'validator') {
      if (!hasErrorTexts) {
        continue;
      }
      const root = errorRootOf(e.fqn);
      if (texts?.[root]?.[e.name] === undefined) {
        problems.push({
          rule: 'txt.1.5',
          file,
          message: `no text for ${e.kind} ${e.name} under "${root}"`,
        });
      }
    } else if ((e.kind === 'literal' || e.kind === 'enum') && e.values !== undefined) {
      const { fqn } = e;
      let missing = e.values.filter((v) => texts?.[fqn]?.[v] === undefined);
      if (missing.length > 0) {
        others ??= dependencyTextsOf(dir);
        for (const other of others) {
          missing = missing.filter((v) => other[fqn]?.[v] === undefined);
        }
      }
      if (missing.length > 0) {
        problems.push({
          rule: 'txt.1.5',
          file,
          message: `no text for ${e.name} values ${missing.join(', ')} under "${e.fqn}"`,
        });
      }
    }
  }
  return problems;
}

/**
 * The problems a manifest shows across the files of a package: missing texts. The checks of
 * single files (file names, the config folder, imports of hooks, topic names, the keys of
 * developer errors and warnings, FQNs by hand) and the size of classes are ESLint rules of
 * `@leyyo/cli-eslint`, which `leyyo doctor` runs.
 */
export function manifestProblems(dir: string, manifest: Manifest): ManifestProblem[] {
  return checkTexts(dir, manifest);
}
