import path from 'node:path';
import type ts from 'typescript';
import { projectLayout, sourceNames } from '@leyyo/cli-manifest/names';
import { LEYYO_DIAGNOSTIC_CODE, MISSING_MODULE_CODE } from './constants.ts';
import { fqnSites, type FqnSite } from './fqn-sites.ts';
import { sourcePackages } from './source-packages.ts';
import type {
  EditorCompletion,
  EditorContext,
  EditorDiagnostic,
  EditorEntry,
  EditorFix,
  EditorPackage,
  EditorSpan,
} from './types.ts';

/** A file `leyyo generate` would write. */
export interface GeneratedFile {
  readonly file: string;
  readonly content: string;
  readonly isNew: boolean;
}

/**
 * What the FQN features take from `@leyyo/cli`: the code of `leyyo generate fqn` and the prefix
 * `leyyo new` gives a package. The plugin loads `@leyyo/cli` only when a quick fix needs it.
 */
export interface FqnEngine {
  /** The prefix of a package name: `@velo/orders` → `velo.orders` (`defaultFqnPrefix`). */
  defaultPrefix(packageName: string): string;
  /** The files `leyyo generate fqn <prefix>` writes into the package at `dir`, not written. */
  fqnFiles(dir: string, prefix: string): readonly GeneratedFile[];
}

/** The rules of the FQN diagnostics. */
const RULES = {
  /** The last segment of an FQN a class decorator gives is not the class name. */
  name: 'leyyo.fqn.name',
  /** An FQN defined at two places of the package (`leyyo.core.fqn.duplicated` at runtime). */
  twice: 'leyyo.fqn.twice',
  /** `FQN` used in a package without `defineNamespace` in its namespace file. */
  scope: 'leyyo.fqn.scope',
} as const;

/** The import of the namespace file: `./leyyo/namespace.ts`, `./namespace.ts`, `../namespace.js`, `../../namespace`. */
const FQN_IMPORT = /(^|\/)namespace(\.[cm]?[jt]s)?$/;

/**
 * The FQN features of `@leyyo/cli-ts`, an editor entry of its own:
 * - completions in `FQN.of('…')` (the class or definition name) and `@Fqn('…')` (the prefix of
 *   `defineNamespace` with the class name);
 * - `leyyo.fqn.name`: the FQN a class decorator gives ends with another name than the class, with
 *   a fix that puts the class name in;
 * - `leyyo.fqn.twice`: an FQN defined twice in the package;
 * - `leyyo.fqn.scope`: `FQN` used without a namespace file, and TypeScript's missing import of it, with
 *   the fix "add FQN" that runs `generate` of `@leyyo/cli` (`leyyo generate fqn <prefix>`).
 */
class FqnEditorImpl implements EditorEntry {
  readonly name = '@leyyo/cli-ts';
  private readonly _engine: () => FqnEngine | undefined;

  constructor(engine: () => FqnEngine | undefined) {
    this._engine = engine;
  }

  completions(context: EditorContext, position: number): readonly EditorCompletion[] {
    const { ts, sourceFile, pkg } = context;
    const at = fqnSites.at(ts, sourceFile, position);
    if (at === undefined || pkg === undefined) {
      return [];
    }
    const replacement = {
      start: at.literal.getStart(sourceFile) + 1,
      length: at.literal.text.length,
    };
    const names = fqnSites.namesAt(ts, at.literal);
    if (at.form === 'of') {
      return names.map((name, index) => ({
        name,
        detail: index === 0 ? 'the name it is given to' : 'an enclosing name',
        replacement,
      }));
    }
    const prefix = pkg.fqnPrefix;
    return prefix === undefined
      ? []
      : names.map((name) => ({
          name: `${prefix}.${name}`,
          detail: `defineNamespace('${prefix}') and the class name`,
          replacement,
        }));
  }

  diagnostics(context: EditorContext): readonly EditorDiagnostic[] {
    const { ts, sourceFile, pkg } = context;
    if (pkg === undefined || sourcePackages.isSkipped(sourceFile.fileName)) {
      return [];
    }
    const sites = fqnSites.of(ts, sourceFile, pkg.fqnPrefix);
    const found: EditorDiagnostic[] = [];
    for (const site of sites) {
      const renamed = this._renamed(site);
      if (renamed !== undefined) {
        found.push({
          ...this._spanOf(site, sourceFile),
          rule: RULES.name,
          severity: 'warning',
          message: `the FQN '${site.text ?? ''}' does not end with the class name ${site.owner?.name ?? ''}`,
        });
      }
    }
    found.push(...this._twice(context, sites), ...this._scope(context, sites));
    return found;
  }

  fixes(context: EditorContext, span: EditorSpan, codes: readonly number[]): readonly EditorFix[] {
    const { ts, sourceFile, pkg } = context;
    if (pkg === undefined) {
      return [];
    }
    const fixes: EditorFix[] = [];
    if (codes.includes(LEYYO_DIAGNOSTIC_CODE)) {
      for (const site of fqnSites.of(ts, sourceFile, pkg.fqnPrefix)) {
        const renamed = this._renamed(site);
        const at = this._spanOf(site, sourceFile);
        if (renamed !== undefined && this._overlaps(at, span)) {
          const quote = sourceFile.text.charAt(at.start);
          const newText = `${quote}${renamed}${quote}`;
          fixes.push({
            name: 'leyyo-fqn-name',
            description: `Name the FQN after the class: ${site.form === 'of' ? `FQN.of(${newText})` : newText}`,
            changes: [{ file: sourceFile.fileName, edits: [{ ...at, newText }] }],
          });
        }
      }
    }
    const isScope =
      (codes.includes(LEYYO_DIAGNOSTIC_CODE) &&
        this._scope(context, fqnSites.of(ts, sourceFile, pkg.fqnPrefix)).some((d) =>
          this._overlaps(d, span),
        )) ||
      (codes.includes(MISSING_MODULE_CODE) && this._importsMissingFqn(context, span));
    return isScope ? [...fixes, ...this._addFqn(context, pkg)] : fixes;
  }

  /** The FQN of a site named after its class, when a class decorator gives it another name. */
  private _renamed(site: FqnSite): string | undefined {
    if (site.owner?.isClass !== true || site.definer === undefined || site.text === undefined) {
      return undefined;
    }
    return sourceNames.fqnRenamed(site.text, site.owner.name);
  }

  /** The FQNs of this file that another place of the package defines too. */
  private _twice(context: EditorContext, sites: readonly FqnSite[]): EditorDiagnostic[] {
    const { ts, program, sourceFile, pkg } = context;
    const own = sites.filter((s) => s.definer !== undefined && s.fqn !== undefined);
    if (own.length === 0 || pkg === undefined) {
      return [];
    }
    const wanted = new Set(own.map((s) => s.fqn));
    /** The places of the wanted FQNs, one per definition, in the package. */
    const places = new Map<string, { file: ts.SourceFile; site: FqnSite }[]>();
    for (const file of program.getSourceFiles()) {
      if (!file.fileName.startsWith(`${pkg.dir}/src/`) || sourcePackages.isSkipped(file.fileName)) {
        continue;
      }
      const definers = new Set<ts.Node>();
      for (const site of fqnSites.of(ts, file, pkg.fqnPrefix)) {
        if (site.definer === undefined || !wanted.has(site.fqn) || definers.has(site.definer)) {
          continue;
        }
        definers.add(site.definer);
        const list = places.get(site.fqn ?? '') ?? [];
        list.push({ file, site });
        places.set(site.fqn ?? '', list);
      }
    }
    return own.flatMap((site) => {
      const others = (places.get(site.fqn ?? '') ?? []).filter(
        (p) => p.site.definer !== site.definer,
      );
      const first = others[0];
      if (first === undefined) {
        return [];
      }
      const { line } = first.file.getLineAndCharacterOfPosition(
        first.site.node.getStart(first.file),
      );
      const where =
        first.file === sourceFile
          ? `line ${String(line + 1)}`
          : `${path.relative(pkg.dir, first.file.fileName)}:${String(line + 1)}`;
      return [
        {
          ...this._spanOf(site, sourceFile),
          rule: RULES.twice,
          severity: 'warning' as const,
          message: `the FQN ${site.fqn ?? ''} is defined twice in ${pkg.name}: also at ${where}`,
        },
      ];
    });
  }

  /** `FQN` used in a package whose namespace file has no prefix: at its first use. */
  private _scope(context: EditorContext, sites: readonly FqnSite[]): EditorDiagnostic[] {
    const { program, sourceFile, pkg } = context;
    const leyyo = pkg?.json['leyyo'] as { fqn?: unknown } | undefined;
    const first = sites.find((s) => s.form !== 'string');
    if (
      pkg === undefined ||
      pkg.fqnPrefix !== undefined ||
      typeof leyyo?.fqn === 'string' ||
      first === undefined
    ) {
      return [];
    }
    const namespace = sourcePackages.namespaceOf(pkg.dir, program);
    if (sourceFile.fileName === `${pkg.dir}/${namespace}`) {
      return [];
    }
    const prefix = this._prefixOf(pkg);
    return [
      {
        ...this._spanOf(first, sourceFile),
        rule: RULES.scope,
        severity: 'warning',
        message: `FQN is used, but ${namespace} has no defineNamespace(...): leyyo generate fqn ${prefix ?? '<prefix>'}`,
      },
    ];
  }

  /** Whether an import of the namespace file of the package is in `span`. */
  private _importsMissingFqn(context: EditorContext, span: EditorSpan): boolean {
    const { sourceFile } = context;
    return this._namespaceImports(context).some(({ specifier }) =>
      this._overlaps(
        { start: specifier.getStart(sourceFile), length: specifier.getWidth(sourceFile) },
        span,
      ),
    );
  }

  /** The imports of the namespace file of the package, at either place, with the place they name. */
  private _namespaceImports(
    context: EditorContext,
  ): readonly { readonly specifier: ts.StringLiteral; readonly place: string }[] {
    const { ts, sourceFile, pkg } = context;
    const places = [projectLayout.current.namespace, projectLayout.old.namespace];
    return sourceFile.statements.flatMap((s) => {
      if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) {
        return [];
      }
      const specifier = s.moduleSpecifier;
      const target = path
        .resolve(path.dirname(sourceFile.fileName), specifier.text)
        .replace(/\.[cm]?[jt]s$/, '');
      const place = FQN_IMPORT.test(specifier.text)
        ? places.find((p) => target === `${pkg?.dir ?? ''}/${p.replace(/\.ts$/, '')}`)
        : undefined;
      return place === undefined ? [] : [{ specifier, place }];
    });
  }

  /**
   * The change that points the imports of this file to `namespace`, the place the fix writes, when
   * they name the other one (`./namespace.ts` in a package that gets `src/leyyo/namespace.ts`).
   */
  private _importChanges(context: EditorContext, namespace: string): EditorFix['changes'] {
    const { sourceFile, pkg } = context;
    const edits = this._namespaceImports(context)
      .filter((i) => i.place !== namespace)
      .map(({ specifier }) => {
        const extension = /\.[cm]?[jt]s$/.exec(specifier.text)?.[0] ?? '';
        const relative = path
          .relative(path.dirname(sourceFile.fileName), `${pkg?.dir ?? ''}/${namespace}`)
          .split(path.sep)
          .join('/')
          .replace(/\.ts$/, extension);
        return {
          start: specifier.getStart(sourceFile) + 1,
          length: specifier.text.length,
          newText: relative.startsWith('.') ? relative : `./${relative}`,
        };
      });
    return edits.length === 0 ? [] : [{ file: sourceFile.fileName, edits }];
  }

  /**
   * "Add FQN": the files of `leyyo generate fqn <prefix>`, when there is no namespace file;
   * besides, the same file with `defineNamespace()`, which derives the prefix from the package name
   * (common-220), so a renamed package needs no edit (cli-435).
   */
  private _addFqn(context: EditorContext, pkg: EditorPackage): readonly EditorFix[] {
    const namespace = sourcePackages.namespaceOf(pkg.dir, context.program);
    const file = `${pkg.dir}/${namespace}`;
    const engine = this._engine();
    if (engine === undefined || context.program.getSourceFile(file) !== undefined) {
      return [];
    }
    const prefix = engine.defaultPrefix(pkg.name);
    let files: readonly GeneratedFile[];
    try {
      files = engine.fqnFiles(pkg.dir, prefix);
    } catch (e) {
      // The namespace file exists on disk (outside the program) or the prefix is refused.
      context.log(`leyyo generate fqn ${prefix} in ${pkg.dir}: ${String(e)}`);
      return [];
    }
    const given = `defineNamespace('${prefix}')`;
    const derived = files.map((f) => ({
      ...f,
      content: f.content.replace(given, 'defineNamespace()'),
    }));
    const fixes = [
      this._fixOf(
        context,
        'leyyo-add-fqn',
        `Add FQN: ${namespace} with ${given} (leyyo generate fqn)`,
        files,
        namespace,
      ),
    ];
    if (derived.some((f, index) => f.content !== files[index]?.content)) {
      fixes.push(
        this._fixOf(
          context,
          'leyyo-add-fqn-derived',
          `Add FQN: ${namespace} with defineNamespace(), the prefix of the package name (${prefix})`,
          derived,
          namespace,
        ),
      );
    }
    return fixes;
  }

  /** A fix that writes `files` as they are and points the imports of the file to `namespace`. */
  private _fixOf(
    context: EditorContext,
    name: string,
    description: string,
    files: readonly GeneratedFile[],
    namespace: string,
  ): EditorFix {
    return {
      name,
      description,
      changes: [
        ...files.map((f) => ({
          file: f.file,
          ...(f.isNew ? { isNew: true } : {}),
          edits: [
            {
              start: 0,
              length: f.isNew ? 0 : (context.program.getSourceFile(f.file)?.text.length ?? 0),
              newText: f.content,
            },
          ],
        })),
        ...this._importChanges(context, namespace),
      ],
    };
  }

  /** The prefix the fix would give, when `@leyyo/cli` is there to say it. */
  private _prefixOf(pkg: EditorPackage): string | undefined {
    try {
      return this._engine()?.defaultPrefix(pkg.name);
    } catch {
      return undefined;
    }
  }

  /** The span of a site: the string with its quotes, or the identifier `FQN`. */
  private _spanOf(site: FqnSite, sourceFile: ts.SourceFile): EditorSpan {
    return { start: site.node.getStart(sourceFile), length: site.node.getWidth(sourceFile) };
  }

  private _overlaps(a: EditorSpan, b: EditorSpan): boolean {
    return a.start <= b.start + b.length && b.start <= a.start + a.length;
  }
}

/**
 * The FQN features with the engine `engine` answers: `@leyyo/cli` loaded on first use by the
 * plugin, given directly by a test; `undefined` (not installed) leaves out the fix "add FQN".
 */
export function fqnEditorOf(engine: () => FqnEngine | undefined): EditorEntry {
  return new FqnEditorImpl(engine);
}
