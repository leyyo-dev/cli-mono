import './leyyo/guard.ts';
import { init } from './plugin.ts';

export { LEYYO_DIAGNOSTIC_CODE, LEYYO_SOURCE } from './constants.ts';
export { editorEntries, type DeclaredEntry, type EditorEntries } from './editor-entries.ts';
export { fqnEditorOf, type FqnEngine, type GeneratedFile } from './fqn-editor.ts';
export { init, pluginOf, type PluginInfo, type PluginOptions } from './plugin.ts';
export type {
  EditorCompletion,
  EditorContext,
  EditorDiagnostic,
  EditorEdit,
  EditorEntry,
  EditorFileChange,
  EditorFix,
  EditorPackage,
  EditorSeverity,
  EditorSpan,
  TypeScript,
} from './types.ts';

// tsserver loads a plugin with require() and calls what it returns; require() of this ES module
// (Node 22.12+) returns the export named 'module.exports' when there is one. The named exports
// above stay for import.
export { init as 'module.exports' };
