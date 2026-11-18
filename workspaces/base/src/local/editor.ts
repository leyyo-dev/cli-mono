import fs from 'node:fs';
import path from 'node:path';
import {
  dependencyManifests,
  installedDir,
  type Manifest,
  readManifest,
} from '@leyyo/cli-manifest';

/** The package of the JSON schemas, found in the project's own `node_modules`. */
const SCHEMAS = '@leyyo/cli-schemas';
/** The TypeScript language service plugin, found in the project's own `node_modules`. */
const TS_PLUGIN = '@leyyo/cli-ts';
/** The schema of the project's own settings that `leyyo editor` writes (never committed). */
const SETTINGS_SCHEMA = 'node_modules/.cache/leyyo/settings.schema.json';
/** The name of the settings schema in the catalog of `@leyyo/cli-schemas`. */
const SETTINGS_NAME = 'leyyo settings';
/** The input of VS Code that asks for a commit message. */
const MESSAGE_INPUT = 'leyyoMessage';

/** A repository command the editors get as a task (VS Code) and a run configuration (IntelliJ). */
interface EditorTask {
  readonly label: string;
  /** The command line of the VS Code task. */
  readonly vscode: string;
  /** The script of the IntelliJ run configuration, run in its terminal. */
  readonly idea: string;
}

/** The repository commands of the CLI (`cli.2.1`). */
const TASKS: readonly EditorTask[] = [
  {
    label: 'leyyo commit',
    vscode: `leyyo commit "\${input:${MESSAGE_INPUT}}"`,
    idea: `printf 'Commit message: ' && read -r message && leyyo commit "$message"`,
  },
  { label: 'leyyo bump', vscode: 'leyyo bump', idea: 'leyyo bump' },
  { label: 'leyyo publish', vscode: 'leyyo publish', idea: 'leyyo publish' },
  ...['show', 'pull', 'check', 'publish'].map((c) => ({
    label: `leyyo-all ${c}`,
    vscode: `leyyo-all ${c}`,
    idea: `leyyo-all ${c}`,
  })),
];

/** A schema mapping: the schema file, relative to the root, and the files it describes. */
interface SchemaMapping {
  readonly name: string;
  readonly file: string;
  readonly format: 'json' | 'yaml';
  readonly fileMatch: readonly string[];
}

/** Which editors `leyyo editor` writes for. */
export interface EditorOptions {
  /** IntelliJ: `.idea/runConfigurations/leyyo_*.xml` and `.idea/jsonSchemas.xml`. */
  readonly isIdea?: boolean;
  /** VS Code: `.vscode/tasks.json` and `.vscode/settings.json`. */
  readonly isVscode?: boolean;
}

/** What `leyyo editor` wrote and what it could not. */
export interface EditorResult {
  /** The files written, relative to the root; a file already up to date is not written. */
  readonly written: readonly string[];
  /** What it left out, and why (no schemas installed, a file it cannot merge). */
  readonly notes: readonly string[];
}

/**
 * `leyyo editor`: writes the editor files of a project. The repository commands (`leyyo commit`,
 * `bump`, `publish`, `leyyo-all show`, `pull`, `check`, `publish`) as VS Code tasks
 * (`.vscode/tasks.json`, the commit message asked by an input) and as IntelliJ run configurations
 * (`.idea/runConfigurations/leyyo_*.xml`, shell scripts run in its terminal; IntelliJ's External
 * Tools are kept per IDE, not per project, so a project cannot bring them). The JSON schemas of
 * `@leyyo/cli-schemas` installed in the project, mapped to the texts, the settings and
 * `cluster.yaml` (`json.schemas` and `yaml.schemas` of `.vscode/settings.json`,
 * `.idea/jsonSchemas.xml`); when the packages of the project have `@Settings` classes, a schema of
 * them is written to `node_modules/.cache/leyyo/settings.schema.json` and mapped instead of the
 * generic one. When `@leyyo/cli-ts` is installed, its plugin goes into `compilerOptions.plugins` of
 * the root's `tsconfig.base.json` (which the workspaces extend) or `tsconfig.json`, and VS Code is
 * pointed at the project's TypeScript (`typescript.tsdk`), which loads the plugins of a tsconfig.
 *
 * It merges into existing files and never drops the developer's own entries: only the entries it
 * owns (by label, by input id, by schema name, the files `leyyo_*.xml`) are replaced, so a second
 * run changes nothing. A `.vscode/*.json` with comments is left alone, with a note.
 * @see JSON Schema 2020-12
 */
export interface EditorFiles {
  /**
   * Writes the editor files of the project at `root`: for the editors asked, else for those
   * whose folder exists (`.idea/`, `.vscode/`), else for both.
   */
  write(root: string, options?: EditorOptions): EditorResult;
}

class EditorFilesImpl implements EditorFiles {
  write(root: string, options: EditorOptions = {}): EditorResult {
    const isAsked = options.isIdea === true || options.isVscode === true;
    const hasIdea = fs.existsSync(path.join(root, '.idea'));
    const hasVscode = fs.existsSync(path.join(root, '.vscode'));
    const isIdea = isAsked ? options.isIdea === true : hasIdea || !hasVscode;
    const isVscode = isAsked ? options.isVscode === true : hasVscode || !hasIdea;
    const written: string[] = [];
    const notes: string[] = [];
    const schemas = this._schemas(root, written, notes);
    const hasPlugin = installedDir(root, TS_PLUGIN) !== undefined;
    if (hasPlugin) {
      this._tsPlugin(root, written, notes);
    }
    if (isVscode) {
      this._vscodeTasks(root, written, notes);
      this._vscodeSchemas(root, schemas, written, notes);
      if (hasPlugin) {
        this._vscodeTsdk(root, written, notes);
      }
    }
    if (isIdea) {
      this._ideaTasks(root, written);
      this._ideaSchemas(root, schemas, written, notes);
    }
    // `.vscode/settings.json` takes the schemas and the TypeScript of the project in two steps.
    return { written: [...new Set(written)], notes: [...new Set(notes)] };
  }

  /**
   * The schemas to map: the catalog of the installed `@leyyo/cli-schemas`, the settings replaced
   * by the schema of the project's own `@Settings` classes when it has some.
   */
  private _schemas(root: string, written: string[], notes: string[]): SchemaMapping[] {
    const dir = installedDir(root, SCHEMAS);
    const folder = dir === undefined ? undefined : path.join(dir, 'dist', 'assets', 'schemas');
    const catalog =
      folder === undefined ? undefined : this._readJson(path.join(folder, 'catalog.json'));
    if (folder === undefined || catalog === undefined) {
      notes.push(
        `${SCHEMAS} is not installed; no schema mappings (npm i -D ${SCHEMAS}, then leyyo editor again)`,
      );
      return [];
    }
    const entries = (catalog['schemas'] ?? []) as readonly SchemaMapping[];
    const settings = this._settingsSchema(root, path.join(folder, 'settings.schema.json'));
    if (settings !== undefined) {
      written.push(...this._writeIfChanged(root, SETTINGS_SCHEMA, settings));
    }
    return entries.map((e) => ({
      ...e,
      file:
        e.name === SETTINGS_NAME && settings !== undefined
          ? SETTINGS_SCHEMA
          : this._posix(path.relative(root, path.join(folder, e.file))),
    }));
  }

  /**
   * The schema of the project's settings files: the generic schema with the `@Settings` classes
   * of the project and of its `@leyyo` dependencies as known sections, each field typed by its
   * default; `undefined` when there are none.
   */
  private _settingsSchema(root: string, generic: string): string | undefined {
    const manifests = this._manifestsOf(root);
    const sections = manifests
      .flatMap((m) => m.entries)
      .filter((e) => e.kind === 'settings' && e.fqn !== undefined);
    if (sections.length === 0) {
      return undefined;
    }
    const base = this._readJson(generic) ?? {};
    const properties = Object.fromEntries(
      sections.map((e) => [
        e.fqn ?? '',
        {
          description: `@Settings ${e.name} (${e.file})`,
          type: 'object',
          properties: Object.fromEntries(
            (e.fields ?? []).map((f) => [
              f.name,
              {
                ...(f.type === undefined ? {} : { description: f.type }),
                ...this._typeOf(f.initial),
              },
            ]),
          ),
          additionalProperties: false,
        },
      ]),
    );
    return `${JSON.stringify({ ...base, properties }, null, 2)}\n`;
  }

  /** The JSON type of a default as written (`500`, `'tr'`, `true`, `[]`, `{}`). */
  private _typeOf(initial: string | undefined): { readonly type?: string } {
    const text = initial?.trim() ?? '';
    if (/^-?\d/.test(text)) {
      return { type: 'number' };
    }
    if (/^['"`]/.test(text)) {
      return { type: 'string' };
    }
    if (text === 'true' || text === 'false') {
      return { type: 'boolean' };
    }
    if (text.startsWith('[')) {
      return { type: 'array' };
    }
    return text.startsWith('{') ? { type: 'object' } : {};
  }

  /** The manifests of the packages of the project (root and workspaces) and their dependencies. */
  private _manifestsOf(root: string): Manifest[] {
    const json = this._readJson(path.join(root, 'package.json')) ?? {};
    const workspaces = Array.isArray(json['workspaces'])
      ? (json['workspaces'] as unknown[]).filter((w): w is string => typeof w === 'string')
      : [];
    const dirs = [root, ...workspaces.map((w) => path.join(root, w))].filter(
      (d) => fs.existsSync(path.join(d, 'src')) && fs.existsSync(path.join(d, 'package.json')),
    );
    const byName = new Map<string, Manifest>();
    for (const dir of dirs) {
      for (const m of [readManifest(dir), ...dependencyManifests(dir)]) {
        byName.set(m.package.name, m);
      }
    }
    return [...byName.values()];
  }

  /** `.vscode/tasks.json`: the tasks and the input of the commit message, merged. */
  private _vscodeTasks(root: string, written: string[], notes: string[]): void {
    const file = '.vscode/tasks.json';
    const json = this._readMergeable(root, file, notes);
    if (json === undefined) {
      return;
    }
    const labels = new Set(TASKS.map((t) => t.label));
    const tasks = ((json['tasks'] ?? []) as Record<string, unknown>[]).filter(
      (t) => !labels.has(String(t['label'])),
    );
    const inputs = ((json['inputs'] ?? []) as Record<string, unknown>[]).filter(
      (i) => i['id'] !== MESSAGE_INPUT,
    );
    const merged = {
      ...json,
      version: json['version'] ?? '2.0.0',
      tasks: [
        ...tasks,
        ...TASKS.map((t) => ({
          label: t.label,
          type: 'shell',
          command: t.vscode,
          options: { cwd: '${workspaceFolder}' },
          problemMatcher: [],
        })),
      ],
      inputs: [
        ...inputs,
        { id: MESSAGE_INPUT, type: 'promptString', description: 'The commit message' },
      ],
    };
    written.push(...this._writeIfChanged(root, file, `${JSON.stringify(merged, null, 2)}\n`));
  }

  /** `.vscode/settings.json`: `json.schemas` and `yaml.schemas` (Red Hat YAML), merged. */
  private _vscodeSchemas(
    root: string,
    schemas: readonly SchemaMapping[],
    written: string[],
    notes: string[],
  ): void {
    if (schemas.length === 0) {
      return;
    }
    const file = '.vscode/settings.json';
    const json = this._readMergeable(root, file, notes);
    if (json === undefined) {
      return;
    }
    const isOwn = (url: string): boolean => url.includes(SCHEMAS) || url.endsWith(SETTINGS_SCHEMA);
    const jsonSchemas = ((json['json.schemas'] ?? []) as Record<string, unknown>[]).filter(
      (s) => !isOwn(String(s['url'])),
    );
    const yamlSchemas = Object.fromEntries(
      Object.entries((json['yaml.schemas'] ?? {}) as Record<string, unknown>).filter(
        ([url]) => !isOwn(url),
      ),
    );
    const merged = {
      ...json,
      'json.schemas': [
        ...jsonSchemas,
        ...schemas
          .filter((s) => s.format === 'json')
          .map((s) => ({ fileMatch: s.fileMatch, url: `./${s.file}` })),
      ],
      'yaml.schemas': {
        ...yamlSchemas,
        ...Object.fromEntries(
          schemas.filter((s) => s.format === 'yaml').map((s) => [`./${s.file}`, s.fileMatch]),
        ),
      },
    };
    written.push(...this._writeIfChanged(root, file, `${JSON.stringify(merged, null, 2)}\n`));
  }

  /**
   * Adds `{ "name": "@leyyo/cli-ts" }` to `compilerOptions.plugins` of the root's
   * `tsconfig.base.json` (the workspaces extend it, and `plugins` is inherited) or `tsconfig.json`.
   * A tsconfig has comments, so the line is inserted into its text, never rewritten as JSON; a
   * file with `plugins` of its own or without `compilerOptions` gets a note instead.
   */
  private _tsPlugin(root: string, written: string[], notes: string[]): void {
    const file = ['tsconfig.base.json', 'tsconfig.json'].find((f) =>
      fs.existsSync(path.join(root, f)),
    );
    if (file === undefined) {
      notes.push(`no tsconfig.json; add the plugin ${TS_PLUGIN} to compilerOptions.plugins`);
      return;
    }
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    if (text.includes(`"${TS_PLUGIN}"`)) {
      return;
    }
    const options = /"compilerOptions"\s*:\s*\{[ \t]*\r?\n([ \t]*)/.exec(text);
    if (options === null || /"plugins"\s*:/.test(text)) {
      notes.push(`${file}: add { "name": "${TS_PLUGIN}" } to compilerOptions.plugins by hand`);
      return;
    }
    const indent = options[1] ?? '    ';
    const at = options.index + options[0].length;
    const line = `"plugins": [{ "name": "${TS_PLUGIN}" }],\n${indent}`;
    written.push(
      ...this._writeIfChanged(root, file, `${text.slice(0, at)}${line}${text.slice(at)}`),
    );
  }

  /**
   * `.vscode/settings.json`: VS Code loads the plugins of a tsconfig only with the project's own
   * TypeScript, so `typescript.tsdk` points to it and VS Code offers to switch to it. A `tsdk` the
   * developer set stays.
   */
  private _vscodeTsdk(root: string, written: string[], notes: string[]): void {
    const file = '.vscode/settings.json';
    const json = this._readMergeable(root, file, notes);
    if (json === undefined) {
      return;
    }
    const merged = {
      ...json,
      'typescript.tsdk': json['typescript.tsdk'] ?? 'node_modules/typescript/lib',
      'typescript.enablePromptUseWorkspaceTsdk':
        json['typescript.enablePromptUseWorkspaceTsdk'] ?? true,
    };
    written.push(...this._writeIfChanged(root, file, `${JSON.stringify(merged, null, 2)}\n`));
  }

  /** `.idea/runConfigurations/leyyo_*.xml`: one shell run configuration per task. */
  private _ideaTasks(root: string, written: string[]): void {
    for (const task of TASKS) {
      const file = `.idea/runConfigurations/${task.label.replace(/[^A-Za-z0-9]+/g, '_')}.xml`;
      const xml = [
        '<component name="ProjectRunConfigurationManager">',
        `  <configuration default="false" name="${this._xml(task.label)}" type="ShConfigurationType">`,
        `    <option name="SCRIPT_TEXT" value="${this._xml(task.idea)}" />`,
        '    <option name="INDEPENDENT_SCRIPT_PATH" value="true" />',
        '    <option name="SCRIPT_PATH" value="" />',
        '    <option name="SCRIPT_OPTIONS" value="" />',
        '    <option name="INDEPENDENT_SCRIPT_WORKING_DIRECTORY" value="true" />',
        '    <option name="SCRIPT_WORKING_DIRECTORY" value="$PROJECT_DIR$" />',
        '    <option name="INDEPENDENT_INTERPRETER_PATH" value="true" />',
        '    <option name="INTERPRETER_PATH" value="" />',
        '    <option name="INTERPRETER_OPTIONS" value="" />',
        '    <option name="EXECUTE_IN_TERMINAL" value="true" />',
        '    <option name="EXECUTE_SCRIPT_FILE" value="false" />',
        '    <envs />',
        '    <method v="2" />',
        '  </configuration>',
        '</component>',
        '',
      ].join('\n');
      written.push(...this._writeIfChanged(root, file, xml));
    }
  }

  /** `.idea/jsonSchemas.xml`: the schema mappings of the project, merged by name. */
  private _ideaSchemas(
    root: string,
    schemas: readonly SchemaMapping[],
    written: string[],
    notes: string[],
  ): void {
    if (schemas.length === 0) {
      return;
    }
    const file = '.idea/jsonSchemas.xml';
    const full = path.join(root, file);
    const current = fs.existsSync(full)
      ? fs.readFileSync(full, 'utf8')
      : [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<project version="4">',
          '  <component name="JsonSchemaMappingsProjectConfiguration">',
          '    <state>',
          '      <map>',
          '      </map>',
          '    </state>',
          '  </component>',
          '</project>',
          '',
        ].join('\n');
    if (!current.includes('</map>')) {
      notes.push(`${file} has no <map> of schema mappings; add the leyyo schemas by hand`);
      return;
    }
    const names = new Set(schemas.map((s) => this._xml(s.name)));
    const kept = current.replace(
      /\n?[ \t]*<entry key="([^"]*)">[\s\S]*?<\/entry>/g,
      (entry, key: string) => (names.has(key) ? '' : entry),
    );
    const entries = schemas.map((s) =>
      [
        `        <entry key="${this._xml(s.name)}">`,
        '          <value>',
        '            <SchemaInfo>',
        `              <option name="name" value="${this._xml(s.name)}" />`,
        `              <option name="relativePathToSchema" value="${this._xml(s.file)}" />`,
        '              <option name="patterns">',
        '                <list>',
        ...s.fileMatch.flatMap((pattern) => [
          '                  <Item>',
          '                    <option name="pattern" value="true" />',
          `                    <option name="path" value="${this._xml(pattern)}" />`,
          '                    <option name="mappingKind" value="Pattern" />',
          '                  </Item>',
        ]),
        '                </list>',
        '              </option>',
        '            </SchemaInfo>',
        '          </value>',
        '        </entry>',
      ].join('\n'),
    );
    const at = kept.lastIndexOf('</map>');
    const lineStart = kept.lastIndexOf('\n', at) + 1;
    const merged = `${kept.slice(0, lineStart)}${entries.join('\n')}\n${kept.slice(lineStart)}`;
    written.push(...this._writeIfChanged(root, file, merged));
  }

  /**
   * A JSON file of `.vscode` to merge into: `{}` when it does not exist, `undefined` (with a note)
   * when it is not plain JSON (comments), so it is never rewritten without them.
   */
  private _readMergeable(
    root: string,
    file: string,
    notes: string[],
  ): Record<string, unknown> | undefined {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) {
      return {};
    }
    const json = this._readJson(full);
    if (json === undefined) {
      notes.push(
        `${file} is not plain JSON (comments?); left alone, add the leyyo entries by hand`,
      );
    }
    return json;
  }

  private _readJson(file: string): Record<string, unknown> | undefined {
    try {
      const json = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return typeof json === 'object' && json !== null && !Array.isArray(json)
        ? (json as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** Writes `text` to `file` below `root` unless it holds it already; answers what it wrote. */
  private _writeIfChanged(root: string, file: string, text: string): string[] {
    const full = path.join(root, file);
    if (fs.existsSync(full) && fs.readFileSync(full, 'utf8') === text) {
      return [];
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
    return [file];
  }

  private _xml(text: string): string {
    return text
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  }

  private _posix(file: string): string {
    return file.split(path.sep).join('/');
  }
}

/** Writes the editor files of a project (`leyyo editor`). */
export const editorFiles: EditorFiles = new EditorFilesImpl();
