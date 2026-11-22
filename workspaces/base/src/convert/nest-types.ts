// The `{name}-types` workspace of a monorepo, where the DTOs a converted service's routes expose
// move, so a front end takes them from there (decided by the user on 2026-11-22: the DTOs of
// `@Input` / `@Output` that stand in files of their own).

import fs from 'node:fs';
import path from 'node:path';
import { Node, type SourceFile } from 'ts-morph';

/** The types workspace of the monorepo of a project. */
export interface TypesTarget {
  /** Its folder, absolute. */
  readonly dir: string;
  /** Its package name (`@velo/shop-types`). */
  readonly name: string;
  /** Its version, for the range of the dependency. */
  readonly version: string | undefined;
}

/** A DTO file moved to the types workspace (absolute paths). */
export interface TypesMove {
  readonly from: string;
  readonly to: string;
  /** The classes and enums it exports, for the index of the types package. */
  readonly names: readonly string[];
}

interface PackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly workspaces?: readonly string[] | { readonly packages?: readonly string[] };
}

function readPackage(file: string): PackageJson | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as PackageJson;
  } catch {
    return undefined;
  }
}

/** The folders of the workspaces of a root, `dir/*` patterns expanded. */
function workspacesOf(root: string, pkg: PackageJson): string[] {
  const list = Array.isArray(pkg.workspaces)
    ? (pkg.workspaces as readonly string[])
    : ((pkg.workspaces as { packages?: readonly string[] } | undefined)?.packages ?? []);
  return list.flatMap((pattern) => {
    if (pattern.endsWith('/*')) {
      const base = path.join(root, pattern.slice(0, -2));
      return fs.existsSync(base)
        ? fs
            .readdirSync(base, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => path.join(base, e.name))
        : [];
    }
    return [path.join(root, pattern)];
  });
}

/**
 * The types workspace of the monorepo `dir` belongs to: the one sibling workspace whose package
 * name ends with `-types`; `undefined` outside a monorepo, or with none or several.
 */
export function typesTargetOf(dir: string): TypesTarget | undefined {
  const own = path.resolve(dir);
  for (let at = path.dirname(own); at !== path.dirname(at); at = path.dirname(at)) {
    const pkg = readPackage(path.join(at, 'package.json'));
    if (pkg?.workspaces === undefined) {
      continue;
    }
    const found = workspacesOf(at, pkg)
      .filter((w) => path.resolve(w) !== own)
      .map((w) => ({ dir: w, pkg: readPackage(path.join(w, 'package.json')) }))
      .filter((w) => w.pkg?.name?.endsWith('-types') === true);
    const [one] = found;
    return found.length === 1 && one?.pkg?.name !== undefined
      ? { dir: one.dir, name: one.pkg.name, version: one.pkg.version }
      : undefined;
  }
  return undefined;
}

/**
 * The DTO files to move: each holds a DTO a route exposes, only DTOs, enums and types, and
 * imports only files that move too; moved with ts-morph (which rewrites the imports of the
 * project), then every import of them names the types package.
 */
export function moveDtos(
  dir: string,
  sources: readonly SourceFile[],
  target: TypesTarget,
  dtos: ReadonlySet<string>,
  exposed: ReadonlySet<string>,
): TypesMove[] {
  const isPlain = (sf: SourceFile): boolean =>
    sf.getClasses().length > 0 &&
    sf.getClasses().every((c) => dtos.has(c.getName() ?? '')) &&
    sf.getClasses().some((c) => exposed.has(c.getName() ?? '')) &&
    sf
      .getStatements()
      .every(
        (s) =>
          Node.isImportDeclaration(s) ||
          Node.isClassDeclaration(s) ||
          Node.isEnumDeclaration(s) ||
          Node.isTypeAliasDeclaration(s) ||
          Node.isInterfaceDeclaration(s),
      );
  let chosen = new Set(sources.filter(isPlain));
  for (let changed = true; changed;) {
    changed = false;
    for (const sf of [...chosen]) {
      const local = sf
        .getImportDeclarations()
        .filter((d) => d.getModuleSpecifierValue().startsWith('.'))
        .map((d) => d.getModuleSpecifierSourceFile());
      if (local.some((t) => t === undefined || !chosen.has(t))) {
        chosen.delete(sf);
        changed = true;
      }
    }
  }
  chosen = new Set([...chosen]);
  const src = path.join(dir, 'src');
  const moves: TypesMove[] = [];
  for (const sf of chosen) {
    const from = sf.getFilePath();
    const to = path.join(target.dir, 'src', path.relative(src, from));
    if (fs.existsSync(to) || sf.getProject().getSourceFile(to) !== undefined) {
      continue;
    }
    const names = [
      ...sf.getClasses().map((c) => c.getName() ?? ''),
      ...sf.getEnums().map((e) => e.getName()),
    ].filter((n) => n !== '');
    sf.move(to);
    moves.push({ from, to, names });
  }
  const moved = new Set(moves.map((m) => m.to));
  for (const sf of sources) {
    if (moved.has(sf.getFilePath())) {
      continue;
    }
    for (const decl of sf.getImportDeclarations()) {
      const file = decl.getModuleSpecifierSourceFile()?.getFilePath();
      if (file !== undefined && moved.has(file)) {
        decl.setModuleSpecifier(target.name);
      }
    }
  }
  return moves;
}

/** The index of the types package with an export of every moved file it lacks. */
export function typesIndex(target: TypesTarget, moves: readonly TypesMove[]): string {
  const file = path.join(target.dir, 'src', 'index.ts');
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = moves
    .map((m) => {
      let spec = path.relative(path.dirname(file), m.to).split(path.sep).join('/');
      if (!spec.startsWith('.')) {
        spec = `./${spec}`;
      }
      return `export { ${m.names.join(', ')} } from '${spec}';`;
    })
    .filter((l) => !old.includes(l));
  return `${old.trimEnd()}${old.trim() === '' ? '' : '\n'}${lines.join('\n')}\n`.replace(/^\n/, '');
}
