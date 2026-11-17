import fs from 'node:fs';
import path from 'node:path';
import { formatType } from '@leyyo/core';
import { Scope as TsScope, type ClassDeclaration, type SourceFile } from 'ts-morph';
import { readManifest } from './extract.ts';
import {
  decoratorOf,
  projectOf,
  relativeOf,
  TypeWriter,
  withUndefined,
  type FillProblem,
  type Scope,
} from './fill.ts';
import type { Manifest } from './manifest.ts';

/** The version of the layout of `types.json`; a reader refuses another one. */
export const TYPES_VERSION = 1;

/** Where `leyyo gen` writes the records of a package, relative to the package. */
export const TYPES_FILE = 'src/assets/leyyo/types.json';

/** A field of a record: its type expression, as `@Field` takes it. */
export interface TypeField {
  readonly type: string;
  /** The options of its format type (`Iban<{ countries: ['TR'] }>`). */
  readonly options?: unknown;
  /** The rules of its tags, in their written order. */
  readonly rules?: readonly { readonly fqn: string; readonly options?: unknown }[];
  /** `ServerSet<T>`: set by the server, its input value ignored. */
  readonly serverSet?: boolean;
  /** `Secret<T>`: masked in logs and answers. */
  readonly secret?: boolean;
}

/** The record of one type: its fields, type parameters and parents. */
export interface TypeRecord {
  readonly params?: readonly string[];
  readonly extends?: readonly string[];
  readonly fields: Readonly<Record<string, TypeField>>;
}

/** The content of `types.json`. */
export interface TypesFile {
  readonly version: number;
  readonly package: { readonly name: string; readonly version?: string | undefined };
  /** The package of each FQN scope the records refer to (`leyyo/cli-mono` [17]). */
  readonly packages: Readonly<Record<string, string>>;
  readonly types: Readonly<Record<string, TypeRecord>>;
}

/** What `generateTypes` found, and whether the file is out of date. */
export interface GenResult {
  readonly file: TypesFile;
  /** The path of `types.json`, absolute. */
  readonly path: string;
  /** Whether the file on disk differs from the generated one (or is missing). */
  readonly isStale: boolean;
  /** Whether the file was written. */
  readonly isWritten: boolean;
  readonly problems: readonly FillProblem[];
  readonly warnings: readonly FillProblem[];
}

/** Options of `generateTypes`. */
export interface GenOptions {
  /** Writes the file when it is stale; without it nothing is written (`--check`, a dry run). */
  readonly isWrite?: boolean;
}

/** The text of `types.json`: the types sorted by FQN, two spaces, a final line break. */
export function typesText(file: TypesFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Generates the records of the `@Infer` classes of the package in `dir` (`leyyo gen`): each
 * public instance field with the type expression of its TypeScript type, the names of the package
 * and of its dependencies (`deps`) as their FQNs, a format type as its validator's FQN. A class
 * without an FQN, or a field whose type has no type expression, is a problem and is left out.
 */
export function generateTypes(
  dir: string,
  deps: readonly Manifest[],
  options: GenOptions = {},
): GenResult {
  const own = readManifest(dir);
  const project = projectOf(dir);
  const writer = new TypeWriter(own, deps, project, dir);
  const problems: FillProblem[] = [];
  const warnings: FillProblem[] = [];
  const types: Record<string, TypeRecord> = {};
  for (const file of project.getSourceFiles()) {
    for (const cls of file.getClasses()) {
      if (decoratorOf(file, cls.getDecorators(), 'Infer') === undefined) {
        continue;
      }
      const record = recordOf(dir, file, cls, own, writer, problems, warnings);
      if (record !== undefined) {
        types[record.fqn] = record.record;
      }
    }
  }
  const generated: TypesFile = {
    version: TYPES_VERSION,
    package: { name: own.package.name, version: own.package.version },
    packages: {},
    types: Object.fromEntries(Object.entries(types).sort(([a], [b]) => a.localeCompare(b))),
  };
  const target = path.join(dir, TYPES_FILE);
  const text = typesText(generated);
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
  const isStale = current !== text;
  if (isStale && options.isWrite === true) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  return {
    file: generated,
    path: target,
    isStale,
    isWritten: isStale && options.isWrite === true,
    problems,
    warnings,
  };
}

/** The record of one `@Infer` class, under its FQN from the manifest. */
function recordOf(
  dir: string,
  file: SourceFile,
  cls: ClassDeclaration,
  own: Manifest,
  writer: TypeWriter,
  problems: FillProblem[],
  warnings: FillProblem[],
): { fqn: string; record: TypeRecord } | undefined {
  const name = cls.getName() ?? '(anonymous)';
  const relative = relativeOf(dir, file);
  const place = { file: relative, line: cls.getStartLineNumber(), class: name, member: undefined };
  const fqn = own.entries.find((e) => e.name === name && e.file === relative)?.fqn;
  if (fqn === undefined) {
    problems.push({
      ...place,
      message: `${name} has @Infer but no FQN; give it one (@Fqn(FQN))`,
    });
    return undefined;
  }
  const params = cls.getTypeParameters().map((t) => t.getName());
  const fields: Record<string, TypeField> = {};
  for (const p of cls.getProperties()) {
    if (
      p.isStatic() ||
      p.getScope() === TsScope.Private ||
      p.getScope() === TsScope.Protected ||
      p.getName().startsWith('#')
    ) {
      continue;
    }
    const scope: Scope = { file, params: new Set(params), problems: [], warnings: [] };
    const memberPlace = { ...place, line: p.getStartLineNumber(), member: p.getName() };
    const typeNode = p.getTypeNode();
    const reading =
      typeNode === undefined
        ? { type: writer.infer(p, scope), rules: [], serverSet: false, secret: false }
        : writer.convertField(typeNode, scope);
    warnings.push(...(scope.warnings ?? []).map((message) => ({ ...memberPlace, message })));
    if (reading.type === undefined) {
      problems.push(...scope.problems.map((message) => ({ ...memberPlace, message })));
      continue;
    }
    const type = p.hasQuestionToken() ? withUndefined(reading.type) : reading.type;
    fields[p.getName()] = {
      type: formatType(type),
      ...('options' in reading ? { options: reading.options } : {}),
      ...(reading.rules.length === 0 ? {} : { rules: reading.rules }),
      ...(reading.serverSet ? { serverSet: true } : {}),
      ...(reading.secret ? { secret: true } : {}),
    };
  }
  const parent = cls.getExtends();
  const parentFqn =
    parent === undefined
      ? undefined
      : own.entries.find((e) => e.name === parent.getExpression().getText())?.fqn;
  return {
    fqn,
    record: {
      ...(params.length === 0 ? {} : { params }),
      ...(parentFqn === undefined ? {} : { extends: [parentFqn] }),
      fields,
    },
  };
}
