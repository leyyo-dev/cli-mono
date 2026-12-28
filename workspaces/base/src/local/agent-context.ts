import fs from 'node:fs';
import path from 'node:path';
import { jsonFile } from '@leyyo/cli-manifest';
import { installedCopies, packageFiles } from './deps.ts';

/** The file coding agents read first, at the root of the project. */
export const AGENTS_FILE = 'AGENTS.md';

const START = '<!-- leyyo:llms:start -->';
const END = '<!-- leyyo:llms:end -->';
const KINDS = ['dependencies', 'peerDependencies', 'devDependencies'] as const;

/** The docs of one installed package that the agent context lists. */
export interface AgentDoc {
  readonly name: string;
  readonly version: string;
  /** Its `dist/llms.md`, relative to the root (`node_modules/@leyyo/core/dist/llms.md`). */
  readonly file: string;
}

/** What `agentContext.refresh` did. */
export interface AgentContextResult {
  /** `AGENTS.md` of the root. */
  readonly file: string;
  readonly docs: readonly AgentDoc[];
  /** Whether the file was written: `false` when the list was current. */
  readonly isChanged: boolean;
}

/**
 * The list of the `dist/llms.md` files of the installed `@leyyo/*` packages in `AGENTS.md`
 * (cli-437), so a coding agent reads the docs of the versions installed and of nothing else.
 */
export interface AgentContext {
  /**
   * The docs of the `@leyyo/*` packages the package.json files of the project name (their own
   * packages left out) and that ship a `dist/llms.md`, one entry per installed copy, sorted by
   * name and path.
   */
  docs(root: string): AgentDoc[];
  /**
   * `text` with the list between `<!-- leyyo:llms:start -->` and `<!-- leyyo:llms:end -->`,
   * replaced when the markers are there, appended at its end otherwise.
   */
  withList(text: string, docs: readonly AgentDoc[]): string;
  /**
   * Writes the list into `AGENTS.md` at `root`; `leyyo add` and `leyyo update` call it.
   * @returns `undefined` when the project has no `AGENTS.md` (none is created).
   */
  refresh(root: string): AgentContextResult | undefined;
}

class AgentContextImpl implements AgentContext {
  docs(root: string): AgentDoc[] {
    const files = packageFiles(root);
    const own = new Set(files.map((f) => jsonFile.read(f)?.['name']));
    const named = new Set<string>();
    for (const file of files) {
      const json = jsonFile.read(file) ?? {};
      for (const kind of KINDS) {
        for (const name of Object.keys(json[kind] ?? {})) {
          if (name.startsWith('@leyyo/') && !own.has(name)) {
            named.add(name);
          }
        }
      }
    }
    const docs: AgentDoc[] = [];
    for (const [name, copies] of installedCopies(root, '@leyyo')) {
      if (!named.has(name)) {
        continue;
      }
      for (const copy of copies) {
        const file = path.join(copy.dir, 'dist', 'llms.md');
        if (fs.existsSync(path.join(root, file))) {
          docs.push({ name, version: copy.version, file: file.split(path.sep).join('/') });
        }
      }
    }
    return docs.sort((a, b) => a.name.localeCompare(b.name, 'en') || a.file.localeCompare(b.file));
  }

  withList(text: string, docs: readonly AgentDoc[]): string {
    const block = this._block(docs);
    const start = text.indexOf(START);
    const end = start < 0 ? -1 : text.indexOf(END, start);
    if (start >= 0 && end >= 0) {
      return `${text.slice(0, start)}${block}${text.slice(end + END.length)}`;
    }
    const glue =
      text === '' ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    return `${text}${glue}${block}\n`;
  }

  refresh(root: string): AgentContextResult | undefined {
    const file = path.join(root, AGENTS_FILE);
    if (!fs.existsSync(file)) {
      return undefined;
    }
    const docs = this.docs(root);
    const text = fs.readFileSync(file, 'utf8');
    const next = this.withList(text, docs);
    if (next !== text) {
      fs.writeFileSync(file, next);
    }
    return { file, docs, isChanged: next !== text };
  }

  /** The marked block with one line per doc. */
  private _block(docs: readonly AgentDoc[]): string {
    const lines =
      docs.length === 0
        ? ['No `@leyyo/*` package with a `dist/llms.md` is installed yet.']
        : [
            'The docs of the `@leyyo/*` packages installed here, for these versions (written by',
            '`leyyo add` and `leyyo update`; do not edit):',
            '',
            ...docs.map((d) => `- \`${d.name}\` ${d.version}: \`${d.file}\``),
          ];
    return [START, '', ...lines, '', END].join('\n');
  }
}

/** The agent context of a project: the docs of its installed packages in `AGENTS.md`. */
export const agentContext: AgentContext = new AgentContextImpl();
