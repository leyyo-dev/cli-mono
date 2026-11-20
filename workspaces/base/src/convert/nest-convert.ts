import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import { Node, Project, QuoteKind, SyntaxKind, type SourceFile } from 'ts-morph';
import { NestFile, type ConvertFacts, type ConvertPlace } from './nest-file.ts';
import { CONVERT_TODO, isNestModule, MAPPED_TYPES, NEST } from './nest-tables.ts';

export type { ConvertPlace } from './nest-file.ts';

/** How `leyyo convert nest` runs. */
export interface ConvertOptions {
  /** Writes the converted files; without it only the report is made (`--dry-run`). */
  readonly isWrite?: boolean;
  /** The FQN prefix of the converted classes; from the package name without it. */
  readonly fqn?: string;
}

/** What `leyyo convert nest` did, or would do, to a project. */
export interface ConvertReport {
  /** The project folder. */
  readonly dir: string;
  readonly isWrite: boolean;
  /** The FQN prefix used, when there was one. */
  readonly prefix: string | undefined;
  /** What converts by itself. */
  readonly converted: readonly ConvertPlace[];
  /** What is left by hand, marked `// TODO(leyyo-convert): ...` in the code. */
  readonly todos: readonly ConvertPlace[];
  /** The files that change (relative). */
  readonly changed: readonly string[];
  /** The files written (absolute); empty in a dry run. */
  readonly written: readonly string[];
  /** The packages to remove and to add, for the developer's package manager. */
  readonly dependencies: { readonly remove: readonly string[]; readonly add: readonly string[] };
  /** The share of the places that convert by themselves, 0 to 100. */
  readonly percent: number;
}

/** The files a converter reads: the sources; the tests are listed for the developer. */
const SOURCES = ['src/**/*.ts', '!src/**/*.d.ts', '!src/**/*.spec.ts', '!src/assets/**'];
const TESTS = ['src/**/*.spec.ts', 'test/**/*.ts'];

/**
 * `leyyo convert nest`: turns a NestJS project into a Leyyo one with ts-morph (leyyo/cli-mono todo
 * [3]): modules removed (their classes imported for their side effects), providers with
 * `@Inject` accessors, controllers with their routes and one input DTO per route, class-validator
 * DTOs as `@Field`s and rules, the exceptions as the errors of `@leyyo/core`, the entry point,
 * the legacy decorator options of tsconfig.json. What it cannot convert it marks with
 * `// TODO(leyyo-convert): ...` and lists in the report; nothing is skipped silently. Without
 * `isWrite` no file is touched.
 * @throws {DeveloperError} `leyyo.cli.convert.no-project` when `dir` has no package.json,
 * `leyyo.cli.convert.not-nest` when it does not use NestJS.
 */
export function convertNest(dir: string, options: ConvertOptions = {}): ConvertReport {
  const pkgFile = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgFile)) {
    throw new DeveloperError('leyyo.cli.convert.no-project', `No package.json in ${dir}`, {
      dir,
      hint: 'leyyo convert nest converts one NestJS project: the folder of its package.json.',
      fix: 'Run it in the folder of the NestJS project, or name it: leyyo convert nest <dir>.',
    });
  }
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as {
    name?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (!Object.keys(deps).some((d) => d.startsWith('@nestjs/'))) {
    throw new DeveloperError('leyyo.cli.convert.not-nest', `${dir} does not depend on NestJS`, {
      dir,
      hint: 'leyyo convert nest reads the decorators of @nestjs/* packages; a project without them has nothing to convert.',
      fix: 'Run it in a NestJS project (one with @nestjs/common in its package.json).',
    });
  }
  const isWrite = options.isWrite === true;
  const prefix = options.fqn ?? prefixOf(pkg.name);
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    manipulationSettings: { quoteKind: QuoteKind.Single },
  });
  project.addSourceFilesAtPaths(
    SOURCES.map((s) => (s.startsWith('!') ? `!${dir}/${s.slice(1)}` : `${dir}/${s}`)),
  );
  const files = project.getSourceFiles();
  const facts: ConvertFacts = { prefix, ...factsOf(files) };
  const converted: ConvertPlace[] = [];
  const todos: ConvertPlace[] = [];
  const changed: string[] = [];
  const written: string[] = [];
  const add = new Set<string>();
  for (const sf of files) {
    const rel = relative(dir, sf.getFilePath());
    const file = new NestFile(sf, rel, facts);
    if (!file.isNest && !sf.getFullText().includes('NestFactory')) {
      continue;
    }
    const before = sf.getFullText();
    const after = file.run();
    converted.push(...file.converted);
    todos.push(...file.todos);
    for (const [module, names] of file.needs) {
      if (names.size > 0 && after?.includes(`'${module}'`) === true) {
        add.add(module);
      }
    }
    if (after !== undefined && after !== before) {
      changed.push(rel);
      if (isWrite) {
        fs.writeFileSync(sf.getFilePath(), after);
        written.push(sf.getFilePath());
      }
    }
  }
  for (const test of testFiles(dir)) {
    todos.push({
      file: test,
      line: 1,
      what: 'a Jest test with Test.createTestingModule: rewrite it on Vitest with the test kit of @leyyo/test (testKit, overrides)',
    });
  }
  const tsconfig = tsconfigOf(dir);
  if (tsconfig !== undefined) {
    converted.push({
      file: 'tsconfig.json',
      line: tsconfig.line,
      what: 'experimentalDecorators and emitDecoratorMetadata removed: TC39 decorators',
    });
    changed.push('tsconfig.json');
    if (isWrite) {
      fs.writeFileSync(path.join(dir, 'tsconfig.json'), tsconfig.text);
      written.push(path.join(dir, 'tsconfig.json'));
    }
  }
  if (Object.keys(deps).includes(NEST.config)) {
    todos.push({
      file: 'package.json',
      line: 1,
      what: '@nestjs/config: every config key becomes a field of a @Config DTO (leyyo g config <Name>), read with config.get(<Name>)',
    });
  }
  const remove = Object.keys(deps)
    .filter((d) => isNestModule(d) || d === 'rxjs')
    .sort();
  const total = converted.length + todos.length;
  return {
    dir,
    isWrite,
    prefix,
    converted,
    todos,
    changed,
    written,
    dependencies: { remove, add: [...add].sort() },
    percent: total === 0 ? 100 : Math.round((converted.length / total) * 100),
  };
}

/** The FQN prefix of a package name: `@velo/bike-catalog` → `velo.bikecatalog`. */
function prefixOf(name: string | undefined): string | undefined {
  if (name === undefined) {
    return undefined;
  }
  const prefix = name
    .toLowerCase()
    .replace(/^@/, '')
    .split('/')
    .map((s) => s.replace(/[^a-z0-9]/g, ''))
    .filter((s) => s !== '')
    .join('.');
  return prefix === '' ? undefined : prefix;
}

/** The DTO classes and enums of the project, known before any file is converted. */
function factsOf(files: readonly SourceFile[]): { dtos: Set<string>; enums: Set<string> } {
  const dtos = new Set<string>();
  const enums = new Set<string>();
  for (const sf of files) {
    const imports = new Map<string, string>();
    for (const decl of sf.getImportDeclarations()) {
      for (const named of decl.getNamedImports()) {
        imports.set(
          named.getAliasNode()?.getText() ?? named.getName(),
          decl.getModuleSpecifierValue(),
        );
      }
    }
    const isValidation = (name: string): boolean => {
      const module = imports.get(name);
      return (
        module === NEST.validator ||
        module === NEST.transformer ||
        (module === NEST.swagger && name.startsWith('ApiProperty'))
      );
    };
    for (const e of sf.getEnums()) {
      enums.add(e.getName());
    }
    for (const cls of sf.getClasses()) {
      const name = cls.getName();
      if (name === undefined) {
        continue;
      }
      const base = cls.getExtends()?.getExpression();
      const isMapped =
        base !== undefined &&
        Node.isCallExpression(base) &&
        MAPPED_TYPES.has(base.getExpression().getText());
      if (
        isMapped ||
        cls.getProperties().some((p) => p.getDecorators().some((d) => isValidation(d.getName())))
      ) {
        dtos.add(name);
      }
    }
    // The types of whole route inputs (`@Body() dto: CreateBikeDto`) are DTOs too.
    for (const p of sf.getDescendantsOfKind(SyntaxKind.Parameter)) {
      const d = p.getDecorators()[0];
      const type = p.getTypeNode()?.getText();
      if (
        d !== undefined &&
        ['Body', 'Query'].includes(d.getName()) &&
        d.getArguments().length === 0 &&
        type !== undefined &&
        /^\w+$/.test(type)
      ) {
        dtos.add(type);
      }
    }
  }
  return { dtos, enums };
}

/** The test files of the project (Jest), relative; they are converted by hand. */
function testFiles(dir: string): string[] {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
  });
  project.addSourceFilesAtPaths(TESTS.map((t) => `${dir}/${t}`));
  return project
    .getSourceFiles()
    .map((f) => relative(dir, f.getFilePath()))
    .sort();
}

/** tsconfig.json without the options of legacy decorators; `undefined` when it has none. */
function tsconfigOf(dir: string): { text: string; line: number } | undefined {
  const file = path.join(dir, 'tsconfig.json');
  if (!fs.existsSync(file)) {
    return undefined;
  }
  const text = fs.readFileSync(file, 'utf8');
  const pattern =
    /^[ \t]*"(?:experimentalDecorators|emitDecoratorMetadata)"\s*:\s*\w+,?[ \t]*\r?\n/gm;
  const first = pattern.exec(text);
  if (first === null) {
    return undefined;
  }
  const line = text.slice(0, first.index).split('\n').length;
  return { text: text.replace(pattern, ''), line };
}

function relative(dir: string, file: string): string {
  return path.relative(dir, file).split(path.sep).join('/');
}

/** The report as text: the share, what converts, what is left by hand, the dependencies. */
export function renderConvertReport(report: ConvertReport): string {
  const lines: string[] = [];
  const mode = report.isWrite ? 'converted' : 'dry run, no file touched';
  lines.push(
    `leyyo convert nest (${mode}): ${String(report.percent)}% converts by itself, ${String(report.todos.length)} place(s) by hand, ${String(report.changed.length)} file(s) change`,
  );
  lines.push(`FQN prefix: ${report.prefix ?? '(none: give one with --fqn <prefix>)'}`);
  lines.push('', `Converted (${String(report.converted.length)}):`);
  lines.push(...grouped(report.converted));
  lines.push('', `By hand (${String(report.todos.length)}), marked // ${CONVERT_TODO}: ...:`);
  lines.push(...grouped(report.todos));
  lines.push('', 'Dependencies:');
  lines.push(`  remove: ${report.dependencies.remove.join(' ') || '(none)'}`);
  lines.push(`  add:    ${report.dependencies.add.join(' ') || '(none)'}`);
  lines.push(
    '',
    'Next: install the dependencies (leyyo add <package>), set "type": "module" in package.json, run leyyo gen and leyyo fill, then grep the marks: grep -rn "TODO(leyyo-convert)" src',
    '',
  );
  return lines.join('\n');
}

/** The places of a report under their files, by line. */
function grouped(places: readonly ConvertPlace[]): string[] {
  const byFile = new Map<string, ConvertPlace[]>();
  for (const p of places) {
    const list = byFile.get(p.file) ?? [];
    list.push(p);
    byFile.set(p.file, list);
  }
  const lines: string[] = [];
  for (const [file, list] of [...byFile].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`  ${file}`);
    for (const p of [...list].sort((a, b) => a.line - b.line)) {
      lines.push(`    ${String(p.line).padStart(4)}  ${p.what}`);
    }
  }
  return lines;
}
