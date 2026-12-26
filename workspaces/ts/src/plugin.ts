import { createRequire } from 'node:module';
import type ts from 'typescript';
import type * as Cli from '@leyyo/cli';
import { LEYYO_DIAGNOSTIC_CODE, LEYYO_SOURCE } from './constants.ts';
import { editorEntries } from './editor-entries.ts';
import { fqnEditorOf, type FqnEngine } from './fqn-editor.ts';
import { fqnReferences, type FqnUse } from './fqn-references.ts';
import { sourcePackages } from './source-packages.ts';
import type { EditorContext, EditorEntry, EditorFix, EditorSeverity, TypeScript } from './types.ts';

/** What `init` hands back to TypeScript: a plugin module of the language service. */
type PluginModule = ts.server.PluginModule;
type PluginCreateInfo = ts.server.PluginCreateInfo;

/** What the plugin needs of `PluginCreateInfo`; a test gives a language service of its own. */
export interface PluginInfo {
  readonly languageService: ts.LanguageService;
  readonly project: {
    getCurrentDirectory(): string;
    readonly projectService?: { readonly logger?: { info(message: string): void } };
  };
}

/** Options of a plugin made by `pluginOf`. */
export interface PluginOptions {
  /**
   * The engine of the fix "add FQN": by default `@leyyo/cli`, loaded with `require` on first use;
   * `undefined` when it is not installed.
   */
  readonly engine?: () => FqnEngine | undefined;
}

/** `@leyyo/cli`, loaded once, only when a quick fix needs it; `null` when it is not installed. */
let cliEngine: FqnEngine | null | undefined;

/** The engine of `@leyyo/cli` as installed next to the plugin (its optional peer). */
function loadCli(log: (message: string) => void): FqnEngine | undefined {
  if (cliEngine === undefined) {
    try {
      const cli = createRequire(import.meta.url)('@leyyo/cli') as typeof Cli;
      cliEngine = {
        defaultPrefix: (name) => cli.defaultFqnPrefix(name),
        fqnFiles: (dir, prefix) => cli.generate(dir, 'fqn', prefix, { isDryRun: true }).files,
      };
    } catch (e) {
      log(`@leyyo/cli is not installed, so "add FQN" is not offered: ${String(e)}`);
      cliEngine = null;
    }
  }
  return cliEngine ?? undefined;
}

/**
 * The language service of `info` with the Leyyo features on top: the FQN features of the plugin
 * and the editor entries the packages of the project bring. Each entry answers through the
 * contract of `EditorEntry`; a failing one is logged and left out, never breaking the editor.
 */
export function pluginOf(
  typescript: TypeScript,
  info: PluginInfo,
  options: PluginOptions = {},
): ts.LanguageService {
  const ls = info.languageService;
  const log = (message: string): void => {
    info.project.projectService?.logger?.info(`[@leyyo/cli-ts] ${message}`);
  };
  const engine = options.engine ?? ((): FqnEngine | undefined => loadCli(log));
  let entries: EditorEntry[] | undefined;
  const entriesOf = (): EditorEntry[] => {
    entries ??= [
      fqnEditorOf(engine),
      ...editorEntries.load(info.project.getCurrentDirectory(), log),
    ];
    return entries;
  };
  const contextOf = (fileName: string): EditorContext | undefined => {
    const program = ls.getProgram();
    const sourceFile = program?.getSourceFile(fileName);
    return program === undefined || sourceFile === undefined
      ? undefined
      : {
          ts: typescript,
          program,
          sourceFile,
          pkg: sourcePackages.of(sourceFile.fileName, program),
          log,
        };
  };
  /** The answers of every entry to `ask`; an entry that throws is logged and left out. */
  const ask = <T>(
    fileName: string,
    ask: (entry: EditorEntry, context: EditorContext) => readonly T[] | undefined,
  ): T[] => {
    const context = contextOf(fileName);
    if (context === undefined) {
      return [];
    }
    return entriesOf().flatMap((entry) => {
      try {
        return [...(ask(entry, context) ?? [])];
      } catch (e) {
        log(`${entry.name} failed on ${fileName}: ${String(e)}`);
        return [];
      }
    });
  };
  const categories: Readonly<Record<EditorSeverity, ts.DiagnosticCategory>> = {
    error: typescript.DiagnosticCategory.Error,
    warning: typescript.DiagnosticCategory.Warning,
    suggestion: typescript.DiagnosticCategory.Suggestion,
  };
  const toAction = (fix: EditorFix): ts.CodeFixAction => ({
    fixName: fix.name,
    description: fix.description,
    changes: fix.changes.map((c) => ({
      fileName: c.file,
      ...(c.isNew === true ? { isNewFile: true } : {}),
      textChanges: c.edits.map((e) => ({
        span: { start: e.start, length: e.length },
        newText: e.newText,
      })),
    })),
  });

  const proxy: ts.LanguageService = { ...ls };
  proxy.getCompletionsAtPosition = (fileName, position, options, formatting) => {
    const prior = ls.getCompletionsAtPosition(fileName, position, options, formatting);
    const own = ask(fileName, (e, c) => e.completions?.(c, position));
    if (own.length === 0) {
      return prior;
    }
    const entries: ts.CompletionEntry[] = own.map((c) => ({
      name: c.name,
      kind: typescript.ScriptElementKind.string,
      kindModifiers: '',
      sortText: '0',
      ...(c.detail === undefined ? {} : { labelDetails: { description: c.detail } }),
      ...(c.replacement === undefined ? {} : { replacementSpan: c.replacement }),
    }));
    const names = new Set(entries.map((e) => e.name));
    return {
      isGlobalCompletion: false,
      isMemberCompletion: false,
      isNewIdentifierLocation: false,
      ...prior,
      entries: [...entries, ...(prior?.entries ?? []).filter((e) => !names.has(e.name))],
    };
  };
  proxy.getSemanticDiagnostics = (fileName) => {
    const prior = ls.getSemanticDiagnostics(fileName);
    const sourceFile = ls.getProgram()?.getSourceFile(fileName);
    const own = ask(fileName, (e, c) => e.diagnostics?.(c)).map((d): ts.Diagnostic => ({
      file: sourceFile,
      start: d.start,
      length: d.length,
      messageText: `${d.message} (${d.rule})`,
      category: categories[d.severity],
      code: LEYYO_DIAGNOSTIC_CODE,
      source: LEYYO_SOURCE,
    }));
    return own.length === 0 ? prior : [...prior, ...own];
  };
  proxy.getCodeFixesAtPosition = (fileName, start, end, errorCodes, formatOptions, preferences) => {
    const prior = ls.getCodeFixesAtPosition(
      fileName,
      start,
      end,
      errorCodes,
      formatOptions,
      preferences,
    );
    const span = { start, length: end - start };
    const own = ask(fileName, (e, c) => e.fixes?.(c, span, errorCodes)).map(toAction);
    return own.length === 0 ? prior : [...prior, ...own];
  };
  // A class named by its FQN in strings (nvl-1039): the strings are references of the class, and
  // "go to definition" from one goes to the class.
  const classAt = (fileName: string, position: number) => {
    const program = ls.getProgram();
    if (program === undefined) {
      return undefined;
    }
    try {
      const found = fqnReferences.classAt(typescript, program, fileName, position);
      if (found === undefined) {
        return undefined;
      }
      return {
        found,
        isInString: fqnReferences.isInString(typescript, program, fileName, position),
        uses: fqnReferences.usesOf(typescript, program, found.fqn),
      };
    } catch (e) {
      log(`the FQN references failed on ${fileName}: ${String(e)}`);
      return undefined;
    }
  };
  const isKnown = (
    known: readonly { fileName: string; textSpan: ts.TextSpan }[],
    use: FqnUse,
  ): boolean =>
    known.some((k) => k.fileName === use.fileName && k.textSpan.start === use.textSpan.start);
  proxy.findReferences = (fileName, position) => {
    const target = classAt(fileName, position);
    if (target === undefined) {
      return ls.findReferences(fileName, position);
    }
    // From a string the language service knows nothing of the class: ask it at the class name.
    const groups = target.isInString
      ? ls.findReferences(target.found.fileName, target.found.position)
      : ls.findReferences(fileName, position);
    const [first, ...rest] = groups ?? [];
    if (first === undefined) {
      return groups;
    }
    const known = [...first.references, ...rest.flatMap((g) => g.references)];
    const added = target.uses
      .filter((u) => !isKnown(known, u))
      .map((u): ts.ReferencedSymbolEntry => ({ ...u, isWriteAccess: false, isInString: true }));
    return [{ ...first, references: [...first.references, ...added] }, ...rest];
  };
  proxy.getReferencesAtPosition = (fileName, position) => {
    const target = classAt(fileName, position);
    const prior =
      target?.isInString === true
        ? ls.getReferencesAtPosition(target.found.fileName, target.found.position)
        : ls.getReferencesAtPosition(fileName, position);
    if (target === undefined || prior === undefined) {
      return prior;
    }
    const added = target.uses
      .filter((u) => !isKnown(prior, u))
      .map((u): ts.ReferenceEntry => ({ ...u, isWriteAccess: false, isInString: true }));
    return [...prior, ...added];
  };
  proxy.getDefinitionAtPosition = (fileName, position) => {
    const target = classAt(fileName, position);
    return target?.isInString === true
      ? ls.getDefinitionAtPosition(target.found.fileName, target.found.position)
      : ls.getDefinitionAtPosition(fileName, position);
  };
  proxy.getDefinitionAndBoundSpan = (fileName, position) => {
    const target = classAt(fileName, position);
    if (target?.isInString !== true) {
      return ls.getDefinitionAndBoundSpan(fileName, position);
    }
    const definitions = ls.getDefinitionAtPosition(target.found.fileName, target.found.position);
    const use = target.uses.find(
      (u) =>
        u.fileName === fileName &&
        u.textSpan.start <= position &&
        position <= u.textSpan.start + u.textSpan.length,
    );
    return definitions === undefined || use === undefined
      ? ls.getDefinitionAndBoundSpan(fileName, position)
      : { definitions, textSpan: use.textSpan };
  };
  // A rename of the class renames the class name in those strings too, when its FQN ends with it
  // (`@Fqn(FQN)` adds the class name): `'velo.orders.Extra[]'` becomes `'velo.orders.Addon[]'`.
  // Assigned as one object: the methods have deprecated overloads the proxy does not take.
  Object.assign(proxy, {
    findRenameLocations: (
      fileName: string,
      position: number,
      findInStrings: boolean,
      findInComments: boolean,
      preferences: ts.UserPreferences = {},
    ): readonly ts.RenameLocation[] | undefined => {
      const target = classAt(fileName, position);
      const name = target?.found.declaration.name?.text;
      const [file, at] =
        target?.isInString === true
          ? [target.found.fileName, target.found.position]
          : [fileName, position];
      const prior = ls.findRenameLocations(file, at, findInStrings, findInComments, preferences);
      if (target === undefined || name === undefined || prior === undefined) {
        return prior;
      }
      if (target.found.fqn !== name && !target.found.fqn.endsWith(`.${name}`)) {
        return prior;
      }
      const added = target.uses.map((u): ts.RenameLocation => ({
        fileName: u.fileName,
        textSpan: {
          start: u.textSpan.start + u.textSpan.length - name.length,
          length: name.length,
        },
      }));
      return [...prior, ...added.filter((u) => !isKnown(prior, u))];
    },
    getRenameInfo: (
      fileName: string,
      position: number,
      preferences: ts.UserPreferences = {},
    ): ts.RenameInfo => {
      const target = classAt(fileName, position);
      const name = target?.found.declaration.name?.text;
      const use = target?.uses.find(
        (u) =>
          u.fileName === fileName &&
          u.textSpan.start <= position &&
          position <= u.textSpan.start + u.textSpan.length,
      );
      if (target?.isInString !== true || name === undefined || use === undefined) {
        return ls.getRenameInfo(fileName, position, preferences);
      }
      // From the string the class is renamed; the editor marks the class name inside the string.
      const info = ls.getRenameInfo(target.found.fileName, target.found.position, preferences);
      const end = use.textSpan.start + use.textSpan.length;
      return info.canRename
        ? { ...info, triggerSpan: { start: end - name.length, length: name.length } }
        : info;
    },
  });
  proxy.getSupportedCodeFixes = (fileName) => [
    ...ls.getSupportedCodeFixes(fileName),
    String(LEYYO_DIAGNOSTIC_CODE),
  ];
  return proxy;
}

/**
 * The plugin of the TypeScript language service: tsserver loads `@leyyo/cli-ts` with `require`,
 * calls it with its own `typescript` module and asks `create` for each project.
 */
export function init(modules: { readonly typescript: TypeScript }): PluginModule {
  return {
    create: (info: PluginCreateInfo) => pluginOf(modules.typescript, info),
  };
}
