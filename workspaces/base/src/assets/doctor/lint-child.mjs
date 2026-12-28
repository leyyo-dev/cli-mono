// The ESLint run of `leyyo doctor` (doctor-lint.ts), in a process of its own: the project's
// ESLint and @leyyo/cli-eslint load the project's @leyyo/core, which would be a second copy in the
// process of the CLI (cli-33). Input: one JSON argument { root, isFix, rules, folders, plugin }.
// Output: one JSON line { setup: string[], found: Finding[], fixed: Finding[], error?: string }.
import fs from 'node:fs';
import { createRequire, enableCompileCache } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The project's ESLint, its plugins and TypeScript: compiled once for the runs that follow.
enableCompileCache();

const input = JSON.parse(process.argv[2] ?? '{}');
const { root, isFix, folders, plugin: PLUGIN } = input;
const RULES = new Set(input.rules);

// The rule of typescript-eslint doctor reports; off is off, and nothing said is a recommendation.
const TYPE_IMPORTS = '@typescript-eslint/consistent-type-imports';
// Doctor writes the fixes of Leyyo's rules only (doctor-lint.ts).
const isFixed = (id) => RULES.has(id) && id.startsWith('leyyo/');

const out = { setup: [], found: [], fixed: [] };
const done = () => {
  process.stdout.write(`${JSON.stringify(out)}\n`);
};

async function load(name) {
  let entry;
  try {
    entry = createRequire(path.join(root, 'package.json')).resolve(name);
  } catch {
    return undefined;
  }
  return import(pathToFileURL(entry).href);
}

function firstSource(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.ts')) {
      return file;
    }
    if (entry.isDirectory() && entry.name !== 'assets') {
      const found = firstSource(file);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

const Engine = await load('eslint');
if (Engine?.ESLint === undefined) {
  out.noEslint = true;
  done();
  process.exit(0);
}
const patterns = folders.map((folder) => path.posix.join(folder, 'src/**/*.ts'));
const loaded = (await load(PLUGIN))?.default;
if (loaded === undefined) {
  out.noPlugin = true;
  done();
  process.exit(0);
}
const recommended = Array.isArray(loaded.configs?.recommended) ? loaded.configs.recommended : [];
const rules = Object.fromEntries(
  recommended.flatMap((c) => Object.entries(c.rules ?? {})).filter(([rule]) => RULES.has(rule)),
);
const base = {
  cwd: root,
  errorOnUnmatchedPattern: false,
  ruleFilter: ({ ruleId }) => RULES.has(ruleId),
};
// The rules read the syntax of single files. Without the type information the project's config asks
// for (`projectService`), ESLint builds no TypeScript program for them; a rule that needs types keeps it.
const needsTypes = [...RULES].some(
  (id) => loaded.rules?.[id.replace('leyyo/', '')]?.meta?.docs?.requiresTypeChecking === true,
);
const overrides = needsTypes
  ? []
  : [{ languageOptions: { parserOptions: { projectService: false, project: null } } }];
try {
  const first = firstSource(path.join(root, folders[0] ?? '.', 'src'));
  const config =
    first === undefined ? undefined : await new Engine.ESLint(base).calculateConfigForFile(first);
  if (first !== undefined && config?.plugins?.['leyyo'] === undefined) {
    overrides.push({ plugins: { leyyo: loaded }, rules });
    out.setup.push('not-loaded');
  }
  if (
    config?.plugins?.['@typescript-eslint'] !== undefined &&
    config.rules?.[TYPE_IMPORTS] === undefined
  ) {
    overrides.push({ files: ['**/*.ts'], rules: { [TYPE_IMPORTS]: 'warn' } });
  }
  base.overrideConfig = overrides;
  const results = await new Engine.ESLint(base).lintFiles(patterns);
  const found = results.flatMap((result) =>
    result.messages
      .filter((m) => m.ruleId !== null && RULES.has(m.ruleId))
      .map((m) => ({
        rule: m.ruleId,
        file: `${path.relative(root, result.filePath)}:${String(m.line)}`,
        message: m.message,
        isFixable: m.fix !== undefined && isFixed(m.ruleId),
        ...(m.severity === 1 ? { isWarning: true } : {}),
      })),
  );
  if (isFix !== true || !found.some((p) => p.isFixable)) {
    out.found = found;
  } else {
    const fixing = new Engine.ESLint({ ...base, fix: (m) => isFixed(m.ruleId ?? '') });
    await Engine.ESLint.outputFixes(await fixing.lintFiles(patterns));
    out.found = found.filter((p) => !p.isFixable);
    out.fixed = found.filter((p) => p.isFixable);
  }
} catch (e) {
  out.error = e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e);
}
done();
