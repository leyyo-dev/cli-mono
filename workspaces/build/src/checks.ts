import fs from 'node:fs';
import path from 'node:path';
import type { Manifest, ManifestEntry } from './manifest.ts';

/** A rule the sources of a package break, found in its manifest. */
export interface ManifestProblem {
  /** The rule: `txt.1.5`, `g:fil.1.1`, `env.3.1`. */
  readonly rule: string;
  /** The file, relative to the package. */
  readonly file: string;
  readonly message: string;
}

/** The dotted suffix of the file of each stereotype that has one (`service` → `*.service.ts`). */
const SUFFIXES: Readonly<Record<string, string>> = {
  service: 'service',
  dto: 'dto',
  config: 'config',
  settings: 'settings',
  error: 'error',
  asl: 'ctx',
  controller: 'controller',
  remote: 'remote',
  contract: 'api',
};

type Texts = Record<string, Record<string, string> | undefined>;

function textsOf(dir: string): Texts | undefined {
  const file = path.join(dir, 'src', 'assets', 'i18n', 'en.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Texts;
  } catch {
    return undefined;
  }
}

/** The root key of the error texts of an FQN (`leyyo.bulk.X` → `leyyo.bulk.error`). */
function errorRootOf(fqn: string): string {
  return `${fqn.split('.').slice(0, -1).join('.')}.error`;
}

/** Every exported error, validator, literal and enum has its English texts (`txt.1.5`). */
function checkTexts(dir: string, manifest: Manifest): ManifestProblem[] {
  const texts = textsOf(dir);
  const file = 'src/assets/i18n/en.json';
  const problems: ManifestProblem[] = [];
  for (const e of manifest.entries) {
    if (!e.isExported || e.fqn === undefined) {
      continue;
    }
    // Developer errors have no texts (txt.1.5).
    const isDeveloper = e.parent === 'DeveloperError' || e.parent === 'LateSetupError';
    if ((e.kind === 'error' && !isDeveloper) || e.kind === 'validator') {
      const root = errorRootOf(e.fqn);
      if (texts?.[root]?.[e.name] === undefined) {
        problems.push({
          rule: 'txt.1.5',
          file,
          message: `no text for ${e.kind} ${e.name} under "${root}"`,
        });
      }
    } else if ((e.kind === 'literal' || e.kind === 'enum') && e.values !== undefined) {
      const missing = e.values.filter((v) => texts?.[e.fqn ?? '']?.[v] === undefined);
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
 * A file that holds one class of a stereotype with a suffix is named `<name>.<suffix>.ts`
 * (`g:fil.1.1`); a config section lives in `src/config` (`env.3.1`). A file holding several
 * classes of one kind (`errors.ts`) is left alone.
 */
function checkFiles(manifest: Manifest): ManifestProblem[] {
  const byFile = new Map<string, ManifestEntry[]>();
  for (const e of manifest.entries) {
    byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
  }
  const problems: ManifestProblem[] = [];
  for (const [file, entries] of byFile) {
    const kinds = new Set(entries.map((e) => e.kind));
    for (const kind of kinds) {
      const suffix = SUFFIXES[kind];
      const ofKind = entries.filter((e) => e.kind === kind);
      const main = ofKind[0];
      if (suffix === undefined || main === undefined || ofKind.length > 1 || kinds.size > 1) {
        continue;
      }
      if (!file.endsWith(`.${suffix}.ts`)) {
        problems.push({
          rule: 'g:fil.1.1',
          file,
          message: `the ${kind} ${main.name} lives in a file named *.${suffix}.ts`,
        });
      }
      if (kind === 'config' && !file.startsWith('src/config/')) {
        problems.push({
          rule: 'env.3.1',
          file,
          message: `the config section ${main.name} lives in src/config/`,
        });
      }
    }
  }
  return problems;
}

/** The problems a manifest shows: missing texts and file names that do not fit the stereotype. */
export function manifestProblems(dir: string, manifest: Manifest): ManifestProblem[] {
  return [...checkTexts(dir, manifest), ...checkFiles(manifest)];
}
